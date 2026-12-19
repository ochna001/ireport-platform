BEGIN;

-- Incident queries can read station assignments. Take policy locks in that order.
LOCK TABLE public.incidents, public.incident_station_assignments IN ACCESS EXCLUSIVE MODE NOWAIT;

CREATE FUNCTION public.is_nonlead_bfp_engine_crew(p_incident_id uuid, p_station_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p_station_id AND a.role = 'lead'
      AND a.bfp_engine_number IS NOT NULL AND auth.uid() = ANY(a.assigned_officer_ids)
      AND auth.uid() IS DISTINCT FROM a.lead_officer_id
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_nonlead_bfp_engine_crew(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_nonlead_bfp_engine_crew(uuid, integer) TO authenticated;

CREATE POLICY bfp_engine_assignment_lead_only ON public.incident_station_assignments
AS RESTRICTIVE FOR SELECT TO authenticated
USING (bfp_engine_number IS NULL OR lead_officer_id = auth.uid()
  OR workflow_actor_is_station_dispatcher(station_id, auth.uid()));

-- The Responder app also reads legacy assignment IDs from incidents.
CREATE POLICY bfp_engine_incident_lead_only ON public.incidents
AS RESTRICTIVE FOR SELECT TO authenticated
USING (reporter_id = auth.uid() OR assigned_officer_id = auth.uid()
  OR NOT coalesce(auth.uid() = ANY(assigned_officer_ids), false)
  OR NOT is_nonlead_bfp_engine_crew(id, assigned_station_id));

CREATE OR REPLACE FUNCTION public.notify_officers_on_assignment()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_is_bfp_engine boolean;
  v_pending_engine_dispatch boolean;
  v_recipients uuid[];
  v_officer_id uuid;
BEGIN
  v_pending_engine_dispatch := lower(NEW.agency_type) = 'bfp'
    AND coalesce(current_setting('ireport.bfp_engine_dispatch', true) = NEW.id::text, false);
  v_is_bfp_engine := lower(NEW.agency_type) = 'bfp' AND EXISTS (
    SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id = NEW.id AND a.station_id = NEW.assigned_station_id
      AND a.role = 'lead' AND a.bfp_engine_number IS NOT NULL
  );

  IF v_pending_engine_dispatch OR v_is_bfp_engine THEN
    IF NEW.assigned_officer_id IS NULL OR (
      NEW.assigned_officer_ids IS NOT DISTINCT FROM OLD.assigned_officer_ids
      AND NEW.assigned_officer_id IS NOT DISTINCT FROM OLD.assigned_officer_id
      AND NEW.assigned_resource_ids IS NOT DISTINCT FROM OLD.assigned_resource_ids
      AND NOT (v_pending_engine_dispatch AND NOT v_is_bfp_engine)
    ) THEN RETURN NEW; END IF;
    v_recipients := ARRAY[NEW.assigned_officer_id];
  ELSIF NEW.assigned_officer_ids IS DISTINCT FROM OLD.assigned_officer_ids THEN
    v_recipients := coalesce(NEW.assigned_officer_ids, '{}'::uuid[]);
  ELSE
    RETURN NEW;
  END IF;

  FOREACH v_officer_id IN ARRAY v_recipients LOOP
    IF NOT EXISTS (SELECT 1 FROM notifications
      WHERE recipient_id = v_officer_id AND incident_id = NEW.id AND title = 'New Incident Assignment'
        AND created_at > now() - interval '10 seconds') THEN
      INSERT INTO notifications (recipient_id, incident_id, title, body, created_at)
      VALUES (v_officer_id, NEW.id, 'New Incident Assignment',
        'You have been assigned to incident #' || substring(NEW.id::text, 1, 8) || ' - ' || NEW.description, now());
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_bfp_engine(
  p_incident_id uuid, p_status text, p_expected_updated_at timestamptz, p_actor_id uuid,
  p_station_id integer, p_engine_number integer, p_engine_revision integer, p_notes text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_bfp_engine_station(p_station_id, p_actor_id);
  v_previous_dispatch text := coalesce(current_setting('ireport.bfp_engine_dispatch', true), '');
  v_team bfp_engine_teams;
  v_result jsonb;
BEGIN
  PERFORM 1 FROM incidents WHERE id = p_incident_id AND assigned_station_id = p_station_id
    AND lower(agency_type) = 'bfp' FOR UPDATE;
  IF NOT FOUND OR p_status IS NULL OR p_status NOT IN ('assigned', 'in_progress', 'responding') THEN
    RAISE EXCEPTION 'bfp_engine_routing: Save BFP station routing before assigning an engine.';
  END IF;

  SELECT * INTO v_team FROM bfp_engine_teams WHERE station_id = p_station_id AND engine_number = p_engine_number
    AND revision = p_engine_revision FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bfp_engine_changed: The engine team changed. Reload it before dispatching.';
  END IF;
  IF (SELECT count(*) FROM profiles p WHERE p.id = ANY(v_team.officer_ids)
      AND p.station_id = p_station_id AND p.agency_id = v_agency_id
      AND p.role = 'Field Officer' AND NOT p.account_disabled) <> 3
     OR NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = v_team.vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle' AND status IS DISTINCT FROM 'maintenance') THEN
    RAISE EXCEPTION 'bfp_engine_unavailable: The saved crew or vehicle is unavailable. Review the engine team.';
  END IF;

  -- The incident's assignment notification fires inside the existing dispatch function.
  PERFORM set_config('ireport.bfp_engine_dispatch', p_incident_id::text, true);
  v_result := dispatch_incident_assignment(
    p_incident_id => p_incident_id, p_status => p_status, p_expected_updated_at => p_expected_updated_at,
    p_actor_id => p_actor_id, p_station_id => p_station_id, p_officer_ids => v_team.officer_ids,
    p_primary_officer_id => v_team.lead_officer_id, p_resource_ids => ARRAY[v_team.vehicle_id],
    p_notes => p_notes, p_agency_type => 'bfp'
  );
  PERFORM set_config('ireport.bfp_engine_dispatch', v_previous_dispatch, true);
  UPDATE incident_station_assignments SET bfp_engine_number = v_team.engine_number
    WHERE incident_id = p_incident_id AND station_id = p_station_id AND role = 'lead';
  RETURN jsonb_set(v_result, '{assignment,bfp_engine_number}', to_jsonb(v_team.engine_number));
END;
$$;

COMMIT;
