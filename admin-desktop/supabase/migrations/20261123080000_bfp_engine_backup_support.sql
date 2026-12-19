BEGIN;

ALTER TABLE public.incident_station_assignments
  DROP CONSTRAINT IF EXISTS incident_station_assignments_incident_id_station_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS incident_station_assignments_one_station_lead_uidx
  ON public.incident_station_assignments (incident_id, station_id)
  WHERE (role = 'lead');

CREATE UNIQUE INDEX IF NOT EXISTS incident_station_assignments_one_non_engine_support_uidx
  ON public.incident_station_assignments (incident_id, station_id)
  WHERE (role = 'supporting' AND bfp_engine_number IS NULL AND status <> 'released');

CREATE UNIQUE INDEX IF NOT EXISTS incident_station_assignments_active_bfp_engine_uidx
  ON public.incident_station_assignments (incident_id, station_id, bfp_engine_number)
  WHERE (bfp_engine_number IS NOT NULL AND status <> 'released');

CREATE OR REPLACE FUNCTION public.is_nonlead_bfp_engine_crew(p_incident_id uuid, p_station_id integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id
      AND a.station_id = p_station_id
      AND a.bfp_engine_number IS NOT NULL
      AND auth.uid() = ANY(a.assigned_officer_ids)
      AND auth.uid() IS DISTINCT FROM a.lead_officer_id
  );
$$;

CREATE OR REPLACE FUNCTION public.dispatch_incident_assignment(
  p_incident_id uuid,
  p_status text,
  p_expected_updated_at timestamp with time zone,
  p_actor_id uuid,
  p_station_id integer DEFAULT NULL::integer,
  p_officer_ids uuid[] DEFAULT NULL::uuid[],
  p_primary_officer_id uuid DEFAULT NULL::uuid,
  p_resource_ids integer[] DEFAULT NULL::integer[],
  p_notes text DEFAULT NULL::text,
  p_casualties_category text DEFAULT NULL::text,
  p_casualties_count integer DEFAULT NULL::integer,
  p_release_assignments boolean DEFAULT false,
  p_transfer_lead boolean DEFAULT false,
  p_agency_type text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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

  IF p_status = v_incident.status AND p_status IN ('resolved', 'rejected', 'ai_routing') THEN
    IF (p_agency_type IS NOT NULL AND lower(p_agency_type) IS DISTINCT FROM lower(v_incident.agency_type))
      OR (p_station_id IS NOT NULL AND p_station_id IS DISTINCT FROM v_incident.assigned_station_id)
      OR (p_primary_officer_id IS NOT NULL AND p_primary_officer_id IS DISTINCT FROM v_incident.assigned_officer_id)
      OR (p_officer_ids IS NOT NULL AND NOT (p_officer_ids @> coalesce(v_incident.assigned_officer_ids, '{}')
        AND coalesce(v_incident.assigned_officer_ids, '{}') @> p_officer_ids))
      OR (p_resource_ids IS NOT NULL AND NOT (p_resource_ids @> coalesce(v_incident.assigned_resource_ids, '{}')
        AND coalesce(v_incident.assigned_resource_ids, '{}') @> p_resource_ids)) THEN
      IF p_status = 'ai_routing' THEN
        RAISE EXCEPTION 'review_note_assignment_conflict: Choose Assigned before selecting a response team';
      END IF;
      RAISE EXCEPTION 'terminal_assignment_locked: Reopen this report before changing its response assignment';
    END IF;
    IF NULLIF(btrim(p_notes), '') IS NULL THEN
      RAISE EXCEPTION 'operational_note_required: Enter a note to save';
    END IF;
    UPDATE incidents SET updated_at = v_now, updated_by = p_actor_id::text WHERE id = p_incident_id;
    INSERT INTO incident_assignment_history(incident_id, action, before_state, after_state, actor_id, notes)
      VALUES (p_incident_id, 'incident_note_added', jsonb_build_object('status', p_status),
        jsonb_build_object('status', p_status), p_actor_id, btrim(p_notes));
    RETURN jsonb_build_object('success', true, 'status', p_status, 'updated_at', v_now);
  END IF;

  IF p_status = 'rejected' THEN
    IF v_incident.status NOT IN ('pending', 'ai_routing', 'received', 'assigned') THEN
      RAISE EXCEPTION 'rejection_status_conflict: Only a report awaiting a response team can be rejected';
    END IF;
    IF NULLIF(btrim(p_notes), '') IS NULL THEN
      RAISE EXCEPTION 'rejection_reason_required: Explain why this report is being rejected';
    END IF;
    IF v_incident.assigned_officer_id IS NOT NULL
       OR cardinality(coalesce(v_incident.assigned_officer_ids, '{}'::uuid[])) > 0
       OR cardinality(coalesce(v_incident.assigned_resource_ids, '{}'::integer[])) > 0
       OR (p_station_id IS NOT NULL AND p_station_id IS DISTINCT FROM v_incident.assigned_station_id)
       OR p_primary_officer_id IS NOT NULL
       OR cardinality(coalesce(p_officer_ids, '{}'::uuid[])) > 0
       OR cardinality(coalesce(p_resource_ids, '{}'::integer[])) > 0
       OR EXISTS (SELECT 1 FROM incident_station_assignments a
         WHERE a.incident_id = p_incident_id
           AND (a.dispatched_at IS NOT NULL
             OR cardinality(coalesce(a.assigned_officer_ids, '{}'::uuid[])) > 0
             OR cardinality(coalesce(a.assigned_resource_ids, '{}'::integer[])) > 0
             OR cardinality(coalesce(a.arrived_officer_ids, '{}'::uuid[])) > 0
             OR cardinality(coalesce(a.completed_officer_ids, '{}'::uuid[])) > 0))
       OR EXISTS (SELECT 1 FROM backup_requests WHERE incident_id = p_incident_id AND status IN ('pending', 'acknowledged', 'assigned')) THEN
      RAISE EXCEPTION 'rejection_assignment_conflict: A report with a recorded response team or open assistance request cannot be rejected';
    END IF;
    UPDATE incidents SET status = 'rejected', updated_at = v_now, updated_by = p_actor_id::text WHERE id = p_incident_id;
    PERFORM workflow_record_status_history(p_incident_id, 'rejected', btrim(p_notes), p_actor_id, v_now);
    RETURN jsonb_build_object('success', true, 'status', 'rejected', 'updated_at', v_now);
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
    IF NOT public.workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) AND NOT (
      v_incident.status = 'assigned' AND v_incident.assigned_officer_id IS NULL
      AND cardinality(coalesce(v_incident.assigned_officer_ids, '{}')) = 0 AND cardinality(coalesce(v_incident.assigned_resource_ids, '{}')) = 0
      AND cardinality(coalesce(p_officer_ids, '{}')) = 0 AND p_primary_officer_id IS NULL AND cardinality(coalesce(p_resource_ids, '{}')) = 0
      AND workflow_actor_is_dispatcher(p_incident_id, p_actor_id)) THEN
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
    WHERE NOT (a.incident_id = p_incident_id AND a.station_id = p_station_id AND a.role = 'lead')
      AND a.operational_released_at IS NULL AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND (EXISTS (SELECT 1 FROM unnest(a.assigned_officer_ids) officer_id WHERE officer_id = ANY(v_officers) AND NOT (officer_id = ANY(a.completed_officer_ids))) OR a.assigned_resource_ids && v_resources)
  ) THEN RAISE EXCEPTION 'assignment_conflict: A responder or resource is on another active team'; END IF;

  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p_station_id AND a.role = 'lead' FOR UPDATE;
  v_before := CASE WHEN FOUND THEN to_jsonb(v_assignment) ELSE NULL END;
  IF v_old_station IS NOT NULL AND v_old_station <> p_station_id THEN
    UPDATE public.incident_station_assignments
    SET role = 'supporting',
      status = CASE WHEN cardinality(coalesce(assigned_officer_ids, '{}')) = 0 AND cardinality(coalesce(assigned_resource_ids, '{}')) = 0 THEN 'released' ELSE status END,
      operational_released_at = CASE WHEN cardinality(coalesce(assigned_officer_ids, '{}')) = 0 AND cardinality(coalesce(assigned_resource_ids, '{}')) = 0 THEN v_now ELSE operational_released_at END,
      revision = revision + 1,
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
    CASE WHEN cardinality(v_officers) > 0 THEN v_now ELSE NULL END, p_actor_id, p_actor_id, v_now, v_now
  ) ON CONFLICT (incident_id, station_id) WHERE (role = 'lead') DO UPDATE SET
    role = 'lead', status = CASE
      WHEN cardinality(EXCLUDED.assigned_officer_ids) > 0
        AND EXCLUDED.assigned_officer_ids <@ incident_station_assignments.completed_officer_ids THEN 'completed'
      WHEN EXCLUDED.status = 'in_progress' THEN 'in_progress'
      WHEN incident_station_assignments.status = 'in_progress' THEN 'in_progress' ELSE 'assigned' END,
    completed_at = CASE WHEN cardinality(EXCLUDED.assigned_officer_ids) > 0
      AND EXCLUDED.assigned_officer_ids <@ incident_station_assignments.completed_officer_ids
      THEN COALESCE(incident_station_assignments.completed_at, v_now) ELSE NULL END,
    operational_released_at = NULL, operational_released_by = NULL,
    arrived_officer_ids = CASE WHEN incident_station_assignments.status = 'released'
      OR incident_station_assignments.operational_released_at IS NOT NULL
      OR incident_station_assignments.assigned_officer_ids IS DISTINCT FROM EXCLUDED.assigned_officer_ids
      THEN '{}'::uuid[] ELSE incident_station_assignments.arrived_officer_ids END,
    assigned_officer_ids = EXCLUDED.assigned_officer_ids,
    completed_officer_ids = ARRAY(
      SELECT x FROM unnest(incident_station_assignments.completed_officer_ids) x
      WHERE x = ANY(EXCLUDED.assigned_officer_ids)
    ),
    assigned_resource_ids = EXCLUDED.assigned_resource_ids,
    dispatched_at = CASE WHEN cardinality(EXCLUDED.assigned_officer_ids) > 0 THEN COALESCE(incident_station_assignments.dispatched_at, v_now) ELSE NULL END,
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
$function$;

CREATE OR REPLACE FUNCTION public.request_incident_assistance(
  p_incident_id uuid,
  p_display_code text DEFAULT NULL::text,
  p_request_key text DEFAULT NULL::text,
  p_request_details jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_requested_agency_code text;
  v_reason text;
  v_target_agency_id integer;
  v_target_agency_short text;
  v_station_count integer;
  v_single_station_id integer;
  v_target_station_id integer := NULL;
  v_routing_state text := 'dispatcher_queue';
  v_request public.backup_requests%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF NOT coalesce((public.get_my_field_report_permission(p_incident_id)->>'can_request_backup')::boolean, false) THEN
    RAISE EXCEPTION 'Only the primary incident lead can request backup' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not open for assistance requests'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
      AND a.operational_released_at IS NULL
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  IF p_request_key IS NULL OR length(btrim(p_request_key)) < 16 THEN
    RAISE EXCEPTION 'A stable request key is required';
  END IF;

  SELECT * INTO v_request FROM public.backup_requests WHERE request_key = p_request_key;
  IF FOUND THEN
    IF v_request.incident_id IS DISTINCT FROM p_incident_id
       OR v_request.requested_by IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'request_key_conflict: Request key belongs to a different request';
    END IF;
    RETURN to_jsonb(v_request);
  END IF;

  v_requested_agency_code := lower(NULLIF(btrim(COALESCE(p_request_details->>'requested_agency', '')), ''));
  IF v_requested_agency_code = 'pdrrmo' THEN
    v_requested_agency_code := 'mdrrmo';
  END IF;
  v_reason := NULLIF(btrim(COALESCE(p_request_details->>'reason', '')), '');

  IF v_requested_agency_code IS NOT NULL THEN
    SELECT id, lower(short_name) INTO v_target_agency_id, v_target_agency_short
    FROM public.agencies
    WHERE lower(short_name) = v_requested_agency_code
    LIMIT 1;
  END IF;

  SELECT * INTO v_request FROM public.backup_requests
  WHERE incident_id = p_incident_id
    AND status IN ('pending', 'acknowledged')
    AND target_agency_id IS NOT DISTINCT FROM v_target_agency_id
  ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN to_jsonb(v_request); END IF;

  IF v_target_agency_id IS NOT NULL THEN
    SELECT count(*), min(id) INTO v_station_count, v_single_station_id
    FROM public.agency_stations
    WHERE agency_id = v_target_agency_id;

    IF v_station_count = 1 AND v_single_station_id IS NOT NULL THEN
      IF v_target_agency_short = 'bfp' THEN
        IF (
          SELECT count(*) FROM public.incident_station_assignments a
          WHERE a.incident_id = p_incident_id
            AND a.station_id = v_single_station_id
            AND a.bfp_engine_number IS NOT NULL
            AND a.status <> 'released'
            AND a.operational_released_at IS NULL
        ) < 3 THEN
          v_target_station_id := v_single_station_id;
          v_routing_state := 'station_selected';
        END IF;
      ELSIF v_single_station_id IS DISTINCT FROM v_incident.assigned_station_id
         AND NOT EXISTS (
           SELECT 1 FROM public.incident_station_assignments a
           WHERE a.incident_id = p_incident_id
             AND a.station_id = v_single_station_id
             AND (a.status <> 'released' OR a.role <> 'supporting')
         ) THEN
        v_target_station_id := v_single_station_id;
        v_routing_state := 'station_selected';
      END IF;
    END IF;
  END IF;

  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id = v_assignment.station_id;
  INSERT INTO public.backup_requests (
    incident_id, requested_by, requested_agency_id, requested_station_id,
    target_agency_id, target_station_id, reason, status, request_key, request_details, routing_state, created_at
  ) VALUES (
    p_incident_id, v_user_id, v_agency_id, v_assignment.station_id,
    v_target_agency_id, v_target_station_id, v_reason, 'pending', p_request_key, COALESCE(p_request_details, '{}'::jsonb), v_routing_state, now()
  ) RETURNING * INTO v_request;

  IF v_target_station_id IS NOT NULL THEN
    INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
    SELECT p.id, v_request.incident_id, 'Incoming station assistance request',
      'Your station has been asked to assist incident ' || left(v_request.incident_id::text, 8) || '.',
      'backup-request:' || COALESCE(v_request.request_key, v_request.id::text) || ':routed:' || v_target_station_id::text || ':' || p.id::text,
      false, now()
    FROM public.profiles p
    WHERE p.agency_id = v_target_agency_id
      AND p.role IN ('Chief', 'Desk Officer')
      AND (p.station_id = v_target_station_id OR p.station_id IS NULL)
    ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  END IF;

  RETURN to_jsonb(v_request);
END;
$function$;

CREATE OR REPLACE FUNCTION public.route_backup_request(
  p_request_id bigint,
  p_target_station_id integer,
  p_actor_id uuid,
  p_notes text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_agency_short text;
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_dispatch_actor(v_request.incident_id, p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident.status IN ('resolved', 'closed', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'terminal_incident: Reopen this report before requesting or dispatching support';
  END IF;
  IF v_incident.status = 'closed' OR v_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Only an open pending request can be routed';
  END IF;

  SELECT s.agency_id, lower(a.short_name) INTO v_agency_id, v_agency_short
  FROM public.agency_stations s
  JOIN public.agencies a ON a.id = s.agency_id
  WHERE s.id = p_target_station_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
  END IF;

  IF v_agency_short = 'bfp' THEN
    IF (
      SELECT count(*) FROM public.incident_station_assignments a
      WHERE a.incident_id = v_request.incident_id
        AND a.station_id = p_target_station_id
        AND a.bfp_engine_number IS NOT NULL
        AND a.status <> 'released'
        AND a.operational_released_at IS NULL
    ) >= 3 THEN
      RAISE EXCEPTION 'All 3 BFP engines are already assigned to this incident';
    END IF;
  ELSIF p_target_station_id = v_incident.assigned_station_id OR EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = v_request.incident_id AND a.station_id = p_target_station_id AND (a.status <> 'released' OR a.role <> 'supporting')
  ) THEN
    RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
  END IF;

  IF v_request.target_station_id = p_target_station_id AND v_request.routing_state = 'station_selected' THEN
    RETURN to_jsonb(v_request);
  END IF;

  UPDATE public.backup_requests SET target_station_id = p_target_station_id,
    target_agency_id = v_agency_id, routing_state = 'station_selected', admin_notes = p_notes
    WHERE id = p_request_id RETURNING * INTO v_request;
  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  SELECT p.id, v_request.incident_id, 'Incoming station assistance request',
    'Your station has been asked to assist incident ' || left(v_request.incident_id::text, 8) || '.',
    'backup-request:' || COALESCE(v_request.request_key, p_request_id::text) || ':routed:' || p_target_station_id::text || ':' || p.id::text,
    false, now()
  FROM public.profiles p WHERE p.agency_id = v_agency_id AND p.role IN ('Chief', 'Desk Officer')
    AND (p.station_id = p_target_station_id OR p.station_id IS NULL)
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;
  INSERT INTO public.incident_assignment_history(incident_id, action, after_state, actor_id, notes)
  VALUES (v_request.incident_id, 'assistance_routed', to_jsonb(v_request), p_actor_id, p_notes);
  RETURN to_jsonb(v_request);
END;
$function$;

CREATE OR REPLACE FUNCTION public.respond_to_backup_request(
  p_request_id bigint,
  p_decision text,
  p_target_station_id integer,
  p_actor_id uuid,
  p_notes text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_station_agency_id integer;
  v_station_agency_short text;
  v_target_agency_id integer;
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident.status IN ('resolved', 'closed', 'rejected', 'cancelled') AND p_decision = 'accepted' THEN
    RAISE EXCEPTION 'terminal_incident: Reopen this report before requesting or dispatching support';
  END IF;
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
    SELECT s.agency_id, lower(a.short_name) INTO v_station_agency_id, v_station_agency_short
    FROM public.agency_stations s
    JOIN public.agencies a ON a.id = s.agency_id
    WHERE s.id = p_target_station_id FOR UPDATE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
    END IF;
    IF v_station_agency_short <> 'bfp' AND p_target_station_id = v_incident.assigned_station_id THEN
      RAISE EXCEPTION 'Choose a receiving station that supplements the lead station';
    END IF;
    IF NOT public.workflow_actor_is_station_dispatcher(p_target_station_id, p_actor_id) THEN
      RAISE EXCEPTION 'A dispatcher for the receiving station is required to accept' USING ERRCODE = '42501';
    END IF;
    IF v_station_agency_short = 'bfp' THEN
      IF (
        SELECT count(*) FROM public.incident_station_assignments a
        WHERE a.incident_id = v_request.incident_id
          AND a.station_id = p_target_station_id
          AND a.bfp_engine_number IS NOT NULL
          AND a.status <> 'released'
          AND a.operational_released_at IS NULL
      ) >= 3 THEN
        RAISE EXCEPTION 'All 3 BFP engines are already assigned to this incident';
      END IF;
    ELSIF EXISTS (SELECT 1 FROM public.incident_station_assignments a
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
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_bfp_engine_backup(
  p_request_id bigint,
  p_station_id integer,
  p_engine_number integer,
  p_engine_revision integer,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_request public.backup_requests%ROWTYPE;
  v_agency_id integer;
  v_incident_status text;
  v_team public.bfp_engine_teams%ROWTYPE;
  v_officers uuid[];
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Backup request not found'; END IF;
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT status INTO v_incident_status FROM public.incidents WHERE id = v_request.incident_id FOR UPDATE;
  SELECT * INTO v_request FROM public.backup_requests WHERE id = p_request_id FOR UPDATE;
  IF v_incident_status IN ('resolved', 'closed', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'terminal_incident: Reopen this report before requesting or dispatching support';
  END IF;
  IF v_incident_status = 'closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
  v_agency_id := public.require_bfp_engine_station(p_station_id, p_actor_id);
  IF v_request.status = 'assigned' AND v_request.dispatch_assignment_id IS NOT NULL THEN
    SELECT * INTO v_assignment FROM public.incident_station_assignments WHERE id = v_request.dispatch_assignment_id;
    RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
  END IF;
  IF v_request.status <> 'acknowledged' OR v_request.target_station_id IS DISTINCT FROM p_station_id THEN
    RAISE EXCEPTION 'Accept this request for the selected station before dispatching';
  END IF;
  IF v_agency_id IS DISTINCT FROM v_request.target_agency_id THEN
    RAISE EXCEPTION 'Receiving station does not belong to the accepted agency';
  END IF;

  SELECT * INTO v_team FROM public.bfp_engine_teams
  WHERE station_id = p_station_id AND engine_number = p_engine_number AND revision = p_engine_revision
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bfp_engine_changed: The engine team changed. Reload it before dispatching.';
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = ANY(COALESCE(v_team.officer_ids, '{}'::uuid[])) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id = v_team.vehicle_id FOR UPDATE;

  IF coalesce(cardinality(v_team.officer_ids), 0) < 2
     OR v_team.lead_officer_id IS NULL
     OR NOT (v_team.lead_officer_id = ANY(v_team.officer_ids))
     OR EXISTS (
       SELECT 1 FROM unnest(v_team.officer_ids) wanted(id)
       LEFT JOIN public.profiles p ON p.id = wanted.id
       WHERE p.id IS NULL OR p.station_id IS DISTINCT FROM p_station_id OR p.agency_id IS DISTINCT FROM v_agency_id
         OR p.role <> 'Field Officer' OR p.account_disabled
         OR p.status IS NULL OR p.status NOT IN ('available', 'on_duty')
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.agency_resources r
       WHERE r.id = v_team.vehicle_id AND r.station_id = p_station_id
         AND lower(r.type) = 'vehicle' AND r.status = 'available'
     ) THEN
    RAISE EXCEPTION 'bfp_engine_unavailable: The saved crew or vehicle is unavailable. Review the engine team.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.incident_id = v_request.incident_id AND a.station_id = p_station_id
      AND a.bfp_engine_number = v_team.engine_number
      AND a.status <> 'released' AND a.operational_released_at IS NULL
  ) THEN
    RAISE EXCEPTION 'bfp_engine_unavailable: Engine % is already assigned to this incident.', v_team.engine_number;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.incident_station_assignments a
    WHERE a.status IN ('accepted', 'assigned', 'in_progress') AND a.operational_released_at IS NULL
      AND (
        EXISTS (
          SELECT 1 FROM unnest(a.assigned_officer_ids) officer_id
          WHERE officer_id = ANY(v_team.officer_ids) AND NOT (officer_id = ANY(a.completed_officer_ids))
        )
        OR a.assigned_resource_ids && ARRAY[v_team.vehicle_id]
      )
  ) THEN
    RAISE EXCEPTION 'assignment_conflict: A selected responder or resource is already assigned';
  END IF;

  v_officers := ARRAY[v_team.lead_officer_id] || array_remove(v_team.officer_ids, v_team.lead_officer_id);

  INSERT INTO public.incident_station_assignments (
    incident_id, station_id, agency_id, role, status,
    assigned_officer_ids, lead_officer_id, assigned_resource_ids, bfp_engine_number,
    backup_request_id, requested_at, accepted_at, dispatched_at, created_by, updated_by
  ) VALUES (
    v_request.incident_id, p_station_id, v_agency_id, 'supporting', 'assigned',
    v_officers, v_team.lead_officer_id, ARRAY[v_team.vehicle_id], v_team.engine_number,
    p_request_id, v_request.created_at, v_request.acknowledged_at, v_now, p_actor_id, p_actor_id
  ) RETURNING * INTO v_assignment;

  UPDATE public.backup_requests SET status = 'assigned', assigned_at = v_now,
    assigned_by = p_actor_id, routing_state = 'dispatched', dispatch_assignment_id = v_assignment.id
    WHERE id = p_request_id RETURNING * INTO v_request;
  UPDATE public.profiles SET status = 'busy' WHERE id = ANY(v_assignment.assigned_officer_ids);
  UPDATE public.agency_resources SET status = 'deployed', updated_at = v_now WHERE id = ANY(v_assignment.assigned_resource_ids);
  INSERT INTO public.incident_assignment_history(incident_id, station_assignment_id, action, after_state, actor_id)
    VALUES (v_request.incident_id, v_assignment.id, 'support_team_dispatched', to_jsonb(v_assignment), p_actor_id);

  INSERT INTO public.notifications(recipient_id, incident_id, title, body, event_key, is_read, created_at)
  VALUES (
    v_team.lead_officer_id,
    v_request.incident_id,
    'Backup Engine ' || v_team.engine_number || ' dispatched',
    'Engine ' || v_team.engine_number || ' has been assigned as backup for incident ' || left(v_request.incident_id::text, 8) || '.',
    'supporting_dispatch:' || v_assignment.id::text || ':' || v_team.lead_officer_id::text,
    false,
    v_now
  )
  ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING;

  RETURN jsonb_build_object('request', to_jsonb(v_request), 'assignment', to_jsonb(v_assignment));
END;
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_bfp_engine_support(
  p_incident_id uuid,
  p_station_id integer,
  p_engine_number integer,
  p_engine_revision integer,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_source_agency integer;
  v_request public.backup_requests%ROWTYPE;
  v_key text;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status = 'closed' THEN
    RAISE EXCEPTION 'Incident is missing or closed';
  END IF;
  IF v_incident.status IN ('resolved', 'closed', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'terminal_incident: Reopen this report before requesting or dispatching support';
  END IF;
  v_agency_id := public.require_bfp_engine_station(p_station_id, p_actor_id);

  IF p_station_id IS DISTINCT FROM v_incident.assigned_station_id THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.incident_agencies
      WHERE incident_id = p_incident_id AND agency_id = v_agency_id AND acknowledged_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'This supporting agency must accept its invitation before dispatch';
    END IF;
  ELSIF lower(COALESCE(v_incident.agency_type, '')) <> 'bfp' THEN
    RAISE EXCEPTION 'bfp_engine_routing: Save BFP station routing before assigning an engine.';
  END IF;

  SELECT agency_id INTO v_source_agency FROM public.agency_stations WHERE id = v_incident.assigned_station_id;
  v_key := 'bfp-engine-support:' || p_incident_id::text || ':' || p_station_id::text || ':engine:' || p_engine_number::text || ':' || gen_random_uuid()::text;

  INSERT INTO public.backup_requests (
    incident_id, requested_by, requested_agency_id, requested_station_id,
    target_agency_id, target_station_id, reason, status, request_key, request_details,
    routing_state, acknowledged_at, acknowledged_by
  ) VALUES (
    p_incident_id, p_actor_id, COALESCE(v_source_agency, v_agency_id), v_incident.assigned_station_id,
    v_agency_id, p_station_id, 'Additional BFP Engine ' || p_engine_number || ' requested', 'acknowledged', v_key,
    jsonb_build_object(
      'source', CASE WHEN p_station_id = v_incident.assigned_station_id THEN 'same_station_bfp_backup' ELSE 'joined_agency' END,
      'requested_agency', 'bfp',
      'bfp_engine_number', p_engine_number
    ),
    'accepted', now(), p_actor_id
  ) RETURNING * INTO v_request;

  RETURN public.dispatch_bfp_engine_backup(v_request.id, p_station_id, p_engine_number, p_engine_revision, p_actor_id);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.dispatch_bfp_engine_backup(bigint, integer, integer, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_bfp_engine_backup(bigint, integer, integer, integer, uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.dispatch_bfp_engine_support(uuid, integer, integer, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_bfp_engine_support(uuid, integer, integer, integer, uuid) TO authenticated, service_role;

COMMIT;
