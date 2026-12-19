-- Reconcile station teams, supporting redispatch, resource availability, and completion records.
BEGIN;

-- 1. Support redispatch of released teams (Blocker 1 fix)
CREATE OR REPLACE FUNCTION public.dispatch_joined_agency_team(
  p_incident_id uuid,
  p_station_id integer,
  p_officer_ids uuid[],
  p_resource_ids integer[],
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_source_agency integer;
  v_request public.backup_requests%ROWTYPE;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_key text := 'joined-agency:' || p_incident_id::text || ':station:' || p_station_id::text;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status = 'closed' THEN
    RAISE EXCEPTION 'Incident is missing or closed';
  END IF;
  IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
    RAISE EXCEPTION 'The receiving station dispatcher or System Admin must dispatch this supporting team' USING ERRCODE = '42501';
  END IF;
  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id = p_station_id;
  IF NOT FOUND OR p_station_id = v_incident.assigned_station_id THEN
    RAISE EXCEPTION 'Choose a supporting station';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.incident_agencies
    WHERE incident_id = p_incident_id AND agency_id = v_agency_id AND acknowledged_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This supporting agency must accept its invitation before dispatch';
  END IF;
  SELECT * INTO v_request FROM public.backup_requests WHERE request_key = v_key FOR UPDATE;
  IF FOUND AND v_request.status = 'assigned' THEN
    SELECT * INTO v_assignment FROM public.incident_station_assignments WHERE id = v_request.dispatch_assignment_id;
    IF v_assignment.assigned_officer_ids @> COALESCE(p_officer_ids, '{}')
      AND COALESCE(p_officer_ids, '{}') @> v_assignment.assigned_officer_ids
      AND v_assignment.assigned_resource_ids @> COALESCE(p_resource_ids, '{}')
      AND COALESCE(p_resource_ids, '{}') @> v_assignment.assigned_resource_ids THEN
      RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
    END IF;
    RAISE EXCEPTION 'This station already dispatched a different team. Reload its assignment before making changes.';
  END IF;

  -- Block if an active (non-released) team already exists for this station
  IF EXISTS (
    SELECT 1 FROM public.incident_station_assignments
    WHERE incident_id = p_incident_id AND station_id = p_station_id AND status <> 'released'
  ) THEN
    RAISE EXCEPTION 'This station already has a team for this incident. Review its existing station assignment.';
  END IF;

  IF v_request.id IS NULL THEN
    SELECT agency_id INTO v_source_agency FROM public.agency_stations WHERE id = v_incident.assigned_station_id;
    INSERT INTO public.backup_requests (
      incident_id, requested_by, requested_agency_id, requested_station_id,
      target_agency_id, target_station_id, status, request_key, request_details,
      routing_state, acknowledged_at, acknowledged_by
    ) VALUES (
      p_incident_id, p_actor_id, v_source_agency, v_incident.assigned_station_id,
      v_agency_id, p_station_id, 'acknowledged', v_key, '{"source":"joined_agency"}',
      'accepted', now(), p_actor_id
    ) RETURNING * INTO v_request;
  ELSIF v_request.status = 'cancelled' THEN
    UPDATE public.backup_requests
    SET status = 'acknowledged', routing_state = 'accepted', acknowledged_at = now(),
        acknowledged_by = p_actor_id, cancelled_at = NULL, cancelled_by = NULL,
        dispatch_assignment_id = NULL, updated_at = now()
    WHERE id = v_request.id RETURNING * INTO v_request;
  ELSIF v_request.status <> 'acknowledged' THEN
    RAISE EXCEPTION 'This supporting request is no longer awaiting dispatch';
  END IF;

  RETURN public.dispatch_backup_request(v_request.id, p_station_id, p_officer_ids, p_resource_ids, p_actor_id);
END;
$$;

-- 2. Dispatch backup request with strict team protection (Blocker 1 fix)
CREATE OR REPLACE FUNCTION public.dispatch_backup_request(
  p_request_id bigint,
  p_station_id integer,
  p_officer_ids uuid[],
  p_resource_ids integer[],
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_station_agency_id integer;
  v_incident_status text;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_existing public.incident_station_assignments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT status INTO v_incident_status FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
    RAISE EXCEPTION 'A dispatcher for the receiving station is required to dispatch' USING ERRCODE = '42501';
  END IF;
  IF v_request.status = 'assigned' AND v_request.dispatch_assignment_id IS NOT NULL THEN
    SELECT * INTO v_assignment FROM public.incident_station_assignments WHERE id = v_request.dispatch_assignment_id;
    RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
  END IF;
  IF v_incident_status = 'closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.incidents WHERE id = v_request.incident_id AND assigned_station_id = p_station_id
  ) THEN
    RAISE EXCEPTION 'cannot_overwrite_primary_team: Station is assigned as the primary station for this incident';
  END IF;
  IF v_request.status <> 'acknowledged' OR v_request.target_station_id IS DISTINCT FROM p_station_id THEN
    RAISE EXCEPTION 'Accept this request for the selected station before dispatching';
  END IF;
  SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_station_id FOR UPDATE;
  IF NOT FOUND OR v_station_agency_id IS DISTINCT FROM v_request.target_agency_id THEN
    RAISE EXCEPTION 'Receiving station does not belong to the accepted agency';
  END IF;
  IF COALESCE(cardinality(p_officer_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Select at least one responder for the supporting assignment';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = ANY(COALESCE(p_officer_ids, '{}'::uuid[])) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = ANY(COALESCE(p_resource_ids, '{}'::integer[])) ORDER BY id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_officer_ids, '{}'::uuid[])) wanted(id)
    LEFT JOIN public.profiles p ON p.id = wanted.id
    WHERE p.id IS NULL OR p.station_id IS DISTINCT FROM p_station_id OR p.agency_id IS DISTINCT FROM v_station_agency_id
      OR p.status IS NULL OR p.status NOT IN ('available', 'on_duty')
  ) THEN RAISE EXCEPTION 'officer_unavailable: Select available responders at the receiving station'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_resource_ids, '{}'::integer[])) wanted(id)
    LEFT JOIN public.agency_resources r ON r.id = wanted.id
    LEFT JOIN public.agency_stations s ON s.id = r.station_id
    WHERE r.id IS NULL OR r.station_id IS DISTINCT FROM p_station_id OR s.agency_id IS DISTINCT FROM v_station_agency_id
      OR r.status IS DISTINCT FROM 'available'
  ) THEN RAISE EXCEPTION 'resource_unavailable: Select available resources at the receiving station'; END IF;
  IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
    WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND
      (EXISTS (SELECT 1 FROM unnest(a.assigned_officer_ids) officer_id WHERE officer_id = ANY(COALESCE(p_officer_ids, '{}'::uuid[])) AND NOT (officer_id = ANY(a.completed_officer_ids))) OR a.assigned_resource_ids && COALESCE(p_resource_ids, '{}'::integer[])))
    THEN RAISE EXCEPTION 'assignment_conflict: A selected responder or resource is already assigned'; END IF;

  -- Blocker 1: Verify whether this station already has an assignment for this incident.
  -- Only reuse a RELEASED supporting team. Never overwrite primary or active teams!
  SELECT * INTO v_existing FROM public.incident_station_assignments
    WHERE incident_id = v_request.incident_id AND station_id = p_station_id FOR UPDATE;

  IF v_existing.id IS NOT NULL THEN
    IF v_existing.role <> 'supporting' THEN
      RAISE EXCEPTION 'cannot_overwrite_primary_team: Station is already assigned as the primary team for this incident';
    END IF;
    IF v_existing.status <> 'released' THEN
      RAISE EXCEPTION 'cannot_overwrite_active_team: Station already has an active team for this incident (status: %)', v_existing.status;
    END IF;

    -- Safely reuse the released supporting assignment
    UPDATE public.incident_station_assignments SET
      backup_request_id = p_request_id,
      agency_id = v_station_agency_id,
      role = 'supporting',
      status = 'assigned',
      assigned_officer_ids = COALESCE(p_officer_ids, '{}'::uuid[]),
      completed_officer_ids = '{}'::uuid[],
      assigned_resource_ids = COALESCE(p_resource_ids, '{}'::integer[]),
      dispatched_at = v_now,
      completed_at = NULL,
      revision = revision + 1,
      updated_by = p_actor_id,
      updated_at = v_now
    WHERE id = v_existing.id
    RETURNING * INTO v_assignment;
  ELSE
    INSERT INTO public.incident_station_assignments (
      incident_id, station_id, agency_id, role, status, assigned_officer_ids,
      assigned_resource_ids, backup_request_id, requested_at, accepted_at,
      dispatched_at, created_by, updated_by
    ) VALUES (
      v_request.incident_id, p_station_id, v_station_agency_id, 'supporting', 'assigned',
      COALESCE(p_officer_ids, '{}'::uuid[]), COALESCE(p_resource_ids, '{}'::integer[]), p_request_id,
      v_request.created_at, v_request.acknowledged_at, v_now, p_actor_id, p_actor_id
    ) RETURNING * INTO v_assignment;
  END IF;

  UPDATE public.backup_requests SET status = 'assigned', assigned_at = v_now,
    assigned_by = p_actor_id, routing_state = 'dispatched', dispatch_assignment_id = v_assignment.id
    WHERE id = p_request_id RETURNING * INTO v_request;
  UPDATE public.profiles SET status = 'busy' WHERE id = ANY(v_assignment.assigned_officer_ids);
  UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now WHERE id = ANY(v_assignment.assigned_resource_ids);
  INSERT INTO public.incident_assignment_history(incident_id, station_assignment_id, action, after_state, actor_id)
    VALUES (v_request.incident_id, v_assignment.id, 'support_team_dispatched', to_jsonb(v_assignment), p_actor_id);
  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  SELECT assigned.responder_id, v_request.incident_id,
    'Supporting assignment dispatched', 'You have been assigned to a supporting team for incident ' || left(v_request.incident_id::text, 8) || '.',
    'supporting_dispatch:' || v_assignment.id::text || ':' || assigned.responder_id::text,
    false, v_now
  FROM unnest(v_assignment.assigned_officer_ids) assigned(responder_id)
  ON CONFLICT (recipient_id, event_key) WHERE event_key IS NOT NULL DO NOTHING;

  RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
END;
$$;

-- 3. Responder submission with completion restoration (Blocker 4 fix)
CREATE OR REPLACE FUNCTION public.submit_responder_contribution(
  p_incident_id uuid,
  p_agency text,
  p_title text,
  p_details jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_incident_status text;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_report public.unit_reports%ROWTYPE;
  v_key text;
  v_now timestamptz := now();
  v_completed uuid[];
  v_done boolean;
  v_unfinished integer;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF jsonb_typeof(p_details) IS DISTINCT FROM 'object' OR p_details = '{}'::jsonb THEN
    RAISE EXCEPTION 'Report documentation cannot be empty';
  END IF;

  SELECT status INTO v_incident_status FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;

  v_key := p_incident_id::text || ':' || v_user_id::text || ':' || lower(p_agency);

  -- 1. Check for an existing saved report with this submission key (Lost-response / retry path)
  SELECT * INTO v_report FROM public.unit_reports WHERE submission_key = v_key;
  IF FOUND THEN
    -- Issue 1 Fix: Retries return the saved report UNCHANGED. Never overwrite with retry payloads or regenerated timestamps!
    -- Issue 2 Fix: If the incident is already closed, safely return the existing report without error or mutation.
    IF v_incident_status = 'closed' THEN
      RETURN jsonb_build_object('report', to_jsonb(v_report), 'team_completed', true);
    END IF;

    -- Incident is still open. Find the active or relevant assignment to verify completion.
    SELECT * INTO v_assignment FROM public.incident_station_assignments a
      WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
        AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
      ORDER BY CASE WHEN a.status IN ('accepted', 'assigned', 'in_progress') THEN 0 ELSE 1 END,
               CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END
      LIMIT 1 FOR UPDATE;

    IF v_assignment.id IS NOT NULL AND NOT (v_user_id = ANY(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[]))) THEN
      v_completed := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[]) || v_user_id) x);
      v_done := COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[]) <@ v_completed;
      UPDATE public.incident_station_assignments SET
        completed_officer_ids = v_completed,
        status = CASE WHEN v_done THEN 'completed' ELSE 'in_progress' END,
        completed_at = CASE WHEN v_done THEN COALESCE(completed_at, v_now) ELSE completed_at END,
        revision = revision + 1, updated_by = v_user_id, updated_at = v_now
        WHERE id = v_assignment.id RETURNING * INTO v_assignment;
      UPDATE public.profiles p SET status = 'available'
        WHERE p.id = v_user_id AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted','assigned','in_progress')
            AND p.id = ANY(a.assigned_officer_ids) AND NOT (p.id = ANY(a.completed_officer_ids))
        );
      IF v_done THEN
        UPDATE public.profiles p SET status = 'available'
          WHERE p.id = ANY(v_assignment.assigned_officer_ids)
            AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
              WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
                AND p.id = ANY(a.assigned_officer_ids));
        UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
          WHERE r.id = ANY(v_assignment.assigned_resource_ids)
            AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
              WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
                AND r.id = ANY(a.assigned_resource_ids));
        IF v_assignment.backup_request_id IS NOT NULL THEN
          UPDATE public.backup_requests SET status = 'resolved', resolved_at = v_now,
            resolved_by = v_user_id, routing_state = 'dispatched'
            WHERE id = v_assignment.backup_request_id AND status = 'assigned';
        END IF;
        SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments a
          WHERE a.incident_id = p_incident_id AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress');
        v_unfinished := v_unfinished + (
          SELECT count(*) FROM public.backup_requests b
          WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
        );
        IF v_unfinished = 0 THEN
          UPDATE public.incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, v_now),
            updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id AND status <> 'resolved';
          IF FOUND THEN
            PERFORM public.workflow_record_status_history(p_incident_id, 'resolved', 'All participating station assignments completed', v_user_id, v_now);
          END IF;
        END IF;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'report', to_jsonb(v_report),
      'team_completed', COALESCE(v_assignment.status = 'completed', true)
    );
  END IF;

  -- 2. New submission path: Reject any new writes if the incident is closed!
  IF v_incident_status = 'closed' THEN
    RAISE EXCEPTION 'incident_is_locked: Closed incidents cannot accept documentation';
  END IF;

  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
    ORDER BY CASE WHEN a.status IN ('accepted', 'assigned', 'in_progress') THEN 0 ELSE 1 END,
             CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END
    LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.agencies g WHERE g.id = v_assignment.agency_id
    AND CASE lower(g.short_name) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(g.short_name) END =
        CASE lower(p_agency) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency) END) THEN
    RAISE EXCEPTION 'report_agency_mismatch: Use your participating team agency' USING ERRCODE = '42501';
  END IF;

  IF v_user_id = ANY(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[])) THEN
    RAISE EXCEPTION 'report_already_submitted: This responder has already completed their contribution';
  END IF;

  INSERT INTO public.unit_reports
    (incident_id, responder_id, agency, title, details, submission_key, station_assignment_id, submitted_at, created_at, updated_at)
  VALUES
    (p_incident_id, v_user_id, p_agency, p_title, p_details, v_key, v_assignment.id, v_now, v_now, v_now)
  RETURNING * INTO v_report;

  DELETE FROM public.responder_report_drafts WHERE incident_id = p_incident_id AND author_id = v_user_id;

  v_completed := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[]) || v_user_id) x);
  v_done := COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[]) <@ v_completed;
  UPDATE public.incident_station_assignments SET
    completed_officer_ids = v_completed,
    status = CASE WHEN v_done THEN 'completed' ELSE 'in_progress' END,
    completed_at = CASE WHEN v_done THEN COALESCE(completed_at, v_now) ELSE completed_at END,
    revision = revision + 1, updated_by = v_user_id, updated_at = v_now
    WHERE id = v_assignment.id RETURNING * INTO v_assignment;

  INSERT INTO public.incident_assignment_history
    (incident_id, station_assignment_id, action, after_state, actor_id)
  VALUES (p_incident_id, v_assignment.id, 'responder_contribution_submitted', to_jsonb(v_report), v_user_id);

  UPDATE public.profiles p SET status = 'available'
    WHERE p.id = v_user_id AND NOT EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      WHERE a.id <> v_assignment.id AND a.status IN ('accepted','assigned','in_progress')
        AND p.id = ANY(a.assigned_officer_ids) AND NOT (p.id = ANY(a.completed_officer_ids))
    );
  IF v_done THEN
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = ANY(v_assignment.assigned_officer_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
      WHERE r.id = ANY(v_assignment.assigned_resource_ids)
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND r.id = ANY(a.assigned_resource_ids));
    IF v_assignment.backup_request_id IS NOT NULL THEN
      UPDATE public.backup_requests SET status = 'resolved', resolved_at = v_now,
        resolved_by = v_user_id, routing_state = 'dispatched'
        WHERE id = v_assignment.backup_request_id AND status = 'assigned';
    END IF;
    SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments a
      WHERE a.incident_id = p_incident_id AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress');
    v_unfinished := v_unfinished + (
      SELECT count(*) FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
    );
    IF v_unfinished = 0 THEN
      UPDATE public.incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, v_now),
        updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id AND status <> 'resolved';
      IF FOUND THEN
        PERFORM public.workflow_record_status_history(p_incident_id, 'resolved', 'All participating station assignments completed', v_user_id, v_now);
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('report', to_jsonb(v_report), 'team_completed', v_done);
END;
$$;

-- 4. Atomic incident reopen function (Blocker 3 fix)
CREATE OR REPLACE FUNCTION public.reopen_incident(
  p_incident_id uuid,
  p_actor_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_last_history public.incident_assignment_history%ROWTYPE;
  v_lead_assignment public.incident_station_assignments%ROWTYPE;
  v_prior_officer_ids uuid[];
  v_prior_resource_ids integer[];
  v_restored_officer_ids uuid[] := '{}';
  v_restored_resource_ids integer[] := '{}';
  v_unavailable_officer_ids uuid[] := '{}';
  v_unavailable_resource_ids integer[] := '{}';
  v_existing_report_officers uuid[] := '{}';
  v_pending_officer_ids uuid[] := '{}';
  v_team_is_done boolean := false;
  v_now timestamptz := now();
  v_station_agency_id integer;
  v_reason text;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_actor_id AND (p.role = 'Admin' OR p.email = 'pin-admin@system.ireport.local')
  ) THEN
    RAISE EXCEPTION 'Permission denied: Only administrators can re-open incidents.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Incident not found';
  END IF;
  IF v_incident.status NOT IN ('closed', 'resolved') THEN
    RAISE EXCEPTION 'Only closed or resolved incidents can be re-opened. Current status: %', v_incident.status;
  END IF;

  -- 1. Fetch the most recent assignment history transition into resolved or closed
  SELECT * INTO v_last_history
    FROM public.incident_assignment_history
    WHERE incident_id = p_incident_id
      AND to_status IN ('resolved', 'closed')
    ORDER BY created_at DESC
    LIMIT 1;

  v_prior_officer_ids := COALESCE(v_last_history.previous_officer_ids, '{}'::uuid[]);
  v_prior_resource_ids := COALESCE(v_last_history.previous_resource_ids, '{}'::integer[]);

  -- Historical final publication may not have a legacy terminal assignment snapshot.
  IF v_last_history.id IS NULL THEN
    SELECT * INTO v_lead_assignment FROM public.incident_station_assignments
      WHERE incident_id = p_incident_id AND role = 'lead' FOR UPDATE;
    v_prior_officer_ids := COALESCE(v_lead_assignment.assigned_officer_ids, v_incident.assigned_officer_ids, '{}'::uuid[]);
    v_prior_resource_ids := COALESCE(v_lead_assignment.assigned_resource_ids, v_incident.assigned_resource_ids, '{}'::integer[]);
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = ANY(v_prior_officer_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = ANY(v_prior_resource_ids) ORDER BY id FOR UPDATE;

  -- 2. Determine which prior officers and resources are currently available
  IF cardinality(v_prior_officer_ids) > 0 THEN
    SELECT COALESCE(array_agg(p.id), '{}'::uuid[]) INTO v_restored_officer_ids
      FROM unnest(v_prior_officer_ids) oid
      JOIN public.profiles p ON p.id = oid
      WHERE p.status IN ('available', 'on_duty') AND p.station_id = v_incident.assigned_station_id
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id <> p_incident_id
            AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND p.id = ANY(a.assigned_officer_ids)
        );

    SELECT COALESCE(array_agg(oid), '{}'::uuid[]) INTO v_unavailable_officer_ids
      FROM unnest(v_prior_officer_ids) oid
      WHERE NOT (oid = ANY(v_restored_officer_ids));
  END IF;

  IF cardinality(v_prior_resource_ids) > 0 THEN
    SELECT COALESCE(array_agg(r.id), '{}'::integer[]) INTO v_restored_resource_ids
      FROM unnest(v_prior_resource_ids) rid
      JOIN public.agency_resources r ON r.id = rid
      WHERE r.status = 'available' AND r.station_id = v_incident.assigned_station_id
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id <> p_incident_id
            AND a.status IN ('accepted', 'assigned', 'in_progress')
            AND r.id = ANY(a.assigned_resource_ids)
        );

    SELECT COALESCE(array_agg(rid), '{}'::integer[]) INTO v_unavailable_resource_ids
      FROM unnest(v_prior_resource_ids) rid
      WHERE NOT (rid = ANY(v_restored_resource_ids));
  END IF;

  -- 3. Check which restored officers already have submitted reports for this incident
  IF cardinality(v_restored_officer_ids) > 0 THEN
    SELECT COALESCE(array_agg(DISTINCT u.responder_id), '{}'::uuid[]) INTO v_existing_report_officers
      FROM public.unit_reports u
      WHERE u.incident_id = p_incident_id
        AND u.responder_id = ANY(v_restored_officer_ids);

    SELECT COALESCE(array_agg(oid), '{}'::uuid[]) INTO v_pending_officer_ids
      FROM unnest(v_restored_officer_ids) oid
      WHERE NOT (oid = ANY(v_existing_report_officers));

    -- Blocker 4 fix: Check if all restored officers on this team have already completed reports
    v_team_is_done := (v_restored_officer_ids <@ v_existing_report_officers);
  END IF;

  -- 4. ATOMICALLY update incidents
  UPDATE public.incidents SET
    status = 'in_progress',
    resolved_at = NULL,
    assigned_officer_id = CASE WHEN v_incident.assigned_officer_id = ANY(v_restored_officer_ids) THEN v_incident.assigned_officer_id WHEN cardinality(v_restored_officer_ids) > 0 THEN v_restored_officer_ids[1] ELSE NULL END,
    assigned_officer_ids = v_restored_officer_ids,
    assigned_resource_ids = v_restored_resource_ids,
    updated_at = v_now,
    updated_by = p_actor_id::text
  WHERE id = p_incident_id
  RETURNING * INTO v_incident;

  -- 5. ATOMICALLY synchronize lead incident_station_assignments
  SELECT * INTO v_lead_assignment
    FROM public.incident_station_assignments
    WHERE incident_id = p_incident_id AND role = 'lead'
    FOR UPDATE;

  IF v_lead_assignment.id IS NOT NULL THEN
    UPDATE public.incident_station_assignments SET
      status = CASE WHEN v_team_is_done THEN 'completed' ELSE 'in_progress' END,
      assigned_officer_ids = v_restored_officer_ids,
      completed_officer_ids = v_existing_report_officers,
      assigned_resource_ids = v_restored_resource_ids,
      completed_at = CASE WHEN v_team_is_done THEN COALESCE(v_lead_assignment.completed_at, v_now) ELSE NULL END,
      revision = revision + 1,
      updated_at = v_now,
      updated_by = p_actor_id
    WHERE id = v_lead_assignment.id
    RETURNING * INTO v_lead_assignment;
  ELSIF v_incident.assigned_station_id IS NOT NULL THEN
    SELECT agency_id INTO v_station_agency_id
      FROM public.agency_stations WHERE id = v_incident.assigned_station_id;

    IF v_station_agency_id IS NOT NULL THEN
      INSERT INTO public.incident_station_assignments (
        incident_id, station_id, agency_id, role, status,
        assigned_officer_ids, completed_officer_ids, assigned_resource_ids,
        dispatched_at, completed_at, created_at, updated_at, created_by, updated_by
      ) VALUES (
        p_incident_id, v_incident.assigned_station_id, v_station_agency_id, 'lead',
        CASE WHEN v_team_is_done THEN 'completed' ELSE 'in_progress' END,
        v_restored_officer_ids, v_existing_report_officers, v_restored_resource_ids,
        v_now, CASE WHEN v_team_is_done THEN v_now ELSE NULL END, v_now, v_now, p_actor_id, p_actor_id
      ) RETURNING * INTO v_lead_assignment;
    END IF;
  END IF;

  -- 6. Lock and update profile statuses to busy ONLY for officers who still have pending reports
  -- Responders who already submitted reports remain available.
  IF cardinality(v_pending_officer_ids) > 0 THEN
    UPDATE public.profiles SET status = 'busy'
      WHERE id = ANY(v_pending_officer_ids);
  END IF;

  -- 7. Lock and update resource statuses to deployed ONLY if the team is still in progress
  IF NOT v_team_is_done AND cardinality(v_restored_resource_ids) > 0 THEN
    UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now
      WHERE id = ANY(v_restored_resource_ids);
  END IF;

  -- 8. Record status history
  PERFORM public.workflow_record_status_history(
    p_incident_id, 'in_progress',
    COALESCE(p_notes, 'Incident explicitly re-opened by administrator.'),
    p_actor_id, v_now
  );

  -- 9. Record assignment history
  v_reason := CASE
    WHEN cardinality(v_unavailable_officer_ids) > 0 OR cardinality(v_unavailable_resource_ids) > 0 THEN 'reopened_partial_restore'
    WHEN cardinality(v_restored_officer_ids) > 0 OR cardinality(v_restored_resource_ids) > 0 THEN 'reopened_restored'
    ELSE 'reopened'
  END;

  INSERT INTO public.incident_assignment_history (
    incident_id, action, from_status, to_status,
    previous_officer_ids, new_officer_ids,
    previous_resource_ids, new_resource_ids,
    reason, actor_id, notes, created_at
  ) VALUES (
    p_incident_id, 'incident_reopened', v_last_history.to_status, 'in_progress',
    '{}'::uuid[], v_restored_officer_ids,
    '{}'::integer[], v_restored_resource_ids,
    v_reason, p_actor_id,
    COALESCE(p_notes, 'Incident explicitly re-opened by administrator.'),
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'incident', to_jsonb(v_incident),
    'lead_assignment', to_jsonb(v_lead_assignment),
    'restored_officer_ids', to_jsonb(v_restored_officer_ids),
    'restored_resource_ids', to_jsonb(v_restored_resource_ids),
    'unavailable_officer_ids', to_jsonb(v_unavailable_officer_ids),
    'unavailable_resource_ids', to_jsonb(v_unavailable_resource_ids)
  );
END;
$$;

-- 5. Publish final report with resource release on override (Blocker 5 fix)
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

  -- The selected primary lead's submitted report is the publication requirement.
  IF v_incident.assigned_officer_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    JOIN public.unit_reports u ON u.incident_id = a.incident_id
      AND u.responder_id = v_incident.assigned_officer_id
    JOIN public.agencies g ON g.id = a.agency_id
    WHERE a.incident_id = p_incident_id AND a.role = 'lead'
      AND a.status <> 'released'
      AND v_incident.assigned_officer_id = ANY(a.assigned_officer_ids)
      AND CASE lower(u.agency) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(u.agency) END =
          CASE lower(g.short_name) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(g.short_name) END
  ) THEN
    RAISE EXCEPTION 'lead_report_required: The selected lead officer must submit their report before publication';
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
  UPDATE public.backup_requests
    SET status = 'resolved', resolved_at = now(), resolved_by = p_publisher_id
    WHERE incident_id = p_incident_id AND status IN ('pending', 'acknowledged', 'assigned');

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
$$;

-- 6. Reconcile live data inconsistencies

-- 6a. Reconcile resource deployed status with active station assignments (Finding 4)
UPDATE public.agency_resources r
SET status = 'deployed', updated_at = now()
WHERE r.status = 'available'
  AND (
    EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      JOIN public.incidents i ON i.id = a.incident_id
      WHERE a.status IN ('accepted', 'assigned', 'in_progress')
        AND i.status NOT IN ('resolved', 'closed')
        AND r.id = ANY(a.assigned_resource_ids)
    )
    OR EXISTS (
      SELECT 1 FROM public.incidents i
      WHERE i.status IN ('received', 'assigned', 'in_progress', 'responding')
        AND r.id = ANY(COALESCE(i.assigned_resource_ids, '{}'::integer[]))
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id = i.id
        )
    )
  );

UPDATE public.agency_resources r
SET status = 'available', updated_at = now()
WHERE r.status = 'deployed'
  AND NOT (
    EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      JOIN public.incidents i ON i.id = a.incident_id
      WHERE a.status IN ('accepted', 'assigned', 'in_progress')
        AND i.status NOT IN ('resolved', 'closed')
        AND r.id = ANY(a.assigned_resource_ids)
    )
    OR EXISTS (
      SELECT 1 FROM public.incidents i
      WHERE i.status IN ('received', 'assigned', 'in_progress', 'responding')
        AND r.id = ANY(COALESCE(i.assigned_resource_ids, '{}'::integer[]))
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id = i.id
        )
    )
  );

-- 6b. Reconcile historical completed station teams ONLY for officers with actual reports (Blocker 2 fix)
-- Do NOT assume completion for officers without matching unit reports.
WITH matched_completions AS (
  SELECT
    a.id AS assignment_id,
    COALESCE(
      array_agg(DISTINCT u.responder_id) FILTER (WHERE u.responder_id IS NOT NULL),
      '{}'::uuid[]
    ) AS completed_ids
  FROM public.incident_station_assignments a
  CROSS JOIN LATERAL unnest(a.assigned_officer_ids) AS assigned_officer(id)
  JOIN public.unit_reports u
    ON u.incident_id = a.incident_id
    AND u.responder_id = assigned_officer.id
  WHERE a.status = 'completed'
    AND (a.completed_officer_ids IS NULL OR a.completed_officer_ids = '{}'::uuid[])
    AND cardinality(a.assigned_officer_ids) > 0
  GROUP BY a.id
)
UPDATE public.incident_station_assignments a
SET completed_officer_ids = m.completed_ids,
    revision = a.revision + 1,
    updated_at = now()
FROM matched_completions m
WHERE a.id = m.assignment_id;

-- 6c. Reconcile historical unstaffed teams on resolved and closed incidents (Finding 5)
UPDATE public.incident_station_assignments a
SET status = 'completed', completed_at = COALESCE(i.resolved_at, a.updated_at, now()), revision = a.revision + 1, updated_at = now()
FROM public.incidents i
WHERE a.incident_id = i.id
  AND i.status IN ('resolved', 'closed')
  AND a.status IN ('pending', 'accepted', 'assigned', 'in_progress')
  AND cardinality(COALESCE(a.assigned_officer_ids, '{}'::uuid[])) = 0
  AND cardinality(COALESCE(a.assigned_resource_ids, '{}'::integer[])) = 0;

-- 6d. Reconcile profile busy status with active uncompleted station assignments (Issue 3 fix)
-- Only mark an officer Busy if they have an active assignment on an open incident where their
-- report has NOT yet been completed. If their team completed, or they completed their report,
-- they must remain Available even if other teams or the incident remain In Progress.
UPDATE public.profiles p
SET status = 'busy'
WHERE p.status = 'available'
  AND (
    -- Active station assignment where this officer has NOT completed their report
    EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      JOIN public.incidents i ON i.id = a.incident_id
      WHERE a.status IN ('accepted', 'assigned', 'in_progress')
        AND i.status NOT IN ('resolved', 'closed')
        AND p.id = ANY(a.assigned_officer_ids)
        AND NOT (p.id = ANY(COALESCE(a.completed_officer_ids, '{}'::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM public.unit_reports u
          WHERE u.incident_id = a.incident_id AND u.responder_id = p.id
        )
    )
    OR
    -- Pure legacy incidents with NO station assignments where officer has no submitted report
    EXISTS (
      SELECT 1 FROM public.incidents i
      WHERE i.status IN ('received', 'assigned', 'in_progress', 'responding')
        AND (p.id = i.assigned_officer_id OR p.id = ANY(COALESCE(i.assigned_officer_ids, '{}'::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id = i.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.unit_reports u
          WHERE u.incident_id = i.id AND u.responder_id = p.id
        )
    )
  );

UPDATE public.profiles p
SET status = 'available'
WHERE p.status = 'busy'
  AND NOT (
    EXISTS (
      SELECT 1 FROM public.incident_station_assignments a
      JOIN public.incidents i ON i.id = a.incident_id
      WHERE a.status IN ('accepted', 'assigned', 'in_progress')
        AND i.status NOT IN ('resolved', 'closed')
        AND p.id = ANY(a.assigned_officer_ids)
        AND NOT (p.id = ANY(COALESCE(a.completed_officer_ids, '{}'::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM public.unit_reports u
          WHERE u.incident_id = a.incident_id AND u.responder_id = p.id
        )
    )
    OR
    EXISTS (
      SELECT 1 FROM public.incidents i
      WHERE i.status IN ('received', 'assigned', 'in_progress', 'responding')
        AND (p.id = i.assigned_officer_id OR p.id = ANY(COALESCE(i.assigned_officer_ids, '{}'::uuid[])))
        AND NOT EXISTS (
          SELECT 1 FROM public.incident_station_assignments a
          WHERE a.incident_id = i.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.unit_reports u
          WHERE u.incident_id = i.id AND u.responder_id = p.id
        )
    )
  );

REVOKE ALL ON FUNCTION public.dispatch_joined_agency_team(uuid, integer, uuid[], integer[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_joined_agency_team(uuid, integer, uuid[], integer[], uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.dispatch_backup_request(bigint, integer, uuid[], integer[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_backup_request(bigint, integer, uuid[], integer[], uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_responder_contribution(uuid, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_responder_contribution(uuid, text, text, jsonb) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reopen_incident(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_incident(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.publish_final_report(uuid, integer, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_final_report(uuid, integer, uuid, uuid, text) TO authenticated, service_role;

-- Keep primary dispatch consistent with individual completion.
CREATE OR REPLACE FUNCTION public.dispatch_incident_assignment(
  p_incident_id uuid,
  p_status text,
  p_expected_updated_at timestamptz,
  p_actor_id uuid,
  p_station_id integer DEFAULT NULL,
  p_officer_ids uuid[] DEFAULT NULL,
  p_primary_officer_id uuid DEFAULT NULL,
  p_resource_ids integer[] DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_casualties_category text DEFAULT NULL,
  p_casualties_count integer DEFAULT NULL,
  p_release_assignments boolean DEFAULT false,
  p_transfer_lead boolean DEFAULT false,
  p_agency_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_agency_type text;
  v_station_agency_id integer;
  v_old_station integer;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_officers uuid[];
  v_resources integer[];
  v_lead_officer uuid;
  v_now timestamptz := now();
  v_unfinished integer;
  v_before jsonb;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  IF NOT public.workflow_actor_is_dispatcher(p_incident_id, p_actor_id)
     AND NOT (COALESCE(v_incident.agency_type, 'unknown') = 'unknown'
       AND public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id)) THEN
    RAISE EXCEPTION 'A verified dispatcher is required' USING ERRCODE = '42501';
  END IF;
  IF p_expected_updated_at IS NULL OR v_incident.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'incident_revision_conflict: Refresh this incident before dispatching' USING ERRCODE = '40001';
  END IF;
  IF v_incident.status = 'closed' THEN RAISE EXCEPTION 'incident_is_locked: Incident is closed'; END IF;
  IF p_status = 'closed' THEN
    RAISE EXCEPTION 'final_report_required: Publish the reviewed final report to close this incident';
  END IF;
  IF p_status NOT IN ('pending', 'assigned', 'in_progress', 'responding', 'resolved') THEN
    RAISE EXCEPTION 'Unsupported incident status';
  END IF;
  v_agency_type := lower(COALESCE(NULLIF(btrim(p_agency_type), ''), v_incident.agency_type, 'unknown'));
  IF v_agency_type = 'pdrrmo' THEN v_agency_type := 'mdrrmo'; END IF;
  SELECT id INTO v_agency_id FROM public.agencies WHERE lower(short_name) = v_agency_type LIMIT 1;
  IF v_agency_id IS NULL AND NOT (p_status = 'pending' AND v_agency_type = 'unknown') THEN
    RAISE EXCEPTION 'dispatch_agency_required: Select a configured response agency';
  END IF;

  v_old_station := v_incident.assigned_station_id;
  IF p_station_id IS NOT NULL THEN
    SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_station_id FOR UPDATE;
    IF NOT FOUND OR v_station_agency_id IS DISTINCT FROM v_agency_id THEN
      RAISE EXCEPTION 'station_agency_mismatch: Station does not belong to the incident agency';
    END IF;
    IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A dispatcher for the selected station is required' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_old_station IS NOT NULL AND p_station_id IS NOT NULL AND p_station_id <> v_old_station AND NOT p_transfer_lead THEN
    RAISE EXCEPTION 'transfer_confirmation_required: Changing the lead station requires an explicit transfer';
  END IF;
  IF p_station_id IS NULL AND p_status IN ('assigned', 'in_progress', 'responding') AND v_old_station IS NULL THEN
    RAISE EXCEPTION 'dispatch_plan_required: Select a station before dispatch';
  END IF;

  v_officers := COALESCE(p_officer_ids,
    CASE WHEN cardinality(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[])) > 0
      THEN v_incident.assigned_officer_ids
      WHEN v_incident.assigned_officer_id IS NULL THEN '{}'::uuid[]
      ELSE ARRAY[v_incident.assigned_officer_id] END);
  v_resources := COALESCE(p_resource_ids, v_incident.assigned_resource_ids, '{}'::integer[]);
  IF p_status = 'pending' THEN
    IF cardinality(v_officers) > 0 OR cardinality(v_resources) > 0 THEN
      RAISE EXCEPTION 'status_assignment_conflict: Clear responders and resources before returning to pending';
    END IF;
    IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.incident_id = p_incident_id AND a.role = 'supporting'
        AND a.status IN ('accepted', 'assigned', 'in_progress')) THEN
      RAISE EXCEPTION 'unfinished_assignments: Supporting teams must complete before the incident returns to pending';
    END IF;
    IF EXISTS (SELECT 1 FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')) THEN
      RAISE EXCEPTION 'unfinished_assignments: Route or reject open assistance requests before returning to pending';
    END IF;
    IF v_old_station IS NOT NULL THEN
      UPDATE public.incident_station_assignments SET role = 'supporting', status = 'released',
        completed_at = v_now, revision = revision + 1, updated_by = p_actor_id, updated_at = v_now
        WHERE incident_id = p_incident_id AND station_id = v_old_station AND role = 'lead';
    END IF;
    UPDATE public.profiles p SET status = 'available'
      WHERE p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND p.id = ANY(a.assigned_officer_ids));
    UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
      WHERE r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[]))
        AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
          WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND r.id = ANY(a.assigned_resource_ids));
    UPDATE public.incidents SET status = 'pending', agency_type = v_agency_type, assigned_station_id = NULL,
      assigned_officer_id = NULL, assigned_officer_ids = '{}'::uuid[], assigned_resource_ids = '{}'::integer[],
      casualties_category = COALESCE(p_casualties_category, casualties_category),
      casualties_count = COALESCE(p_casualties_count, casualties_count),
      updated_at = v_now, updated_by = p_actor_id::text WHERE id = p_incident_id;
    IF v_incident.status <> 'pending' THEN
      PERFORM public.workflow_record_status_history(p_incident_id, 'pending', p_notes, p_actor_id, v_now);
    END IF;
    INSERT INTO public.incident_assignment_history
      (incident_id, action, before_state, after_state, actor_id, notes)
    VALUES (p_incident_id, 'lead_assignment_released', to_jsonb(v_incident),
      jsonb_build_object('status', 'pending', 'assigned_station_id', NULL), p_actor_id, p_notes);
    RETURN jsonb_build_object('success', true, 'status', 'pending', 'updated_at', v_now);
  ELSIF p_station_id IS NULL THEN
    p_station_id := v_old_station;
  END IF;
  IF p_station_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM unnest(v_officers) wanted(id)
      LEFT JOIN public.profiles p ON p.id = wanted.id
      WHERE p.id IS NULL OR p.agency_id IS DISTINCT FROM v_agency_id OR p.station_id IS DISTINCT FROM p_station_id
         OR p.role NOT IN ('Field Officer', 'Chief', 'Desk Officer')
    ) THEN RAISE EXCEPTION 'officer_ownership_mismatch: Every responder must belong to the selected station'; END IF;
  IF EXISTS (
      SELECT 1 FROM unnest(v_resources) wanted(id)
      LEFT JOIN public.agency_resources r ON r.id = wanted.id
      LEFT JOIN public.agency_stations s ON s.id = r.station_id
      WHERE r.id IS NULL OR s.agency_id IS DISTINCT FROM v_agency_id OR r.station_id IS DISTINCT FROM p_station_id
    ) THEN RAISE EXCEPTION 'resource_ownership_mismatch: Every resource must belong to the selected station'; END IF;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = ANY(v_officers) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = ANY(v_resources) ORDER BY id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = ANY(v_officers) AND (p.status IS NULL OR p.status NOT IN ('available', 'on_duty'))
      AND NOT (p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
        OR p.id IS NOT DISTINCT FROM v_incident.assigned_officer_id)
  ) THEN RAISE EXCEPTION 'officer_unavailable: A selected responder is already assigned'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.agency_resources r
    WHERE r.id = ANY(v_resources) AND r.status IS DISTINCT FROM 'available'
      AND NOT (r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[])))
  ) THEN RAISE EXCEPTION 'resource_unavailable: A selected resource is already deployed'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id <> p_incident_id AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND (EXISTS (SELECT 1 FROM unnest(a.assigned_officer_ids) officer_id WHERE officer_id = ANY(v_officers) AND NOT (officer_id = ANY(a.completed_officer_ids))) OR a.assigned_resource_ids && v_resources)
  ) THEN RAISE EXCEPTION 'assignment_conflict: A responder or resource is on another active team'; END IF;

  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p_station_id FOR UPDATE;
  v_before := CASE WHEN FOUND THEN to_jsonb(v_assignment) ELSE NULL END;
  IF v_old_station IS NOT NULL AND v_old_station <> p_station_id THEN
    UPDATE public.incident_station_assignments SET role = 'supporting', revision = revision + 1,
      updated_by = p_actor_id, updated_at = v_now
      WHERE incident_id = p_incident_id AND station_id = v_old_station AND role = 'lead';
  END IF;
  INSERT INTO public.incident_station_assignments (
    incident_id, station_id, agency_id, role, status,
    assigned_officer_ids, completed_officer_ids, assigned_resource_ids,
    dispatched_at, created_by, updated_by, created_at, updated_at
  ) VALUES (
    p_incident_id, p_station_id, v_agency_id, 'lead',
    CASE WHEN p_status IN ('in_progress', 'responding') THEN 'in_progress' ELSE 'assigned' END,
    v_officers, COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[]), v_resources,
    v_now, p_actor_id, p_actor_id, v_now, v_now
  ) ON CONFLICT (incident_id, station_id) DO UPDATE SET
    role = 'lead', status = CASE
      WHEN cardinality(EXCLUDED.assigned_officer_ids) > 0
        AND EXCLUDED.assigned_officer_ids <@ incident_station_assignments.completed_officer_ids THEN 'completed'
      WHEN EXCLUDED.status = 'in_progress' THEN 'in_progress'
      WHEN incident_station_assignments.status = 'in_progress' THEN 'in_progress' ELSE 'assigned' END,
    completed_at = CASE WHEN cardinality(EXCLUDED.assigned_officer_ids) > 0
      AND EXCLUDED.assigned_officer_ids <@ incident_station_assignments.completed_officer_ids
      THEN COALESCE(incident_station_assignments.completed_at, v_now) ELSE NULL END,
    assigned_officer_ids = EXCLUDED.assigned_officer_ids,
    completed_officer_ids = ARRAY(
      SELECT x FROM unnest(incident_station_assignments.completed_officer_ids) x
      WHERE x = ANY(EXCLUDED.assigned_officer_ids)
    ),
    assigned_resource_ids = EXCLUDED.assigned_resource_ids,
    revision = incident_station_assignments.revision + 1,
    updated_by = p_actor_id, updated_at = v_now
  RETURNING * INTO v_assignment;

  v_lead_officer := CASE WHEN p_primary_officer_id = ANY(v_officers) THEN p_primary_officer_id ELSE v_officers[1] END;
  UPDATE public.incidents SET
    status = CASE WHEN p_status = 'responding' THEN 'in_progress' ELSE p_status END,
    agency_type = v_agency_type,
    assigned_station_id = p_station_id,
    assigned_officer_id = v_lead_officer,
    assigned_officer_ids = v_officers,
    assigned_resource_ids = v_resources,
    casualties_category = COALESCE(p_casualties_category, casualties_category),
    casualties_count = COALESCE(p_casualties_count, casualties_count),
    resolved_at = CASE WHEN p_status = 'resolved' THEN v_now ELSE resolved_at END,
    first_response_at = CASE WHEN p_status IN ('in_progress', 'responding') THEN COALESCE(first_response_at, v_now) ELSE first_response_at END,
    updated_at = v_now, updated_by = p_actor_id::text
    WHERE id = p_incident_id;

  UPDATE public.profiles p SET status = 'available'
    WHERE p.id = ANY(COALESCE(v_incident.assigned_officer_ids, '{}'::uuid[]))
      AND NOT p.id = ANY(v_officers)
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
          AND p.id = ANY(a.assigned_officer_ids));
  UPDATE public.profiles SET status = 'busy' WHERE id = ANY(v_officers)
    AND v_assignment.status <> 'completed' AND NOT (id = ANY(v_assignment.completed_officer_ids));
  UPDATE public.agency_resources r SET status = 'available', updated_at = v_now
    WHERE r.id = ANY(COALESCE(v_incident.assigned_resource_ids, '{}'::integer[]))
      AND NOT r.id = ANY(v_resources)
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.id <> v_assignment.id AND a.status IN ('accepted', 'assigned', 'in_progress')
          AND r.id = ANY(a.assigned_resource_ids));
  UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now WHERE id = ANY(v_resources)
    AND v_assignment.status <> 'completed';

  IF p_status = 'resolved' THEN
    IF NOT (COALESCE(v_assignment.assigned_officer_ids, '{}'::uuid[])
      <@ COALESCE(v_assignment.completed_officer_ids, '{}'::uuid[])) THEN
      RAISE EXCEPTION 'unfinished_assignments: Lead responders have not all submitted documentation';
    END IF;
    UPDATE public.incident_station_assignments SET status = 'completed', completed_at = v_now,
      revision = revision + 1, updated_by = p_actor_id, updated_at = v_now
      WHERE id = v_assignment.id RETURNING * INTO v_assignment;
    SELECT count(*) INTO v_unfinished FROM public.incident_station_assignments
      WHERE incident_id = p_incident_id AND status IN ('pending', 'accepted', 'assigned', 'in_progress');
    v_unfinished := v_unfinished + (
      SELECT count(*) FROM public.backup_requests b
      WHERE b.incident_id = p_incident_id AND b.status IN ('pending', 'acknowledged')
    );
    IF v_unfinished > 0 THEN RAISE EXCEPTION 'unfinished_assignments: Complete all participating station assignments'; END IF;
  END IF;

  IF p_status IS DISTINCT FROM v_incident.status THEN
    PERFORM public.workflow_record_status_history(p_incident_id, p_status, p_notes, p_actor_id, v_now);
  END IF;
  INSERT INTO public.incident_assignment_history
    (incident_id, station_assignment_id, action, before_state, after_state, actor_id, notes)
  VALUES (p_incident_id, v_assignment.id, CASE WHEN v_old_station IS NOT NULL AND v_old_station <> p_station_id
      THEN 'lead_transferred' ELSE 'lead_assignment_updated' END,
    v_before, to_jsonb(v_assignment), p_actor_id, p_notes);
  RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment), 'updated_at', v_now);
END;
$$;
-- Receiving stations may accept assistance again after releasing their prior team.
CREATE OR REPLACE FUNCTION public.respond_to_backup_request(
  p_request_id bigint,
  p_decision text,
  p_target_station_id integer,
  p_actor_id uuid,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_station_agency_id integer;
  v_target_agency_id integer;
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident.status = 'closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
  IF p_decision = 'rejected' THEN
    IF NOT public.workflow_actor_is_dispatcher(v_request.incident_id, p_actor_id)
       AND NOT public.workflow_actor_is_station_dispatcher(v_request.target_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A lead or receiving station dispatcher is required to reject this request' USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'pending' THEN RAISE EXCEPTION 'Only a pending request can be rejected'; END IF;
    UPDATE public.backup_requests SET status = 'rejected', cancelled_at = now(), cancelled_by = p_actor_id,
      admin_notes = p_notes, routing_state = 'dispatcher_queue'
      WHERE id = p_request_id RETURNING * INTO v_request;
  ELSIF p_decision = 'accepted' THEN
    IF p_target_station_id IS NULL THEN RAISE EXCEPTION 'Select a receiving station before accepting'; END IF;
    IF v_request.target_station_id IS NOT NULL AND v_request.target_station_id <> p_target_station_id THEN
      RAISE EXCEPTION 'Accept for the routed station; the lead dispatcher must reroute it first';
    END IF;
    SELECT agency_id INTO v_station_agency_id FROM public.agency_stations WHERE id = p_target_station_id FOR UPDATE;
    IF NOT FOUND OR p_target_station_id = v_incident.assigned_station_id THEN
      RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
    END IF;
    IF NOT public.workflow_actor_is_station_dispatcher(p_target_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A dispatcher for the receiving station is required to accept' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.incident_id = v_request.incident_id AND a.station_id = p_target_station_id AND (a.status <> 'released' OR a.role <> 'supporting')) THEN
      RAISE EXCEPTION 'This station already has an assignment record for the incident';
    END IF;
    v_target_agency_id := v_station_agency_id;
    UPDATE public.backup_requests SET status = 'acknowledged', target_station_id = p_target_station_id,
      target_agency_id = v_target_agency_id, routing_state = 'accepted', acknowledged_at = now(),
      acknowledged_by = p_actor_id, admin_notes = p_notes
      WHERE id = p_request_id AND status IN ('pending', 'acknowledged') RETURNING * INTO v_request;
    IF NOT FOUND THEN RAISE EXCEPTION 'Backup request is no longer awaiting acceptance'; END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported backup request decision';
  END IF;
  RETURN to_jsonb(v_request);
END;
$$;
COMMIT;
