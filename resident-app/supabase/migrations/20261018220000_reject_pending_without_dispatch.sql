BEGIN;

-- Rejection is a review decision, before any response assignment exists.
-- Patch the existing atomic workflow so its dispatch/release guards stay intact.
DO $migration$
DECLARE
  definition text;
  marker text := '  IF p_status NOT IN (''pending'', ''assigned'', ''in_progress'', ''responding'', ''resolved'') THEN';
  rejection text := $branch$
  IF p_status = 'rejected' THEN
    IF v_incident.status NOT IN ('pending', 'ai_routing', 'received') THEN
      RAISE EXCEPTION 'rejection_status_conflict: Only a pending report can be rejected';
    END IF;
    IF NULLIF(btrim(p_notes), '') IS NULL THEN
      RAISE EXCEPTION 'rejection_reason_required: Explain why this report is being rejected';
    END IF;
    IF v_incident.assigned_station_id IS NOT NULL
       OR v_incident.assigned_officer_id IS NOT NULL
       OR cardinality(coalesce(v_incident.assigned_officer_ids, '{}'::uuid[])) > 0
       OR cardinality(coalesce(v_incident.assigned_resource_ids, '{}'::integer[])) > 0
       OR p_station_id IS NOT NULL
       OR p_primary_officer_id IS NOT NULL
       OR cardinality(coalesce(p_officer_ids, '{}'::uuid[])) > 0
       OR cardinality(coalesce(p_resource_ids, '{}'::integer[])) > 0
       OR EXISTS (SELECT 1 FROM incident_station_assignments
         WHERE incident_id = p_incident_id AND status IN ('pending', 'accepted', 'assigned', 'in_progress'))
       OR EXISTS (SELECT 1 FROM backup_requests
         WHERE incident_id = p_incident_id AND status IN ('pending', 'acknowledged')) THEN
      RAISE EXCEPTION 'rejection_assignment_conflict: A report with an active response cannot be rejected';
    END IF;
    UPDATE incidents SET status = 'rejected', updated_at = v_now,
      updated_by = p_actor_id::text WHERE id = p_incident_id;
    PERFORM workflow_record_status_history(p_incident_id, 'rejected', btrim(p_notes), p_actor_id, v_now);
    RETURN jsonb_build_object('success', true, 'status', 'rejected', 'updated_at', v_now);
  END IF;
$branch$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'dispatch_incident_assignment';
  IF position('rejection_reason_required' IN definition) > 0 THEN RETURN; END IF;
  IF position(marker IN definition) = 0 THEN
    RAISE EXCEPTION 'Dispatch workflow changed; inspect rejection insertion point';
  END IF;
  EXECUTE replace(definition, marker, rejection || E'\n' || marker);
END $migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
