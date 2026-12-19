BEGIN;
ALTER TABLE public.agencies
 ADD COLUMN auto_routing_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN routing_role text NOT NULL DEFAULT 'both' CHECK(routing_role IN ('primary','support','both')),
 ADD COLUMN report_template text NOT NULL DEFAULT 'general' CHECK(report_template IN ('general','pnp','bfp','mdrrmo'));
UPDATE agencies SET auto_routing_enabled=true,report_template=lower(short_name)
 WHERE lower(short_name) IN ('pnp','bfp','mdrrmo');
CREATE UNIQUE INDEX agencies_canonical_code ON public.agencies(lower(short_name));

CREATE FUNCTION public.workflow_registered_agency(p_code text,p_allow_unknown boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT (p_allow_unknown AND lower(btrim(p_code))='unknown') OR EXISTS(
  SELECT 1 FROM agencies WHERE lower(short_name)=CASE lower(btrim(p_code)) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(btrim(p_code)) END);
$$;
ALTER TABLE incidents DROP CONSTRAINT incidents_agency_type_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_agency_type_check CHECK(workflow_registered_agency(agency_type,true));
ALTER TABLE final_report_drafts DROP CONSTRAINT final_report_drafts_agency_type_check;
ALTER TABLE final_report_drafts ADD CONSTRAINT final_report_drafts_agency_type_check CHECK(workflow_registered_agency(agency_type,true));
ALTER TABLE unit_reports DROP CONSTRAINT unit_reports_agency_check;
ALTER TABLE unit_reports ADD CONSTRAINT unit_reports_agency_check CHECK(workflow_registered_agency(agency));

CREATE FUNCTION public.guard_agency_registry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.short_name IS DISTINCT FROM OLD.short_name THEN RAISE EXCEPTION 'Agency codes cannot be changed after creation'; END IF;
  RETURN NEW;
 END IF;
 IF EXISTS(SELECT 1 FROM incidents WHERE lower(agency_type)=lower(OLD.short_name))
  OR EXISTS(SELECT 1 FROM final_report_drafts WHERE lower(agency_type)=lower(OLD.short_name))
  OR EXISTS(SELECT 1 FROM unit_reports WHERE lower(agency)=lower(OLD.short_name)) THEN
  RAISE EXCEPTION 'Agency is referenced by report history. Disable automatic routing instead of deleting it' USING ERRCODE='23503';
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER agency_registry_history_guard BEFORE UPDATE OF short_name OR DELETE ON agencies
 FOR EACH ROW EXECUTE FUNCTION guard_agency_registry();

CREATE FUNCTION public.save_agency_configuration(p_actor_id uuid,p_agency_id integer DEFAULT NULL,
 p_name text DEFAULT NULL,p_code text DEFAULT NULL,p_auto_routing_enabled boolean DEFAULT NULL,
 p_routing_role text DEFAULT NULL,p_report_template text DEFAULT NULL,p_capabilities text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a agencies%ROWTYPE; prior jsonb; code text;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Only Admin can configure response agencies' USING ERRCODE='42501'; END IF;
 IF length(btrim(p_name)) NOT BETWEEN 3 AND 120 OR p_name IS NULL THEN RAISE EXCEPTION 'Use an agency name of 3 to 120 characters'; END IF;
 IF p_agency_id IS NOT NULL THEN
  SELECT * INTO STRICT a FROM agencies WHERE id=p_agency_id FOR UPDATE;
  prior:=to_jsonb(a);
 END IF;
 code:=upper(btrim(coalesce(p_code,a.short_name)));
 IF code IS NULL OR code !~ '^[A-Z0-9-]{2,12}$' OR lower(code) IN ('unknown','pdrrmo') THEN RAISE EXCEPTION 'Use a unique agency code; UNKNOWN and PDRRMO are reserved'; END IF;
 IF a.id IS NOT NULL AND code<>a.short_name THEN RAISE EXCEPTION 'Agency codes cannot be changed after creation'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(p_capabilities) cap WHERE NOT EXISTS(SELECT 1 FROM dispatch_capabilities WHERE dispatch_capabilities.code=cap)) THEN
  RAISE EXCEPTION 'Select capabilities from the configured response catalog'; END IF;
 IF coalesce(p_report_template,a.report_template,'general')<>'general'
  AND coalesce(p_report_template,a.report_template)<>lower(code) THEN
  RAISE EXCEPTION 'Additional agencies use the general report template'; END IF;
 IF a.id IS NULL THEN
  INSERT INTO agencies(name,short_name,auto_routing_enabled,routing_role,report_template)
  VALUES(btrim(p_name),code,coalesce(p_auto_routing_enabled,false),coalesce(p_routing_role,'both'),coalesce(p_report_template,'general')) RETURNING * INTO a;
 ELSE
  UPDATE agencies SET name=btrim(p_name),auto_routing_enabled=coalesce(p_auto_routing_enabled,a.auto_routing_enabled),
   routing_role=coalesce(p_routing_role,a.routing_role),report_template=coalesce(p_report_template,a.report_template)
   WHERE id=a.id RETURNING * INTO a;
 END IF;
 IF p_capabilities IS NOT NULL THEN
  DELETE FROM agency_capabilities WHERE agency_id=a.id;
  INSERT INTO agency_capabilities(agency_id,capability_code) SELECT a.id,cap FROM unnest(p_capabilities) cap GROUP BY cap;
 END IF;
 IF a.auto_routing_enabled AND a.routing_role IN ('primary','both') AND NOT EXISTS(SELECT 1 FROM agency_capabilities WHERE agency_id=a.id) THEN
  RAISE EXCEPTION 'Configure at least one capability before enabling automatic primary routing'; END IF;
 RETURN to_jsonb(a)||jsonb_build_object('capabilities',(SELECT coalesce(jsonb_agg(capability_code),'[]') FROM agency_capabilities WHERE agency_id=a.id));
END $$;
REVOKE ALL ON FUNCTION save_agency_configuration(uuid,integer,text,text,boolean,text,text,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION save_agency_configuration(uuid,integer,text,text,boolean,text,text,text[]) TO authenticated,service_role;

-- Preserve the routing RPC signature used by installed builds. New Agent K
-- calls opt into registry selection only with versioned response requirements.
DO $migration$
DECLARE definition text; old_filter text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='route_incident_intake';
 definition:=replace(definition,'lower(p_agency) IN (''bfp'',''pnp'',''mdrrmo'')','workflow_registered_agency(p_agency)');
 definition:=replace(definition,'lower(p_agency) NOT IN (''bfp'',''pnp'',''mdrrmo'')','NOT workflow_registered_agency(p_agency)');
 -- Carried-forward reasoning cannot authorize a new cross-agency route.
 definition:=replace(definition,'AND t.assessment_version=p_assessment_version',
  'AND t.assessment_version=p_assessment_version AND (coalesce(p_basis->>''agency_selection'','''')<>''configured_capabilities'' OR (coalesce(t.evidence->>''agent_k_response_requirements_stale'',''false'')<>''true'' AND t.evidence->''agent_k_assessment''->''response_requirements''->>''rules_version''=p_basis->>''rules_version''))');
 old_filter:='lower(a.short_name)=lower(p_agency) AND s.intake_enabled';
 IF position(old_filter IN definition)=0 THEN RAISE EXCEPTION 'Inspect agency routing selection before applying registry migration'; END IF;
 definition:=replace(definition,old_filter,$filter$(lower(a.short_name)=lower(p_agency)
    OR (p_basis->>'agency_selection'='configured_capabilities'
      AND cardinality(p_required_capabilities)>0
      AND p_assessment_version IS NOT NULL
      AND nullif(p_basis->>'input_snapshot_hash','') IS NOT NULL
      AND nullif(p_basis->>'rules_version','') IS NOT NULL))
    AND a.auto_routing_enabled AND a.routing_role IN ('primary','both') AND s.intake_enabled$filter$);
 -- Record the actual receiving agency when capability selection crosses agencies.
 definition:=replace(definition,'''agency'',p_agency,''assessment_version''',
  '''agency'',coalesce((SELECT lower(a.short_name) FROM agencies a JOIN agency_stations s ON s.agency_id=a.id WHERE s.id=station),p_agency),''suggested_agency'',p_agency,''assessment_version''');
 EXECUTE definition;
END $migration$;

CREATE FUNCTION public.guard_primary_agency_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NEW.assigned_station_id IS NOT NULL AND NEW.status IN ('assigned','in_progress')
  AND (TG_OP='INSERT' OR NEW.assigned_station_id IS DISTINCT FROM OLD.assigned_station_id OR OLD.status NOT IN ('assigned','in_progress'))
  AND EXISTS(SELECT 1 FROM agency_stations s JOIN agencies a ON a.id=s.agency_id WHERE s.id=NEW.assigned_station_id AND a.routing_role='support') THEN
  RAISE EXCEPTION 'This agency is configured for supporting response only'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER primary_agency_role_guard BEFORE INSERT OR UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION guard_primary_agency_role();
CREATE FUNCTION public.guard_participating_agency_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE configured_role text;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id AND NEW.role IS NOT DISTINCT FROM OLD.role THEN RETURN NEW; END IF;
 END IF;
 SELECT routing_role INTO configured_role FROM agencies WHERE id=NEW.agency_id;
 IF (NEW.role='lead' AND configured_role='support') OR (NEW.role='supporting' AND configured_role='primary') THEN
  RAISE EXCEPTION 'Agency configuration does not permit this response role'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER participating_agency_role_guard BEFORE INSERT OR UPDATE ON incident_station_assignments
 FOR EACH ROW EXECUTE FUNCTION guard_participating_agency_role();
CREATE TRIGGER participating_agency_role_guard BEFORE INSERT OR UPDATE ON incident_agencies
 FOR EACH ROW EXECUTE FUNCTION guard_participating_agency_role();

DO $migration$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='assign_station_if_unset';
 definition:=replace(definition,'lower(i.agency_type) IN (''bfp'',''pnp'',''mdrrmo'')','workflow_registered_agency(i.agency_type)');
 EXECUTE definition;
END $migration$;

DO $migration$
DECLARE definition text; marker text := '  INSERT INTO public.responder_report_drafts';
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='save_responder_report_draft';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect responder draft agency validation location'; END IF;
 definition:=replace(definition,marker,$guard$  IF NOT EXISTS(SELECT 1 FROM incident_station_assignments a JOIN agencies g ON g.id=a.agency_id
    WHERE a.incident_id=p_incident_id AND v_user_id=ANY(a.assigned_officer_ids)
    AND lower(g.short_name)=CASE lower(p_agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency_type) END) THEN
    RAISE EXCEPTION 'Report agency must match your participating station' USING ERRCODE='42501';
  END IF;
  INSERT INTO public.responder_report_drafts$guard$);
 EXECUTE definition;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
