BEGIN;

-- Do not reuse the broad administrative dispatcher helper for station consent.
CREATE FUNCTION public.intake_actor_is_receiving_desk(p_station_id integer,p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT NOT intake_actor_is_main(p_actor_id) AND EXISTS(
  SELECT 1 FROM profiles p JOIN agency_stations s ON s.id=p_station_id
  WHERE p.id=p_actor_id AND p.role IN ('Chief','Desk Officer') AND p.agency_id=s.agency_id
   AND (p.station_id=s.id OR (p.role='Chief' AND p.station_id IS NULL)));
$$;
REVOKE ALL ON FUNCTION public.intake_actor_is_receiving_desk(integer,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.intake_actor_is_receiving_desk(integer,uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.manage_incident_intake(p_incident_id uuid,p_action text,p_expected_revision integer,
 p_actor_id uuid,p_target_station_id integer DEFAULT NULL,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; prior jsonb;
 is_main boolean; is_owner boolean; accepting boolean; authority text; audit_action text; audit_notes text; station_name text;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 is_main:=intake_actor_is_main(p_actor_id);
 is_owner:=r.owner_station_id IS NOT NULL AND workflow_actor_is_station_dispatcher(r.owner_station_id,p_actor_id);
 IF coalesce(r.revision,0) IS DISTINCT FROM p_expected_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the report before changing intake' USING ERRCODE='40001'; END IF;
 IF i.status IN ('resolved','closed','rejected','cancelled') THEN RAISE EXCEPTION 'Incident intake is closed'; END IF;
 IF p_action<>'cancel_transfer' AND (i.assigned_station_id IS NOT NULL OR i.assigned_officer_id IS NOT NULL
  OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0 OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0
  OR i.status IN ('assigned','in_progress','responding')) THEN
  RAISE EXCEPTION 'Use operational lead transfer or collaboration after responders are assigned'; END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 audit_action:=p_action; audit_notes:=p_notes;
 IF p_action='route' THEN
  IF NOT is_main AND NOT is_owner THEN RAISE EXCEPTION 'The responsible desk or main dispatcher is required' USING ERRCODE='42501'; END IF;
  IF r.state IN ('awaiting_acceptance','transfer_pending') AND NOT is_main THEN RAISE EXCEPTION 'A desk transfer is already awaiting acceptance'; END IF;
  IF NOT is_main AND nullif(btrim(p_notes),'') IS NULL THEN RAISE EXCEPTION 'Explain why this report needs another desk'; END IF;
  IF p_target_station_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM agency_stations s WHERE s.id=p_target_station_id AND s.intake_enabled
    AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available') IN ('available','on_duty'))) THEN
   RAISE EXCEPTION 'Choose an enabled station with an available desk account'; END IF;
  IF p_target_station_id=r.owner_station_id THEN RAISE EXCEPTION 'This desk already owns the report'; END IF;
  INSERT INTO incident_intake_routes(incident_id,owner_station_id,target_station_id,state,basis)
  VALUES(i.id,NULL,p_target_station_id,CASE WHEN p_target_station_id IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,jsonb_build_object('source','dispatcher'))
  ON CONFLICT(incident_id) DO UPDATE SET target_station_id=p_target_station_id,
   state=CASE WHEN incident_intake_routes.owner_station_id IS NOT NULL THEN 'transfer_pending' WHEN p_target_station_id IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,
   basis=jsonb_build_object('source','dispatcher'),revision=incident_intake_routes.revision+1,
   accepted_at=CASE WHEN incident_intake_routes.owner_station_id IS NULL THEN NULL ELSE incident_intake_routes.accepted_at END,updated_at=now();
 ELSIF p_action='accept' AND is_main AND (r.incident_id IS NULL OR r.state='main_dispatcher') THEN
  IF r.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'This report is already acknowledged'; END IF;
  INSERT INTO incident_intake_routes(incident_id,state,accepted_at,basis)
  VALUES(i.id,'main_dispatcher',now(),jsonb_build_object('source','dispatcher','acceptance_authority','main_dispatcher','accepted_by',p_actor_id))
  ON CONFLICT(incident_id) DO UPDATE SET accepted_at=now(),basis=excluded.basis,revision=incident_intake_routes.revision+1,updated_at=now();
  audit_action:='main_dispatcher_acknowledged';
 ELSIF p_action IN ('accept','decline','override_accept') THEN
  IF r.state NOT IN ('awaiting_acceptance','transfer_pending') OR r.incident_id IS NULL THEN RAISE EXCEPTION 'No incoming review request'; END IF;
  accepting:=p_action IN ('accept','override_accept');
  IF p_action='override_accept' THEN
   IF NOT is_main OR r.target_station_id IS NULL THEN RAISE EXCEPTION 'Only the main dispatcher can override station acknowledgment' USING ERRCODE='42501'; END IF;
   IF nullif(btrim(p_notes),'') IS NULL OR length(btrim(p_notes))>1000 THEN RAISE EXCEPTION 'override_reason_required: Enter an override reason (1–1000 characters)'; END IF;
   authority:='main_dispatcher_override';
   SELECT name INTO station_name FROM agency_stations WHERE id=r.target_station_id;
   audit_action:='main_dispatcher_override_accepted';
   audit_notes:='Main Dispatcher accepted on behalf of '||station_name||'. Reason: '||btrim(p_notes);
  ELSE
   IF (r.target_station_id IS NULL AND NOT is_main) OR (r.target_station_id IS NOT NULL AND NOT intake_actor_is_receiving_desk(r.target_station_id,p_actor_id)) THEN
    RAISE EXCEPTION 'receiving_desk_required: Only the receiving desk can acknowledge or return this report. Main Dispatcher must use an explicit override.' USING ERRCODE='42501'; END IF;
   authority:=CASE WHEN is_main THEN 'main_dispatcher' ELSE 'station' END;
  END IF;
  UPDATE incident_intake_routes SET
   owner_station_id=CASE WHEN accepting THEN target_station_id ELSE owner_station_id END,
   state=CASE WHEN (CASE WHEN accepting THEN target_station_id ELSE owner_station_id END) IS NULL THEN 'main_dispatcher' ELSE 'accepted' END,
   target_station_id=NULL,accepted_at=CASE WHEN accepting THEN now() ELSE accepted_at END,
   basis=basis||jsonb_build_object('source','dispatcher')||CASE WHEN accepting THEN jsonb_build_object(
    'acceptance_authority',authority,'accepted_by',p_actor_id,'override_reason',CASE WHEN p_action='override_accept' THEN btrim(p_notes) END) ELSE '{}'::jsonb END,
   revision=revision+1,updated_at=now() WHERE incident_id=i.id;
 ELSIF p_action='cancel_transfer' THEN
  IF r.state<>'transfer_pending' OR (NOT is_main AND NOT is_owner) THEN RAISE EXCEPTION 'Only the responsible desk can cancel its transfer' USING ERRCODE='42501'; END IF;
  UPDATE incident_intake_routes SET state='accepted',target_station_id=NULL,revision=revision+1,updated_at=now() WHERE incident_id=i.id;
 ELSE RAISE EXCEPTION 'Unsupported review action'; END IF;
 PERFORM intake_record_change(i.id,audit_action,p_actor_id,prior,audit_notes);
 RETURN jsonb_build_object('success',true);
END $$;

-- A normal combined save always uses the receiving station's acknowledgment.
CREATE OR REPLACE FUNCTION public.review_and_dispatch_incident(
 p_incident_id uuid,p_status text,p_expected_updated_at timestamptz,p_actor_id uuid,
 p_station_id integer DEFAULT NULL,p_officer_ids uuid[] DEFAULT NULL,p_primary_officer_id uuid DEFAULT NULL,
 p_resource_ids integer[] DEFAULT NULL,p_notes text DEFAULT NULL,p_casualties_category text DEFAULT NULL,
 p_casualties_count integer DEFAULT NULL,p_release_assignments boolean DEFAULT false,
 p_transfer_lead boolean DEFAULT false,p_agency_type text DEFAULT NULL,p_intake_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; stamp timestamptz;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'main_dispatcher_override_required: Use Override & assign responders with a reason' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF p_expected_updated_at IS NULL OR i.updated_at IS DISTINCT FROM p_expected_updated_at THEN
  RAISE EXCEPTION 'incident_revision_conflict: Refresh this incident before dispatching' USING ERRCODE='40001'; END IF;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 IF r.incident_id IS NULL OR r.revision IS DISTINCT FROM p_intake_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the receiving desk before dispatching' USING ERRCODE='40001'; END IF;
 IF p_status<>'assigned' OR p_station_id IS NULL OR cardinality(coalesce(p_officer_ids,'{}'))=0 THEN
  RAISE EXCEPTION 'responder_required: Select a station and named responders'; END IF;
 IF r.state NOT IN ('awaiting_acceptance','transfer_pending') OR r.target_station_id IS DISTINCT FROM p_station_id THEN
  RAISE EXCEPTION 'The selected station must be the receiving review desk'; END IF;
 PERFORM manage_incident_intake(i.id,'accept',r.revision,p_actor_id,NULL,p_notes);
 SELECT updated_at INTO stamp FROM incidents WHERE id=i.id;
 RETURN dispatch_incident_assignment(i.id,p_status,stamp,p_actor_id,p_station_id,p_officer_ids,
  p_primary_officer_id,p_resource_ids,p_notes,p_casualties_category,p_casualties_count,p_release_assignments,p_transfer_lead,p_agency_type);
END $$;

CREATE FUNCTION public.override_review_and_dispatch_incident(
 p_incident_id uuid,p_status text,p_expected_updated_at timestamptz,p_actor_id uuid,
 p_station_id integer DEFAULT NULL,p_officer_ids uuid[] DEFAULT NULL,p_primary_officer_id uuid DEFAULT NULL,
 p_resource_ids integer[] DEFAULT NULL,p_notes text DEFAULT NULL,p_casualties_category text DEFAULT NULL,
 p_casualties_count integer DEFAULT NULL,p_release_assignments boolean DEFAULT false,
 p_transfer_lead boolean DEFAULT false,p_agency_type text DEFAULT NULL,p_intake_revision integer DEFAULT NULL,p_override_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; stamp timestamptz;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Main Dispatcher override only' USING ERRCODE='42501'; END IF;
 IF nullif(btrim(p_override_reason),'') IS NULL OR length(btrim(p_override_reason))>1000 THEN RAISE EXCEPTION 'override_reason_required: Enter an override reason (1–1000 characters)'; END IF;
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF p_expected_updated_at IS NULL OR i.updated_at IS DISTINCT FROM p_expected_updated_at THEN
  RAISE EXCEPTION 'incident_revision_conflict: Refresh this incident before dispatching' USING ERRCODE='40001'; END IF;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 IF coalesce(r.revision,0) IS DISTINCT FROM p_intake_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the receiving desk before dispatching' USING ERRCODE='40001'; END IF;
 IF p_status<>'assigned' OR p_station_id IS NULL OR cardinality(coalesce(p_officer_ids,'{}'))=0 THEN
  RAISE EXCEPTION 'responder_required: Select a station and named responders'; END IF;
 IF r.incident_id IS NULL OR r.state='main_dispatcher' THEN
  PERFORM manage_incident_intake(i.id,'route',coalesce(r.revision,0),p_actor_id,p_station_id,p_override_reason);
  SELECT * INTO STRICT r FROM incident_intake_routes WHERE incident_id=i.id;
 ELSIF r.state NOT IN ('awaiting_acceptance','transfer_pending') OR r.target_station_id IS DISTINCT FROM p_station_id THEN
  RAISE EXCEPTION 'The selected station must be the receiving review desk'; END IF;
 PERFORM manage_incident_intake(i.id,'override_accept',r.revision,p_actor_id,NULL,p_override_reason);
 SELECT updated_at INTO stamp FROM incidents WHERE id=i.id;
 RETURN dispatch_incident_assignment(i.id,p_status,stamp,p_actor_id,p_station_id,p_officer_ids,
  p_primary_officer_id,p_resource_ids,p_notes,p_casualties_category,p_casualties_count,p_release_assignments,p_transfer_lead,p_agency_type);
END $$;
REVOKE ALL ON FUNCTION public.override_review_and_dispatch_incident(uuid,text,timestamptz,uuid,integer,uuid[],uuid,integer[],text,text,integer,boolean,boolean,text,integer,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.override_review_and_dispatch_incident(uuid,text,timestamptz,uuid,integer,uuid[],uuid,integer[],text,text,integer,boolean,boolean,text,integer,text) TO authenticated,service_role;

-- A caller cannot bypass acknowledgment by calling the old dispatch RPC.
CREATE OR REPLACE FUNCTION public.enforce_intake_dispatch_boundary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r incident_intake_routes%ROWTYPE;
BEGIN
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=NEW.id;
 IF r.incident_id IS NOT NULL AND NEW.status IN ('pending','received','ai_routing') AND NEW.assigned_station_id IS NOT NULL THEN
  RAISE EXCEPTION 'Use desk routing while Pending; station selection is not responder assignment'; END IF;
 IF NEW.status IN ('assigned','in_progress','responding') THEN
  IF r.incident_id IS NOT NULL AND auth.role()='authenticated' AND NOT workflow_actor_is_dispatcher(NEW.id,auth.uid()) THEN
   RAISE EXCEPTION 'The responsible dispatcher is required' USING ERRCODE='42501'; END IF;
  IF NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,'{}'))=0 THEN
   RAISE EXCEPTION 'responder_required: Assign a named responder'; END IF;
  IF OLD.assigned_station_id IS NULL OR OLD.status IN ('pending','received','ai_routing') THEN
   IF r.incident_id IS NULL OR r.state<>'accepted' OR r.owner_station_id IS DISTINCT FROM NEW.assigned_station_id THEN
    RAISE EXCEPTION 'intake_acceptance_required: The receiving desk must acknowledge, or Main Dispatcher must explicitly override'; END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;

-- Acknowledged main-dispatcher work stays visible in Incidents, but is no
-- longer an unacknowledged report in the deadline queue.
DO $$
DECLARE name text; definition text; old text:='r.incident_id IS NULL OR r.state IN (''awaiting_acceptance'',''transfer_pending'',''main_dispatcher'')';
 replacement text:='r.incident_id IS NULL OR r.state IN (''awaiting_acceptance'',''transfer_pending'') OR (r.state=''main_dispatcher'' AND r.accepted_at IS NULL)';
BEGIN
 FOREACH name IN ARRAY ARRAY['get_dispatch_review_queue','escalate_unacknowledged_reports'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=name;
  IF position(old IN definition)=0 THEN RAISE EXCEPTION 'Review queue changed; inspect acknowledgment filtering'; END IF;
  EXECUTE replace(definition,old,replacement);
 END LOOP;
 SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='intake_record_change';
 definition:=replace(definition,'CASE r.state WHEN ''awaiting_acceptance''',
  'CASE WHEN r.basis->>''acceptance_authority''=''main_dispatcher_override'' AND p_action=''main_dispatcher_override_accepted'' THEN ''Main Dispatcher accepted on behalf of ''||(SELECT name FROM agency_stations WHERE id=r.owner_station_id)||''. Reason: ''||(r.basis->>''override_reason'') WHEN p_action=''main_dispatcher_acknowledged'' THEN ''Main Dispatcher acknowledged this report for review.'' ELSE CASE r.state WHEN ''awaiting_acceptance''');
 definition:=replace(definition,'ELSE ''A report needs main dispatcher review.'' END,','ELSE ''A report needs main dispatcher review.'' END END,');
 EXECUTE definition;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
