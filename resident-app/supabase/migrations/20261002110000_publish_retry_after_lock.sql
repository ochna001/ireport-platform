-- Recheck the operation after serializing publishers on the incident row.
CREATE OR REPLACE FUNCTION public.publish_final_report(
  p_incident_id uuid,
  p_expected_revision integer,
  p_operation_id uuid,
  p_publisher_id uuid,
  p_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_draft public.final_report_drafts%ROWTYPE;
  v_report public.final_reports%ROWTYPE;
  v_unfinished integer;
  v_override text := NULLIF(btrim(p_override_reason), '');
BEGIN
  PERFORM public.workflow_require_dispatch_actor(p_incident_id, p_publisher_id);
  IF p_operation_id IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'A stable publish operation id and expected draft revision are required';
  END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  -- A second publisher may have committed while this request waited for the lock.
  SELECT * INTO v_report FROM public.final_reports
    WHERE publish_operation_id = p_operation_id;
  IF FOUND THEN
    IF v_report.incident_id IS DISTINCT FROM p_incident_id
       OR v_report.completed_by_user_id IS DISTINCT FROM p_publisher_id THEN
      RAISE EXCEPTION 'publish_operation_conflict: Operation id belongs to a different publication';
    END IF;
    RETURN to_jsonb(v_report);
  END IF;

  IF v_incident.status = 'closed' THEN
    RAISE EXCEPTION 'incident_is_locked: Incident is already closed';
  END IF;
  SELECT * INTO v_draft FROM public.final_report_drafts
    WHERE incident_id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'draft_revision_conflict: Reload the report before publishing' USING ERRCODE = '40001';
  END IF;
  IF v_draft.status <> 'ready_for_review' THEN
    RAISE EXCEPTION 'Report must be submitted for review before it can be published';
  END IF;
  IF jsonb_typeof(v_draft.draft_details) IS DISTINCT FROM 'object' OR v_draft.draft_details = '{}'::jsonb
     OR NOT EXISTS (
       SELECT 1 FROM jsonb_each_text(v_draft.draft_details) e(key, value)
       WHERE key IN ('summary', 'actionsTaken', 'outcome', 'narrative', 'fireLocation',
                     'classOfFire', 'disaster_type', 'natureOfCall', 'incidentLocation')
         AND NULLIF(btrim(value), '') IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'Report documentation is incomplete';
  END IF;

  SELECT count(*) INTO v_unfinished
    FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id
      AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress');
  v_unfinished := v_unfinished + (
    SELECT count(*) FROM public.backup_requests b
    WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
  );
  IF v_unfinished > 0 AND v_override IS NULL THEN
    RAISE EXCEPTION 'unfinished_assignments: Complete every participating station assignment before publishing';
  END IF;
  IF v_override IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_publisher_id AND (p.role = 'Admin' OR p.email = 'pin-admin@system.ireport.local')
  ) THEN
    RAISE EXCEPTION 'Only an administrator can override unfinished assignments' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.final_reports (
    incident_id, report_details, completed_by_user_id, completed_at,
    publish_operation_id, publication_override_reason
  ) VALUES (
    p_incident_id, v_draft.draft_details, p_publisher_id, now(),
    p_operation_id, v_override
  ) RETURNING * INTO v_report;

  UPDATE public.incidents SET status = 'closed', resolved_at = COALESCE(resolved_at, now()),
    updated_at = now(), updated_by = p_publisher_id::text
    WHERE id = p_incident_id;
  PERFORM public.workflow_record_status_history(p_incident_id, 'closed',
    CASE WHEN v_override IS NULL THEN 'Final report published' ELSE 'Final report published with override: ' || v_override END,
    p_publisher_id, now());
  UPDATE public.final_report_drafts SET status = 'published',
    revision = revision + 1, updated_at = now(), published_at = now(),
    published_by_user_id = p_publisher_id
    WHERE id = v_draft.id;
  INSERT INTO public.incident_assignment_history
    (incident_id, action, before_state, after_state, actor_id, notes)
  VALUES (p_incident_id, 'final_report_published', to_jsonb(v_incident),
    jsonb_build_object('report_id', v_report.id, 'operation_id', p_operation_id, 'status', 'closed'),
    p_publisher_id, v_override);
  RETURN to_jsonb(v_report);
END;
$$;

