BEGIN;

-- One current estimate per incident. No responder coordinates are stored here.
CREATE TABLE public.incident_arrival_estimates (
  incident_id uuid PRIMARY KEY REFERENCES public.incidents(id) ON DELETE CASCADE,
  assignment_id bigint NOT NULL REFERENCES public.incident_station_assignments(id) ON DELETE CASCADE,
  assignment_revision integer NOT NULL,
  lead_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  sharing boolean NOT NULL DEFAULT true,
  duration_seconds integer CHECK (duration_seconds BETWEEN 0 AND 86400),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.incident_arrival_estimates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.incident_arrival_estimates FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.publish_incident_arrival_eta(
  p_incident_id uuid, p_session_id uuid, p_action text, p_duration_seconds integer DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  actor uuid := auth.uid();
  incident incidents%ROWTYPE;
  assignment incident_station_assignments%ROWTYPE;
  permission jsonb;
BEGIN
  IF actor IS NULL OR p_session_id IS NULL OR p_action IS NULL
    OR p_action NOT IN ('start', 'update', 'stop')
    OR p_duration_seconds NOT BETWEEN 0 AND 86400 THEN
    RETURN false;
  END IF;
  IF p_action = 'stop' THEN
    UPDATE incident_arrival_estimates SET sharing = false
    WHERE incident_id = p_incident_id AND lead_id = actor AND session_id = p_session_id;
    RETURN FOUND;
  END IF;

  SELECT * INTO incident FROM incidents WHERE id = p_incident_id FOR SHARE;
  IF NOT FOUND OR incident.status NOT IN ('assigned', 'responding', 'in_progress')
    OR incident.assigned_officer_id IS DISTINCT FROM actor THEN RETURN false; END IF;

  permission := get_my_field_report_permission(p_incident_id);
  IF NOT coalesce((permission->>'can_update_progress')::boolean, false) THEN RETURN false; END IF;
  SELECT * INTO assignment FROM incident_station_assignments
  WHERE id = (permission->>'station_assignment_id')::bigint AND role = 'lead'
    AND station_id = incident.assigned_station_id AND operational_released_at IS NULL
    AND status IN ('accepted', 'assigned', 'in_progress')
    AND NOT (actor = ANY(arrived_officer_ids)) FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_action = 'start' THEN
    INSERT INTO incident_arrival_estimates
      (incident_id, assignment_id, assignment_revision, lead_id, session_id)
    VALUES (p_incident_id, assignment.id, assignment.revision, actor, p_session_id)
    ON CONFLICT (incident_id) DO UPDATE SET
      assignment_id = EXCLUDED.assignment_id, assignment_revision = EXCLUDED.assignment_revision,
      lead_id = EXCLUDED.lead_id, session_id = EXCLUDED.session_id, sharing = true,
      duration_seconds = NULL, updated_at = now();
    RETURN true;
  END IF;

  -- A failed GPS or route lookup checks whether sharing may continue without
  -- making the previous estimate look fresh.
  IF p_duration_seconds IS NULL THEN
    RETURN EXISTS (
      SELECT 1 FROM incident_arrival_estimates
      WHERE incident_id = p_incident_id AND assignment_id = assignment.id
        AND assignment_revision = assignment.revision AND lead_id = actor
        AND session_id = p_session_id AND sharing
    );
  END IF;
  UPDATE incident_arrival_estimates SET duration_seconds = p_duration_seconds, updated_at = now()
  WHERE incident_id = p_incident_id AND assignment_id = assignment.id
    AND assignment_revision = assignment.revision AND lead_id = actor
    AND session_id = p_session_id AND sharing;
  RETURN FOUND;
END $$;

CREATE FUNCTION public.get_incident_arrival_eta(p_incident_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  incident incidents%ROWTYPE;
  assignment incident_station_assignments%ROWTYPE;
  estimate incident_arrival_estimates%ROWTYPE;
  arrival_time timestamptz;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' AND NOT (
    mobile_can_access_incident(p_incident_id) OR intake_actor_can_read(p_incident_id, auth.uid())
  ) THEN RETURN NULL; END IF;

  SELECT * INTO incident FROM incidents WHERE id = p_incident_id
    AND status IN ('assigned', 'responding', 'in_progress') AND assigned_officer_id IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO assignment FROM incident_station_assignments
  WHERE incident_id = p_incident_id AND role = 'lead' AND station_id = incident.assigned_station_id
    AND incident.assigned_officer_id = ANY(assigned_officer_ids)
    AND operational_released_at IS NULL AND status IN ('accepted', 'assigned', 'in_progress')
  ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF incident.assigned_officer_id = ANY(assignment.arrived_officer_ids) THEN
    SELECT created_at INTO arrival_time FROM incident_assignment_history
    WHERE station_assignment_id = assignment.id AND actor_id = incident.assigned_officer_id
      AND action = 'responder_progress_updated'
      AND after_state->>'status' = 'in_progress'
      AND (assignment.dispatched_at IS NULL OR created_at >= assignment.dispatched_at)
    ORDER BY created_at DESC LIMIT 1;
    RETURN jsonb_build_object('state', 'arrived', 'arrived_at', arrival_time);
  END IF;

  SELECT * INTO estimate FROM incident_arrival_estimates
  WHERE incident_id = p_incident_id AND assignment_id = assignment.id
    AND assignment_revision = assignment.revision AND lead_id = incident.assigned_officer_id AND sharing;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('state', 'en_route', 'duration_seconds', estimate.duration_seconds,
    'updated_at', estimate.updated_at);
END $$;

REVOKE ALL ON FUNCTION public.publish_incident_arrival_eta(uuid, uuid, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_incident_arrival_eta(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_incident_arrival_eta(uuid, uuid, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_incident_arrival_eta(uuid) TO authenticated, service_role;

COMMIT;
