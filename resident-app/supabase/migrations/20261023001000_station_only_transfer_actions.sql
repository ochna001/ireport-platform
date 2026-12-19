BEGIN;
-- A station can transfer responsibility before a team is assigned. Field team
-- transfers retain the existing dispatcher and operational release boundaries.
DO $migration$
DECLARE definition text; marker text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='dispatch_incident_assignment';
 marker := 'IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect routing transfer authority'; END IF;
 definition:=replace(definition,marker,$guard$
 IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) AND NOT (
  v_incident.status='assigned' AND v_incident.assigned_officer_id IS NULL
  AND cardinality(coalesce(v_incident.assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(v_incident.assigned_resource_ids,'{}'))=0
  AND cardinality(coalesce(p_officer_ids,'{}'))=0 AND p_primary_officer_id IS NULL AND cardinality(coalesce(p_resource_ids,'{}'))=0
  AND workflow_actor_is_dispatcher(p_incident_id,p_actor_id)) THEN
$guard$);
 marker := 'SET role = ''supporting'', revision = revision + 1,';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect empty station transfer roster'; END IF;
 definition:=replace(definition,marker,$empty_roster$
 SET role = 'supporting',
  status = CASE WHEN cardinality(coalesce(assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(assigned_resource_ids,'{}'))=0 THEN 'released' ELSE status END,
  operational_released_at = CASE WHEN cardinality(coalesce(assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(assigned_resource_ids,'{}'))=0 THEN v_now ELSE operational_released_at END,
  revision = revision + 1,
$empty_roster$);
 EXECUTE definition;

 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='enforce_intake_dispatch_boundary';
 marker := 'IF NOT responder_progress AND actor IS NOT NULL AND NOT workflow_actor_is_station_dispatcher(NEW.assigned_station_id,actor) THEN';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect transfer trigger authority'; END IF;
 definition:=replace(definition,marker,$guard$
 IF NOT responder_progress AND actor IS NOT NULL AND NOT workflow_actor_is_station_dispatcher(NEW.assigned_station_id,actor)
 AND NOT (NEW.status='assigned' AND OLD.status='assigned'
  AND OLD.assigned_officer_id IS NULL AND cardinality(coalesce(OLD.assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(OLD.assigned_resource_ids,'{}'))=0
  AND NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(NEW.assigned_resource_ids,'{}'))=0
  AND workflow_actor_is_station_dispatcher(OLD.assigned_station_id,actor)) THEN
$guard$);
 EXECUTE definition;

 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='manage_incident_intake';
 marker := 'IF i.assigned_station_id IS NOT NULL OR i.status IN (''assigned'',''in_progress'',''responding'')';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect routing transfer boundary'; END IF;
 definition:=replace(definition,marker,'IF i.assigned_officer_id IS NOT NULL OR i.status IN (''in_progress'',''responding'')');
 marker := 'prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect station-only routing handoff'; END IF;
 definition:=replace(definition,marker,$transfer$
 IF i.status='assigned' AND i.assigned_station_id IS NOT NULL THEN
  IF destination IS NOT NULL THEN
   RETURN dispatch_incident_assignment(p_incident_id=>i.id,p_status=>'assigned',p_expected_updated_at=>i.updated_at,p_actor_id=>p_actor_id,
    p_station_id=>destination,p_officer_ids=>'{}'::uuid[],p_primary_officer_id=>NULL,p_resource_ids=>'{}'::integer[],
    p_notes=>p_notes,p_transfer_lead=>true,p_agency_type=>(SELECT lower(a.short_name) FROM agency_stations s JOIN agencies a ON a.id=s.agency_id WHERE s.id=destination));
  END IF;
  PERFORM dispatch_incident_assignment(p_incident_id=>i.id,p_status=>'pending',p_expected_updated_at=>i.updated_at,p_actor_id=>p_actor_id,
   p_officer_ids=>'{}'::uuid[],p_primary_officer_id=>NULL,p_resource_ids=>'{}'::integer[],p_notes=>p_notes);
 END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
$transfer$);
 EXECUTE definition;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
