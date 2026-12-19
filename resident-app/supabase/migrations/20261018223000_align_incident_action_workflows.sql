BEGIN;

-- Notes on a finished report must not run through responder assignment again.
DO $migration$
DECLARE definition text; marker text := '  IF p_status = ''rejected'' THEN';
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='dispatch_incident_assignment';
 IF position('terminal_assignment_locked' IN definition)=0 THEN
  IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Rejection workflow changed; inspect terminal notes'; END IF;
  EXECUTE replace(definition,marker,$branch$
  IF p_status=v_incident.status AND p_status IN ('resolved','rejected') THEN
    IF (p_agency_type IS NOT NULL AND lower(p_agency_type) IS DISTINCT FROM lower(v_incident.agency_type))
      OR (p_station_id IS NOT NULL AND p_station_id IS DISTINCT FROM v_incident.assigned_station_id)
      OR (p_primary_officer_id IS NOT NULL AND p_primary_officer_id IS DISTINCT FROM v_incident.assigned_officer_id)
      OR (p_officer_ids IS NOT NULL AND NOT (p_officer_ids @> coalesce(v_incident.assigned_officer_ids,'{}')
        AND coalesce(v_incident.assigned_officer_ids,'{}') @> p_officer_ids))
      OR (p_resource_ids IS NOT NULL AND NOT (p_resource_ids @> coalesce(v_incident.assigned_resource_ids,'{}')
        AND coalesce(v_incident.assigned_resource_ids,'{}') @> p_resource_ids)) THEN
      RAISE EXCEPTION 'terminal_assignment_locked: Reopen this report before changing its response assignment';
    END IF;
    IF NULLIF(btrim(p_notes),'') IS NULL THEN
      RAISE EXCEPTION 'operational_note_required: Enter a note to save'; END IF;
    UPDATE incidents SET updated_at=v_now,updated_by=p_actor_id::text WHERE id=p_incident_id;
    INSERT INTO incident_assignment_history(incident_id,action,before_state,after_state,actor_id,notes)
      VALUES(p_incident_id,'incident_note_added',jsonb_build_object('status',p_status),
        jsonb_build_object('status',p_status),p_actor_id,btrim(p_notes));
    RETURN jsonb_build_object('success',true,'status',p_status,'updated_at',v_now);
  END IF;
$branch$||E'\n'||marker);
 END IF;
END $migration$;

-- A fresh deployment must clear an earlier operational release, including
-- when it reuses the same station's historical assignment row.
DO $migration$
DECLARE definition text; marker text := 'assigned_officer_ids = EXCLUDED.assigned_officer_ids,';
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='dispatch_incident_assignment';
 IF position('operational_released_at = NULL' IN definition)=0 THEN
  IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Assignment upsert changed; inspect release reset'; END IF;
  EXECUTE replace(definition,marker,
   'operational_released_at = NULL, operational_released_by = NULL,
    arrived_officer_ids = CASE WHEN incident_station_assignments.status=''released''
      OR incident_station_assignments.operational_released_at IS NOT NULL
      OR incident_station_assignments.assigned_officer_ids IS DISTINCT FROM EXCLUDED.assigned_officer_ids
      THEN ''{}''::uuid[] ELSE incident_station_assignments.arrived_officer_ids END,
    '||marker);
 END IF;
END $migration$;

-- AI approval must use the same ownership, availability, intake, team and audit
-- transaction as a manually selected response plan.
CREATE OR REPLACE FUNCTION public.approve_dispatch_recommendation(
 p_recommendation_id uuid,p_incident_id uuid,p_station_id integer,
 p_officer_ids uuid[] DEFAULT ARRAY[]::uuid[],p_resource_ids integer[] DEFAULT ARRAY[]::integer[],
 p_approved_by uuid DEFAULT NULL,p_override_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
 recommendation_row dispatch_recommendations%ROWTYPE;
 incident_row incidents%ROWTYPE;
 agency_code text;
 result jsonb;
BEGIN
 PERFORM workflow_require_actor_identity(p_approved_by);
 SELECT * INTO recommendation_row FROM dispatch_recommendations
  WHERE id=p_recommendation_id AND incident_id=p_incident_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Dispatch recommendation not found'; END IF;
 IF recommendation_row.state NOT IN ('ready','revised') THEN
  RAISE EXCEPTION 'Dispatch recommendation is not awaiting approval'; END IF;
 IF recommendation_row.expires_at IS NOT NULL AND recommendation_row.expires_at<now() THEN
  RAISE EXCEPTION 'Dispatch recommendation has expired'; END IF;
 SELECT * INTO incident_row FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
 IF incident_row.status IN ('resolved','closed','rejected','cancelled') THEN
  RAISE EXCEPTION 'terminal_incident: Reopen this report before dispatching'; END IF;
 SELECT lower(a.short_name) INTO agency_code FROM agency_stations s
  JOIN agencies a ON a.id=s.agency_id WHERE s.id=p_station_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'dispatch_plan_required: Select a valid station'; END IF;
 result:=dispatch_incident_assignment(p_incident_id=>p_incident_id,p_status=>'assigned',
  p_expected_updated_at=>incident_row.updated_at,p_actor_id=>p_approved_by,
  p_station_id=>p_station_id,p_officer_ids=>coalesce(p_officer_ids,'{}'),
  p_primary_officer_id=>p_officer_ids[1],p_resource_ids=>coalesce(p_resource_ids,'{}'),
  p_notes=>p_override_reason,p_agency_type=>agency_code);
 INSERT INTO resource_reservations(incident_id,recommendation_id,resource_id,reserved_by)
  SELECT p_incident_id,p_recommendation_id,wanted.id,p_approved_by
  FROM unnest(coalesce(p_resource_ids,'{}')) AS wanted(id);
 UPDATE dispatch_recommendations SET state='approved',approved_by=p_approved_by,
  approved_at=now(),override_reason=p_override_reason,updated_at=now()
  WHERE id=p_recommendation_id;
 INSERT INTO dispatch_decisions(incident_id,recommendation_id,action,dispatcher_id,final_values,reason)
  VALUES(p_incident_id,p_recommendation_id,'approve',p_approved_by,
   jsonb_build_object('station_id',p_station_id,'officer_ids',coalesce(p_officer_ids,'{}'),
    'resource_ids',coalesce(p_resource_ids,'{}')),p_override_reason);
 RETURN result||jsonb_build_object('incident_id',p_incident_id,'recommendation_id',p_recommendation_id,
  'station_id',p_station_id,'officer_ids',coalesce(p_officer_ids,'{}'),
  'resource_ids',coalesce(p_resource_ids,'{}'));
END $$;

-- Retain the existing restore/history logic while handling an unavailable
-- prior team and clearing the operational-release markers on a restored team.
DO $migration$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='reopen_incident';
 IF position('v_reopen_status' IN definition)=0 THEN
  IF position('-- 4. ATOMICALLY update incidents' IN definition)=0 THEN
   RAISE EXCEPTION 'Reopen workflow changed; inspect restore logic'; END IF;
  definition:=replace(definition,'v_reason text;',E'v_reason text;\n  v_reopen_status text;\n  v_reopen_from text;');
  definition:=replace(definition,'  -- 4. ATOMICALLY update incidents',$patch$
  v_reopen_from:=v_incident.status;
  v_reopen_status:=CASE WHEN cardinality(v_restored_officer_ids)>0 THEN 'in_progress' ELSE 'pending' END;
  IF v_reopen_status='pending' THEN
    v_unavailable_resource_ids:=coalesce(v_prior_resource_ids,'{}');
    v_restored_resource_ids:='{}';
    v_team_is_done:=true;
  END IF;
  -- 4. ATOMICALLY update incidents$patch$);
  definition:=replace(definition,'status = ''in_progress'',','status = v_reopen_status,');
  definition:=replace(definition,'resolved_at = NULL,',
   'resolved_at = NULL, assigned_station_id = CASE WHEN v_reopen_status=''pending'' THEN NULL ELSE assigned_station_id END,');
  definition:=replace(definition,'status = CASE WHEN v_team_is_done THEN ''completed'' ELSE ''in_progress'' END,',
   'status = CASE WHEN v_reopen_status=''pending'' THEN ''released'' WHEN v_team_is_done THEN ''completed'' ELSE ''in_progress'' END,
    operational_released_at = CASE WHEN v_reopen_status=''pending'' THEN coalesce(operational_released_at,v_now) ELSE NULL END,
    operational_released_by = CASE WHEN v_reopen_status=''pending'' THEN p_actor_id ELSE NULL END,
    arrived_officer_ids = ''{}''::uuid[],');
  definition:=replace(definition,'p_incident_id, ''in_progress'',','p_incident_id, v_reopen_status,');
  definition:=replace(definition,'v_last_history.to_status, ''in_progress'',','v_reopen_from, v_reopen_status,');
  definition:=replace(definition,'v_reason := CASE',
   'v_reason := CASE WHEN v_reopen_status=''pending'' THEN ''reopened_pending_review''');
  EXECUTE definition;
 END IF;
END $migration$;

-- Existing support actions differed on which terminal statuses they blocked.
DO $migration$
DECLARE name text; definition text; marker text; guard text;
BEGIN
 FOREACH name IN ARRAY ARRAY['route_backup_request','respond_to_backup_request',
  'dispatch_backup_request','dispatch_joined_agency_team'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
   JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=name;
  IF position('terminal_incident:' IN definition)=0 THEN
   IF name='dispatch_joined_agency_team' THEN
    marker:='IF NOT FOUND OR v_incident.status = ''closed'' THEN';
    guard:='IF v_incident.status IN (''resolved'',''closed'',''rejected'',''cancelled'') THEN
      RAISE EXCEPTION ''terminal_incident: Reopen this report before requesting or dispatching support''; END IF;';
   ELSE
    marker:='SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;';
    guard:=CASE WHEN name='dispatch_backup_request' THEN 'IF v_incident_status'
      ELSE 'IF v_incident.status' END||' IN (''resolved'',''closed'',''rejected'',''cancelled'')'
      ||CASE WHEN name='respond_to_backup_request' THEN ' AND p_decision=''accepted''' ELSE '' END
      ||' THEN RAISE EXCEPTION ''terminal_incident: Reopen this report before requesting or dispatching support''; END IF;';
   END IF;
   IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Support workflow % changed; inspect guard location',name; END IF;
   IF name='dispatch_joined_agency_team' THEN
    definition:=replace(definition,marker,guard||E'\n  '||marker);
   ELSE
    definition:=replace(definition,marker,marker||E'\n  '||guard);
   END IF;
  END IF;
  IF name='route_backup_request' AND position('a.status<>''released''' IN definition)=0 THEN
   definition:=replace(definition,'a.station_id = p_target_station_id',
    'a.station_id = p_target_station_id AND (a.status<>''released'' OR a.role<>''supporting'')');
  END IF;
  IF name='dispatch_backup_request' AND position('operational_released_at = NULL' IN definition)=0 THEN
   IF position('completed_at = NULL,' IN definition)=0 THEN RAISE EXCEPTION 'Support reuse changed; inspect release reset'; END IF;
   definition:=replace(definition,'completed_at = NULL,',
    'completed_at = NULL, operational_released_at = NULL, operational_released_by = NULL, arrived_officer_ids = ''{}''::uuid[],');
  END IF;
  EXECUTE definition;
 END LOOP;
END $migration$;

NOTIFY pgrst,'reload schema';
COMMIT;
