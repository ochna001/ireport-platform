BEGIN;

-- Station intake owns the review inbox. Field assignments keep their existing
-- status/columns and are created only through the dispatch workflow.
ALTER TABLE public.agency_stations ADD COLUMN IF NOT EXISTS intake_enabled boolean NOT NULL DEFAULT true;
CREATE TABLE public.incident_intake_routes (
 incident_id uuid PRIMARY KEY REFERENCES public.incidents(id) ON DELETE CASCADE,
 owner_station_id integer REFERENCES public.agency_stations(id),
 target_station_id integer REFERENCES public.agency_stations(id),
 state text NOT NULL CHECK(state IN ('awaiting_acceptance','accepted','transfer_pending','main_dispatcher')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 basis jsonb NOT NULL DEFAULT '{}'::jsonb,
 routed_at timestamptz NOT NULL DEFAULT now(),
 accepted_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((state='awaiting_acceptance' AND owner_station_id IS NULL AND target_station_id IS NOT NULL)
   OR (state='accepted' AND owner_station_id IS NOT NULL AND target_station_id IS NULL)
   OR (state='transfer_pending' AND owner_station_id IS NOT NULL)
   OR (state='main_dispatcher' AND owner_station_id IS NULL AND target_station_id IS NULL)),
 CHECK(owner_station_id IS NULL OR target_station_id IS NULL OR owner_station_id<>target_station_id)
);
CREATE INDEX intake_owner ON public.incident_intake_routes(owner_station_id);
CREATE INDEX intake_target ON public.incident_intake_routes(target_station_id);
CREATE TABLE public.incident_intake_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
 revision integer NOT NULL,
 action text NOT NULL,
 actor_id uuid REFERENCES public.profiles(id),
 before_state jsonb,
 after_state jsonb NOT NULL,
 notes text,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(incident_id,revision)
);
ALTER TABLE public.incident_intake_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_intake_history ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.intake_actor_is_main(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor AND (role='Admin' OR email='pin-admin@system.ireport.local'));
$$;
CREATE FUNCTION public.intake_actor_can_read(p_incident uuid,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT intake_actor_is_main(p_actor) OR EXISTS(SELECT 1 FROM incident_intake_routes r WHERE r.incident_id=p_incident
  AND (workflow_actor_is_station_dispatcher(r.owner_station_id,p_actor)
    OR workflow_actor_is_station_dispatcher(r.target_station_id,p_actor)));
$$;
CREATE POLICY intake_routes_read ON public.incident_intake_routes FOR SELECT TO authenticated
 USING (intake_actor_can_read(incident_id,auth.uid()));
CREATE POLICY intake_history_read ON public.incident_intake_history FOR SELECT TO authenticated
 USING (intake_actor_can_read(incident_id,auth.uid()));
GRANT SELECT ON public.incident_intake_routes,public.incident_intake_history TO authenticated;
GRANT ALL ON public.incident_intake_routes,public.incident_intake_history TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.incident_intake_history_id_seq TO service_role;
REVOKE INSERT,UPDATE,DELETE ON public.incident_intake_routes,public.incident_intake_history FROM authenticated,anon;
CREATE POLICY intake_incident_read ON public.incidents FOR SELECT TO authenticated
 USING (intake_actor_can_read(id,auth.uid()));

-- Accepted intake responsibility grants dispatcher authority. An incoming desk
-- can review/chat, but cannot dispatch before acknowledging the report.
CREATE OR REPLACE FUNCTION public.workflow_actor_is_dispatcher(p_incident_id uuid,p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM profiles p JOIN incidents i ON i.id=p_incident_id
 LEFT JOIN agencies a ON lower(a.short_name)=CASE lower(i.agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(i.agency_type) END
 WHERE p.id=p_actor_id AND p.role IN ('Admin','Chief','Desk Officer') AND (
  intake_actor_is_main(p_actor_id) OR CASE WHEN EXISTS(SELECT 1 FROM incident_intake_routes r WHERE r.incident_id=i.id)
   THEN EXISTS(SELECT 1 FROM incident_intake_routes r WHERE r.incident_id=i.id AND r.owner_station_id IS NOT NULL
      AND workflow_actor_is_station_dispatcher(r.owner_station_id,p_actor_id))
   ELSE p.agency_id=a.id AND (p.station_id IS NULL OR EXISTS(SELECT 1 FROM agency_stations s WHERE s.id=p.station_id AND s.agency_id=a.id)) END));
$$;

CREATE FUNCTION public.intake_record_change(p_incident uuid,p_action text,p_actor uuid,p_before jsonb,p_notes text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r incident_intake_routes%ROWTYPE;
BEGIN
 SELECT * INTO STRICT r FROM incident_intake_routes WHERE incident_id=p_incident;
 INSERT INTO incident_intake_history(incident_id,revision,action,actor_id,before_state,after_state,notes)
 VALUES(p_incident,r.revision,p_action,p_actor,p_before,to_jsonb(r),p_notes);
 INSERT INTO notifications(recipient_id,incident_id,title,body,event_key,is_read,created_at)
 SELECT p.id,p_incident,'Station intake update',
  CASE r.state WHEN 'awaiting_acceptance' THEN 'A report is routed to your desk for review. Responders have not been assigned.'
   WHEN 'transfer_pending' THEN 'An intake transfer needs acceptance. The current desk retains responsibility.'
   WHEN 'accepted' THEN 'The desk has accepted review responsibility. Responder assignment is a separate step.'
   ELSE 'A report needs main dispatcher review.' END,
  'intake:'||p_incident||':'||r.revision||':'||p.id,false,now()
 FROM profiles p WHERE p.role IN ('Admin','Chief','Desk Officer') AND (
  intake_actor_is_main(p.id) OR workflow_actor_is_station_dispatcher(r.target_station_id,p.id)
  OR workflow_actor_is_station_dispatcher(r.owner_station_id,p.id)
  OR workflow_actor_is_station_dispatcher((p_before->>'owner_station_id')::integer,p.id))
 ON CONFLICT(event_key) WHERE event_key IS NOT NULL DO NOTHING;
 -- Refresh incident subscriptions without inventing a new dispatch/status event.
 UPDATE incidents SET updated_at=now() WHERE id=p_incident;
END $$;

CREATE FUNCTION public.route_incident_intake(p_incident_id uuid,p_agency text,
 p_assessment_version integer DEFAULT NULL,p_basis jsonb DEFAULT '{}'::jsonb,p_required_capabilities text[] DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; station integer; prior jsonb;
BEGIN
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 IF i.status NOT IN ('pending','ai_routing','received') OR i.assigned_station_id IS NOT NULL
  OR i.assigned_officer_id IS NOT NULL OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0 OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0
  OR EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.status IN ('accepted','assigned','in_progress'))
  OR (r.incident_id IS NOT NULL AND (r.state<>'main_dispatcher' OR coalesce(r.basis->>'source','')<>'agent_k')) THEN
  RETURN jsonb_build_object('changed',false,'reason','existing_responsibility');
 END IF;
 IF p_assessment_version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM incident_triage_assessments t
   WHERE t.incident_id=i.id AND t.is_current AND t.assessment_version=p_assessment_version
    AND (p_basis->>'input_snapshot_hash' IS NULL OR t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash'=p_basis->>'input_snapshot_hash')) THEN
  RETURN jsonb_build_object('changed',false,'reason','stale_assessment');
 END IF;
 IF (p_agency IS NULL OR lower(p_agency) IN ('bfp','pnp','mdrrmo')) AND i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180 THEN
  SELECT s.id INTO station FROM agency_stations s JOIN agencies a ON a.id=s.agency_id
   WHERE lower(a.short_name) IN ('bfp','pnp','mdrrmo')
    AND (p_agency IS NULL OR lower(a.short_name)=lower(p_agency)) AND s.intake_enabled
    AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
       AND p.role IN ('Desk Officer','Chief') AND coalesce(p.status,'available')<>'inactive')
    AND NOT EXISTS(SELECT 1 FROM unnest(p_required_capabilities) c WHERE NOT EXISTS(
       SELECT 1 FROM agency_capabilities ac WHERE ac.agency_id=s.agency_id AND ac.capability_code=c))
   ORDER BY calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float),s.id LIMIT 1;
 END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 IF r.incident_id IS NOT NULL AND station IS NULL THEN
  RETURN jsonb_build_object('changed',false,'reason','main_dispatcher_fallback');
 END IF;
 INSERT INTO incident_intake_routes(incident_id,target_station_id,state,basis)
 VALUES(i.id,station,CASE WHEN station IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,
  p_basis||jsonb_build_object('source','agent_k','agency',p_agency,'assessment_version',p_assessment_version,
   'routing_mode',CASE WHEN p_agency IS NULL THEN 'general_intake' ELSE 'agency_intake' END,
   'required_capabilities',p_required_capabilities,'fallback_reason',CASE WHEN station IS NULL THEN 'No eligible staffed station with valid report and station coordinates' END))
 ON CONFLICT(incident_id) DO UPDATE SET target_station_id=excluded.target_station_id,state=excluded.state,
  basis=excluded.basis,revision=incident_intake_routes.revision+1,routed_at=now(),updated_at=now();
 PERFORM intake_record_change(i.id,'automatically_routed',NULL,prior,NULL);
 RETURN jsonb_build_object('changed',true,'station_id',station);
END $$;

CREATE FUNCTION public.manage_incident_intake(p_incident_id uuid,p_action text,p_expected_revision integer,
 p_actor_id uuid,p_target_station_id integer DEFAULT NULL,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; prior jsonb; is_main boolean; is_owner boolean;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 is_main:=intake_actor_is_main(p_actor_id);
 is_owner:=r.owner_station_id IS NOT NULL AND workflow_actor_is_station_dispatcher(r.owner_station_id,p_actor_id);
 IF coalesce(r.revision,0) IS DISTINCT FROM p_expected_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the report before changing intake' USING ERRCODE='40001';
 END IF;
 IF i.status IN ('resolved','closed','rejected','cancelled') THEN RAISE EXCEPTION 'Incident intake is closed'; END IF;
 IF p_action<>'cancel_transfer' AND (i.assigned_station_id IS NOT NULL OR i.assigned_officer_id IS NOT NULL OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0 OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0 OR i.status IN ('assigned','in_progress','responding')) THEN
  RAISE EXCEPTION 'Use operational lead transfer or collaboration after responders are assigned';
 END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 IF p_action='route' THEN
  IF NOT is_main AND NOT is_owner THEN RAISE EXCEPTION 'The responsible desk or main dispatcher is required' USING ERRCODE='42501'; END IF;
  IF r.state IN ('awaiting_acceptance','transfer_pending') AND NOT is_main THEN RAISE EXCEPTION 'An intake transfer is already waiting for acceptance'; END IF;
  IF NOT is_main AND nullif(btrim(p_notes),'') IS NULL THEN RAISE EXCEPTION 'Explain why this report needs another desk'; END IF;
  IF p_target_station_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM agency_stations s WHERE s.id=p_target_station_id AND s.intake_enabled
    AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available')<>'inactive')) THEN
   RAISE EXCEPTION 'Choose an enabled station with a configured desk account';
  END IF;
  IF p_target_station_id=r.owner_station_id THEN RAISE EXCEPTION 'This desk already owns the report'; END IF;
  INSERT INTO incident_intake_routes(incident_id,owner_station_id,target_station_id,state,basis)
  VALUES(i.id,NULL,p_target_station_id,CASE WHEN p_target_station_id IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,jsonb_build_object('source','dispatcher'))
  ON CONFLICT(incident_id) DO UPDATE SET target_station_id=p_target_station_id,
   state=CASE WHEN incident_intake_routes.owner_station_id IS NOT NULL THEN 'transfer_pending' WHEN p_target_station_id IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,
   basis=jsonb_build_object('source','dispatcher'),revision=incident_intake_routes.revision+1,updated_at=now();
 ELSIF p_action IN ('accept','decline') THEN
  IF r.state NOT IN ('awaiting_acceptance','transfer_pending') OR r.incident_id IS NULL THEN RAISE EXCEPTION 'No incoming intake request'; END IF;
  IF (r.target_station_id IS NULL AND NOT is_main) OR (r.target_station_id IS NOT NULL AND NOT workflow_actor_is_station_dispatcher(r.target_station_id,p_actor_id)) THEN
   RAISE EXCEPTION 'The receiving desk is required' USING ERRCODE='42501'; END IF;
  UPDATE incident_intake_routes SET
   owner_station_id=CASE WHEN p_action='accept' THEN target_station_id ELSE owner_station_id END,
   state=CASE WHEN (CASE WHEN p_action='accept' THEN target_station_id ELSE owner_station_id END) IS NULL THEN 'main_dispatcher' ELSE 'accepted' END,
   target_station_id=NULL,accepted_at=CASE WHEN p_action='accept' THEN now() ELSE accepted_at END,
   basis=basis||jsonb_build_object('source','dispatcher'),revision=revision+1,updated_at=now() WHERE incident_id=i.id;
 ELSIF p_action='cancel_transfer' THEN
  IF r.state<>'transfer_pending' OR (NOT is_main AND NOT is_owner) THEN RAISE EXCEPTION 'Only the responsible desk can cancel its transfer' USING ERRCODE='42501'; END IF;
  UPDATE incident_intake_routes SET state='accepted',target_station_id=NULL,revision=revision+1,updated_at=now() WHERE incident_id=i.id;
 ELSE RAISE EXCEPTION 'Unsupported intake action'; END IF;
 PERFORM intake_record_change(i.id,p_action,p_actor_id,prior,p_notes);
 RETURN jsonb_build_object('success',true);
END $$;

CREATE FUNCTION public.get_incident_intake(p_incident_id uuid,p_actor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor uuid:=auth.uid(); r incident_intake_routes%ROWTYPE; result jsonb; staff boolean;
BEGIN
 IF auth.role()='service_role' THEN actor:=p_actor_id; END IF;
 staff:=intake_actor_can_read(p_incident_id,actor) OR workflow_actor_is_dispatcher(p_incident_id,actor);
 IF actor IS NULL OR (NOT staff AND NOT EXISTS(SELECT 1 FROM incidents WHERE id=p_incident_id AND reporter_id=actor)) THEN
  RAISE EXCEPTION 'Intake details are not available to this account' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=p_incident_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 result:=jsonb_build_object('incident_id',r.incident_id,'owner_station_id',r.owner_station_id,'target_station_id',r.target_station_id,
  'state',r.state,'revision',r.revision,'routed_at',r.routed_at,'accepted_at',r.accepted_at,'updated_at',r.updated_at,
  'owner_station',(SELECT jsonb_build_object('id',s.id,'name',s.name,'agency',lower(a.short_name)) FROM agency_stations s JOIN agencies a ON a.id=s.agency_id WHERE s.id=r.owner_station_id),
  'target_station',(SELECT jsonb_build_object('id',s.id,'name',s.name,'agency',lower(a.short_name)) FROM agency_stations s JOIN agencies a ON a.id=s.agency_id WHERE s.id=r.target_station_id));
 IF staff THEN result:=result||jsonb_build_object('basis',r.basis,'history',coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.revision) FROM incident_intake_history h WHERE h.incident_id=r.incident_id),'[]'::jsonb)); END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.enforce_intake_dispatch_boundary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r incident_intake_routes%ROWTYPE;
BEGIN
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=NEW.id;
 IF r.incident_id IS NOT NULL AND NEW.status IN ('pending','received','ai_routing') AND NEW.assigned_station_id IS NOT NULL THEN
  RAISE EXCEPTION 'Use desk intake routing while Pending; station selection is not responder assignment';
 END IF;
 IF NEW.status IN ('assigned','in_progress','responding') THEN
  IF r.incident_id IS NOT NULL AND auth.role()='authenticated' AND NOT workflow_actor_is_dispatcher(NEW.id,auth.uid()) THEN
   RAISE EXCEPTION 'The responsible dispatcher is required' USING ERRCODE='42501'; END IF;
  IF NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,'{}'))=0 THEN
   RAISE EXCEPTION 'responder_required: Assign a named responder before using Responder assigned'; END IF;
  IF OLD.assigned_station_id IS NULL OR OLD.status IN ('pending','received','ai_routing') THEN
   SELECT * INTO r FROM incident_intake_routes WHERE incident_id=NEW.id;
   IF FOUND AND (r.state<>'accepted' OR r.owner_station_id IS DISTINCT FROM NEW.assigned_station_id) THEN
    RAISE EXCEPTION 'intake_acceptance_required: The responsible desk must accept intake before assigning responders'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intake_dispatch_boundary BEFORE UPDATE OF status,assigned_station_id,assigned_officer_id,assigned_officer_ids
 ON public.incidents FOR EACH ROW EXECUTE FUNCTION public.enforce_intake_dispatch_boundary();

-- Existing explicit operational handovers remain available after dispatch.
-- Keep the review-owner pointer aligned with the canonical new lead station.
CREATE FUNCTION public.sync_intake_after_field_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE prior jsonb;
BEGIN
 IF OLD.assigned_station_id IS NOT NULL AND NEW.assigned_station_id IS NOT NULL
  AND OLD.assigned_station_id IS DISTINCT FROM NEW.assigned_station_id THEN
  SELECT to_jsonb(r) INTO prior FROM incident_intake_routes r WHERE r.incident_id=NEW.id FOR UPDATE;
  IF prior IS NOT NULL THEN
   UPDATE incident_intake_routes SET owner_station_id=NEW.assigned_station_id,target_station_id=NULL,
    state='accepted',revision=revision+1,accepted_at=now(),updated_at=now(),basis=jsonb_build_object('source','dispatcher')
    WHERE incident_id=NEW.id;
   PERFORM intake_record_change(NEW.id,'operational_lead_transferred',NULL,prior,'Review ownership follows the confirmed operational lead transfer.');
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intake_follow_field_transfer AFTER UPDATE OF assigned_station_id ON public.incidents
 FOR EACH ROW EXECUTE FUNCTION public.sync_intake_after_field_transfer();

-- Legacy nearest-station calls now route a review inbox and keep Pending.
CREATE OR REPLACE FUNCTION public.assign_nearest_station() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION public.assign_station_if_unset(incident_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO STRICT i FROM incidents WHERE id=incident_id;
 IF auth.role() IS DISTINCT FROM 'service_role'
  AND auth.uid() IS DISTINCT FROM i.reporter_id AND NOT workflow_actor_is_dispatcher(i.id,auth.uid()) THEN
  RAISE EXCEPTION 'Incident access required' USING ERRCODE='42501'; END IF;
 IF i.assigned_station_id IS NOT NULL THEN RETURN i.assigned_station_id; END IF;
 -- Internal call is permitted by this owner-checked legacy wrapper.
 result:=route_incident_intake(i.id,CASE WHEN lower(i.agency_type) IN ('bfp','pnp','mdrrmo') THEN lower(i.agency_type) END,
  NULL,jsonb_build_object('source','legacy_intake'));
 RETURN (result->>'station_id')::integer;
END $$;

REVOKE ALL ON FUNCTION public.intake_record_change(uuid,text,uuid,jsonb,text),public.route_incident_intake(uuid,text,integer,jsonb,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.route_incident_intake(uuid,text,integer,jsonb,text[]) TO service_role;
REVOKE ALL ON FUNCTION public.manage_incident_intake(uuid,text,integer,uuid,integer,text),public.get_incident_intake(uuid,uuid),public.intake_actor_can_read(uuid,uuid),public.intake_actor_is_main(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.manage_incident_intake(uuid,text,integer,uuid,integer,text),public.get_incident_intake(uuid,uuid),public.intake_actor_can_read(uuid,uuid),public.intake_actor_is_main(uuid) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.assign_station_if_unset(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.assign_station_if_unset(uuid) TO authenticated,service_role;

-- Intake access includes the human conversation before responder assignment.
CREATE OR REPLACE FUNCTION public.incident_chat_can_access(p_incident_id uuid,p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT p_actor_id IS NOT NULL AND EXISTS(SELECT 1 FROM incidents i WHERE i.id=p_incident_id AND i.reporter_id IS NOT NULL
  AND (i.reporter_id=p_actor_id OR intake_actor_can_read(i.id,p_actor_id) OR workflow_actor_is_dispatcher(i.id,p_actor_id)
   OR EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND workflow_actor_is_station_dispatcher(a.station_id,p_actor_id))
   OR EXISTS(SELECT 1 FROM backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged') AND workflow_actor_is_station_dispatcher(b.target_station_id,p_actor_id))));
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
