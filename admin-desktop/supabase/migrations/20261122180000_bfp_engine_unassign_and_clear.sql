BEGIN;

ALTER TABLE public.bfp_engine_teams
  DROP CONSTRAINT IF EXISTS bfp_engine_minimum_crew,
  ALTER COLUMN lead_officer_id DROP NOT NULL;

ALTER TABLE public.bfp_engine_teams
  DROP CONSTRAINT IF EXISTS bfp_engine_lead_in_crew,
  ADD CONSTRAINT bfp_engine_lead_in_crew CHECK (lead_officer_id IS NULL OR lead_officer_id = ANY(officer_ids));

CREATE OR REPLACE FUNCTION public.save_bfp_engine_team(
  p_station_id integer, p_engine_number integer, p_vehicle_id integer, p_officer_ids uuid[],
  p_lead_officer_id uuid, p_expected_revision integer, p_actor_id uuid
)
RETURNS public.bfp_engine_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_bfp_engine_station(p_station_id, p_actor_id);
  v_officer_ids uuid[] := coalesce(p_officer_ids, '{}'::uuid[]);
  v_lead_officer_id uuid := CASE WHEN cardinality(v_officer_ids) = 0 THEN NULL ELSE p_lead_officer_id END;
  v_conflict_engine integer;
  v_team bfp_engine_teams;
BEGIN
  IF cardinality(v_officer_ids) > 0 THEN
    IF (SELECT count(*) FROM profiles p WHERE p.id = ANY(v_officer_ids)
        AND p.station_id = p_station_id AND p.agency_id = v_agency_id
        AND p.role = 'Field Officer' AND NOT p.account_disabled) <> cardinality(v_officer_ids) THEN
      RAISE EXCEPTION 'Select different responders registered to this station.';
    END IF;
    IF cardinality(v_officer_ids) >= 2
       AND (v_lead_officer_id IS NULL OR NOT (v_lead_officer_id = ANY(v_officer_ids))) THEN
      RAISE EXCEPTION 'Designate a team lead from the selected responders.';
    END IF;
    IF cardinality(v_officer_ids) = 1
       AND v_lead_officer_id IS NOT NULL
       AND NOT (v_lead_officer_id = ANY(v_officer_ids)) THEN
      RAISE EXCEPTION 'Team lead must belong to the selected crew.';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = p_vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle') THEN
    RAISE EXCEPTION 'Select a vehicle registered to this station.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('bfp_engine_teams:' || p_station_id::text));

  IF cardinality(v_officer_ids) > 0 THEN
    SELECT engine_number INTO v_conflict_engine
    FROM bfp_engine_teams
    WHERE station_id = p_station_id
      AND engine_number <> p_engine_number
      AND officer_ids && v_officer_ids
    ORDER BY engine_number
    LIMIT 1;
    IF v_conflict_engine IS NOT NULL THEN
      RAISE EXCEPTION 'One or more selected responders are already assigned to Engine %.', v_conflict_engine;
    END IF;
  END IF;

  IF p_expected_revision = 0 THEN
    INSERT INTO bfp_engine_teams (station_id, engine_number, vehicle_id, officer_ids, lead_officer_id)
    VALUES (p_station_id, p_engine_number, p_vehicle_id, v_officer_ids, v_lead_officer_id)
    ON CONFLICT (station_id, engine_number) DO NOTHING RETURNING * INTO v_team;
  ELSE
    UPDATE bfp_engine_teams SET vehicle_id = p_vehicle_id, officer_ids = v_officer_ids,
      lead_officer_id = v_lead_officer_id, revision = revision + 1
    WHERE station_id = p_station_id AND engine_number = p_engine_number AND revision = p_expected_revision
    RETURNING * INTO v_team;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bfp_engine_changed: The engine team changed. Reload it before saving.';
  END IF;
  RETURN v_team;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'This vehicle is already linked to another engine team.';
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_bfp_engine_team(
  p_station_id integer, p_engine_number integer, p_expected_revision integer, p_actor_id uuid
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM require_bfp_engine_station(p_station_id, p_actor_id);
  PERFORM pg_advisory_xact_lock(hashtext('bfp_engine_teams:' || p_station_id::text));

  DELETE FROM bfp_engine_teams
  WHERE station_id = p_station_id
    AND engine_number = p_engine_number
    AND revision = p_expected_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bfp_engine_changed: The engine team changed. Reload it before clearing.';
  END IF;
  RETURN true;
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
  IF coalesce(cardinality(v_team.officer_ids), 0) < 2
     OR v_team.lead_officer_id IS NULL
     OR NOT (v_team.lead_officer_id = ANY(v_team.officer_ids))
     OR (SELECT count(*) FROM profiles p WHERE p.id = ANY(v_team.officer_ids)
      AND p.station_id = p_station_id AND p.agency_id = v_agency_id
      AND p.role = 'Field Officer' AND NOT p.account_disabled) <> cardinality(v_team.officer_ids)
     OR NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = v_team.vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle' AND status IS DISTINCT FROM 'maintenance') THEN
    RAISE EXCEPTION 'bfp_engine_unavailable: The saved crew or vehicle is unavailable. Review the engine team.';
  END IF;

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

REVOKE EXECUTE ON FUNCTION public.clear_bfp_engine_team(integer, integer, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_bfp_engine_team(integer, integer, integer, uuid) TO authenticated, service_role;

COMMIT;
