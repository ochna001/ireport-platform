begin;
CREATE OR REPLACE FUNCTION public.publish_final_report(p_incident_id uuid, p_expected_revision integer, p_operation_id uuid, p_publisher_id uuid, p_override_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_draft public.final_report_drafts%ROWTYPE;
  v_report public.final_reports%ROWTYPE; v_snapshot jsonb; v_publication_version integer;
  v_unfinished integer;
  v_override text := NULLIF(btrim(p_override_reason), '');
BEGIN
  PERFORM public.workflow_require_station_report_actor(p_incident_id,p_publisher_id,'Chief');
  IF p_operation_id IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'A stable publish operation id and expected draft revision are required';
  END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  IF v_incident.status='rejected' THEN
    RAISE EXCEPTION 'rejected_report_final_report_unavailable: Rejected reports do not have a response final report. See the rejection reason in history.';
  END IF;


  SELECT report INTO v_snapshot FROM public.final_report_versions WHERE publish_operation_id=p_operation_id;
  IF FOUND THEN
    IF v_snapshot->>'incident_id' IS DISTINCT FROM p_incident_id::text
       OR v_snapshot->>'completed_by_user_id' IS DISTINCT FROM p_publisher_id::text THEN
      RAISE EXCEPTION 'publish_operation_conflict: Operation id belongs to a different publication';
    END IF;
    RETURN v_snapshot;
  END IF;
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
  IF v_draft.reviewed_by_user_id IS NULL OR v_draft.reviewed_at IS NULL
     OR v_draft.reviewed_revision IS DISTINCT FROM v_draft.revision
     OR v_draft.reviewed_revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'desk_review_required: A Desk Officer must review this exact draft revision before Chief approval';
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

  -- The current primary station's submitted team report remains valid across lead handover.
  IF v_incident.assigned_officer_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    JOIN public.unit_reports u ON u.incident_id = a.incident_id
      AND (u.station_assignment_id = a.id OR (u.station_assignment_id IS NULL AND u.responder_id = v_incident.assigned_officer_id))
    JOIN public.agencies g ON g.id = a.agency_id
    WHERE a.incident_id = p_incident_id AND a.role = 'lead'
      AND a.station_id = v_incident.assigned_station_id
      AND v_incident.assigned_officer_id = ANY(a.assigned_officer_ids)
      AND CASE lower(u.agency) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(u.agency) END =
          CASE lower(g.short_name) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(g.short_name) END
  ) THEN
    RAISE EXCEPTION 'lead_report_required: The primary station must submit its team report before publication';
  END IF;
  IF v_override IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_publisher_id AND (p.role = 'Admin' OR p.email = 'pin-admin@system.ireport.local')
  ) THEN
    RAISE EXCEPTION 'Only an administrator can override unfinished assignments' USING ERRCODE = '42501';
  END IF;


  SELECT * INTO v_report FROM public.final_reports WHERE incident_id=p_incident_id FOR UPDATE;
  IF FOUND THEN
    UPDATE public.final_reports SET report_details=v_draft.draft_details,
      completed_by_user_id=p_publisher_id,completed_at=now(),
      publish_operation_id=p_operation_id,publication_override_reason=v_override
      WHERE id=v_report.id RETURNING * INTO v_report;
  ELSE
  INSERT INTO public.final_reports (
    incident_id, report_details, completed_by_user_id, completed_at,
    publish_operation_id, publication_override_reason
  ) VALUES (
    p_incident_id, v_draft.draft_details, p_publisher_id, now(),
    p_operation_id, v_override
  ) RETURNING * INTO v_report;


  END IF;
  UPDATE public.final_reports SET
    prepared_by_user_id=coalesce(v_draft.prepared_by_user_id,v_draft.author_id),
    reviewed_by_user_id=v_draft.reviewed_by_user_id,reviewed_at=v_draft.reviewed_at,
    approved_by_user_id=auth.uid(),approved_at=now(),
    publication_attribution=jsonb_build_object(
      'prepared_by_user_id',coalesce(v_draft.prepared_by_user_id,v_draft.author_id),
      'prepared_by_name',(SELECT display_name FROM profiles WHERE id=coalesce(v_draft.prepared_by_user_id,v_draft.author_id)),
      'reviewed_by_user_id',v_draft.reviewed_by_user_id,
      'reviewed_by_name',(SELECT display_name FROM profiles WHERE id=v_draft.reviewed_by_user_id),
      'reviewed_at',v_draft.reviewed_at,'reviewed_revision',v_draft.reviewed_revision,
      'approved_by_user_id',auth.uid(),'approved_by_name',(SELECT display_name FROM profiles WHERE id=auth.uid()),
      'approved_at',now())
    WHERE id=v_report.id RETURNING * INTO v_report;
  SELECT coalesce(max(publication_version),0)+1 INTO v_publication_version
    FROM public.final_report_versions WHERE incident_id=p_incident_id;
  INSERT INTO public.final_report_versions(incident_id,publication_version,publish_operation_id,
    published_by_user_id,published_at,report)
    VALUES(p_incident_id,v_publication_version,p_operation_id,p_publisher_id,now(),to_jsonb(v_report));
  UPDATE public.incidents SET status = 'closed', resolved_at = COALESCE(resolved_at, now()),
    updated_at = now(), updated_by = p_publisher_id::text
    WHERE id = p_incident_id;

  -- Complete all participating station assignments on the published incident.
  -- Preserves actual completed_officer_ids (does NOT invent completion for officers without reports).
  -- The override waiver is recorded in final_reports, assignment history, and status history.
  UPDATE public.incident_station_assignments
    SET status = 'completed',
        completed_at = COALESCE(completed_at, now()),
        revision = revision + 1,
        updated_at = now()
    WHERE incident_id = p_incident_id AND status IN ('pending', 'accepted', 'assigned', 'in_progress');

  -- Release officers to available if they have no other active assignments
  UPDATE public.profiles p
  SET status = 'available'
  WHERE p.id IN (
    SELECT unnest(a.assigned_officer_ids)
    FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id
    UNION
    SELECT unnest(i.assigned_officer_ids)
    FROM public.incidents i
    WHERE i.id = p_incident_id
    UNION
    SELECT i.assigned_officer_id
    FROM public.incidents i
    WHERE i.id = p_incident_id AND i.assigned_officer_id IS NOT NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.incident_station_assignments other
    WHERE other.incident_id <> p_incident_id
      AND other.status IN ('accepted', 'assigned', 'in_progress')
      AND p.id = ANY(other.assigned_officer_ids)
  );

  -- Release resources to available if they have no other active assignments
  UPDATE public.agency_resources r
  SET status = 'available', updated_at = now()
  WHERE r.id IN (
    SELECT unnest(a.assigned_resource_ids)
    FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id
    UNION
    SELECT unnest(i.assigned_resource_ids)
    FROM public.incidents i
    WHERE i.id = p_incident_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.incident_station_assignments other
    WHERE other.incident_id <> p_incident_id
      AND other.status IN ('accepted', 'assigned', 'in_progress')
      AND r.id = ANY(other.assigned_resource_ids)
  );

  -- Resolve any open assistance requests
  UPDATE public.backup_requests SET status='cancelled',cancelled_at=now(),cancelled_by=p_publisher_id,
      admin_notes='Incident record closed before assistance was dispatched'
    WHERE incident_id=p_incident_id AND status IN ('pending','acknowledged');
  UPDATE public.backup_requests b SET status='resolved',resolved_at=now(),resolved_by=p_publisher_id
    WHERE b.incident_id=p_incident_id AND b.status='assigned'
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.backup_request_id=b.id AND a.operational_released_at IS NULL AND a.status <> 'released');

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
    jsonb_build_object('report_id', v_report.id, 'operation_id', p_operation_id, 'status', 'closed', 'publication_policy', 'primary_lead_report', 'lead_officer_id', v_incident.assigned_officer_id),
    p_publisher_id, v_override);
  RETURN to_jsonb(v_report);
END;
$function$
;
commit;
