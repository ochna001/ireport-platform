-- Dispatcher edits must preserve responder completion.
BEGIN;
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
      AND (a.assigned_officer_ids && v_officers OR a.assigned_resource_ids && v_resources)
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
    AND v_assignment.status <> 'completed';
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

-- Repair only teams with prior completion evidence whose assigned officers are all done.
WITH repaired AS (
 UPDATE public.incident_station_assignments a SET status='completed', revision=revision+1, updated_at=now()
 WHERE status IN ('accepted','assigned','in_progress') AND completed_at IS NOT NULL
   AND cardinality(assigned_officer_ids)>0 AND assigned_officer_ids <@ completed_officer_ids
 RETURNING *
)
INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,after_state,actor_id,notes)
SELECT incident_id,id,'completed_team_status_repaired',to_jsonb(repaired),updated_by,
 'Preserved officer report completion after dispatcher updated the incident' FROM repaired;
UPDATE public.profiles p SET status='available'
WHERE p.status='busy' AND EXISTS (
 SELECT 1 FROM public.incident_station_assignments a WHERE a.status='completed' AND p.id=ANY(a.assigned_officer_ids)
) AND NOT EXISTS (
 SELECT 1 FROM public.incident_station_assignments a WHERE a.status IN ('accepted','assigned','in_progress')
 AND p.id=ANY(a.assigned_officer_ids)
);
UPDATE public.agency_resources r SET status='available',updated_at=now()
WHERE r.status='deployed' AND EXISTS (
 SELECT 1 FROM public.incident_station_assignments a WHERE a.status='completed' AND r.id=ANY(a.assigned_resource_ids)
) AND NOT EXISTS (
 SELECT 1 FROM public.incident_station_assignments a WHERE a.status IN ('accepted','assigned','in_progress')
 AND r.id=ANY(a.assigned_resource_ids)
);

COMMIT;
