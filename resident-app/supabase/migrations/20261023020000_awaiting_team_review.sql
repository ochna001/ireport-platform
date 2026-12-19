BEGIN;

-- A station can own a report while no field team exists. Keep the stored legacy
-- status, route and history; only extend review/rejection eligibility.
DO $migration$
DECLARE definition text; branch_start integer; branch_end integer;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='dispatch_incident_assignment';
 branch_start:=strpos(definition,'  IF p_status = ''rejected'' THEN');
 branch_end:=strpos(definition,'  IF p_status NOT IN (''pending'', ''assigned'', ''in_progress'', ''responding'', ''resolved'') THEN');
 IF branch_start=0 OR branch_end<=branch_start THEN RAISE EXCEPTION 'Inspect the rejection workflow before extending review eligibility'; END IF;
 EXECUTE substr(definition,1,branch_start-1)||$rejection$
  IF p_status = 'rejected' THEN
    IF v_incident.status NOT IN ('pending','ai_routing','received','assigned') THEN
      RAISE EXCEPTION 'rejection_status_conflict: Only a report awaiting a response team can be rejected';
    END IF;
    IF NULLIF(btrim(p_notes),'') IS NULL THEN
      RAISE EXCEPTION 'rejection_reason_required: Explain why this report is being rejected';
    END IF;
    IF v_incident.assigned_officer_id IS NOT NULL
       OR cardinality(coalesce(v_incident.assigned_officer_ids,'{}'::uuid[]))>0
       OR cardinality(coalesce(v_incident.assigned_resource_ids,'{}'::integer[]))>0
       OR (p_station_id IS NOT NULL AND p_station_id IS DISTINCT FROM v_incident.assigned_station_id)
       OR p_primary_officer_id IS NOT NULL
       OR cardinality(coalesce(p_officer_ids,'{}'::uuid[]))>0
       OR cardinality(coalesce(p_resource_ids,'{}'::integer[]))>0
       OR EXISTS(SELECT 1 FROM incident_station_assignments a
         WHERE a.incident_id=p_incident_id
           AND (a.dispatched_at IS NOT NULL
             OR cardinality(coalesce(a.assigned_officer_ids,'{}'::uuid[]))>0
             OR cardinality(coalesce(a.assigned_resource_ids,'{}'::integer[]))>0
             OR cardinality(coalesce(a.arrived_officer_ids,'{}'::uuid[]))>0
             OR cardinality(coalesce(a.completed_officer_ids,'{}'::uuid[]))>0))
       OR EXISTS(SELECT 1 FROM backup_requests WHERE incident_id=p_incident_id AND status IN ('pending','acknowledged','assigned')) THEN
      RAISE EXCEPTION 'rejection_assignment_conflict: A report with a recorded response team or open assistance request cannot be rejected';
    END IF;
    UPDATE incidents SET status='rejected',updated_at=v_now,updated_by=p_actor_id::text WHERE id=p_incident_id;
    PERFORM workflow_record_status_history(p_incident_id,'rejected',btrim(p_notes),p_actor_id,v_now);
    RETURN jsonb_build_object('success',true,'status','rejected','updated_at',v_now);
  END IF;

$rejection$||substr(definition,branch_end);
END $migration$;

CREATE OR REPLACE FUNCTION public.get_dispatch_review_queue(p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role IN ('Admin','Chief','Desk Officer')) THEN
  RAISE EXCEPTION 'A dispatcher is required' USING ERRCODE='42501'; END IF;
 WITH ready AS (
  SELECT i.id,i.incident_reference AS reference,s.name AS desk,coalesce(r.state,'main_dispatcher') AS state,
   coalesce(r.routed_at,i.created_at) AS waiting_since,NULL::timestamptz AS due_at,false AS overdue
  FROM incidents i LEFT JOIN incident_intake_routes r ON r.incident_id=i.id
  LEFT JOIN agency_stations s ON s.id=coalesce(i.assigned_station_id,r.owner_station_id,r.target_station_id)
  WHERE i.status IN ('pending','received','ai_routing','assigned')
   AND i.assigned_officer_id IS NULL AND cardinality(coalesce(i.assigned_officer_ids,'{}'))=0
   AND (intake_actor_is_main(p_actor_id) OR workflow_actor_is_station_dispatcher(coalesce(i.assigned_station_id,r.owner_station_id,r.target_station_id),p_actor_id))
 ) SELECT jsonb_build_object('total',count(*),'overdue',0,'items',coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM
  (SELECT * FROM ready ORDER BY waiting_since,id LIMIT 5)x),'[]'::jsonb)) INTO result FROM ready;
 RETURN result;
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
