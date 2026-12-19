BEGIN;

CREATE OR REPLACE FUNCTION public.save_bfp_engine_team(
  p_station_id integer, p_engine_number integer, p_vehicle_id integer, p_officer_ids uuid[],
  p_lead_officer_id uuid, p_expected_revision integer, p_actor_id uuid
)
RETURNS public.bfp_engine_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_bfp_engine_station(p_station_id, p_actor_id);
  v_conflict_engine integer;
  v_team bfp_engine_teams;
BEGIN
  IF coalesce(cardinality(p_officer_ids), 0) < 2
     OR (SELECT count(*) FROM profiles p WHERE p.id = ANY(p_officer_ids)
      AND p.station_id = p_station_id AND p.agency_id = v_agency_id
      AND p.role = 'Field Officer' AND NOT p.account_disabled) <> cardinality(p_officer_ids)
     OR NOT coalesce(p_lead_officer_id = ANY(p_officer_ids), false) THEN
    RAISE EXCEPTION 'Select at least two different responders from this station and designate one as lead.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = p_vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle') THEN
    RAISE EXCEPTION 'Select a vehicle registered to this station.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('bfp_engine_teams:' || p_station_id::text));

  SELECT engine_number INTO v_conflict_engine
  FROM bfp_engine_teams
  WHERE station_id = p_station_id
    AND engine_number <> p_engine_number
    AND officer_ids && p_officer_ids
  ORDER BY engine_number
  LIMIT 1;
  IF v_conflict_engine IS NOT NULL THEN
    RAISE EXCEPTION 'One or more selected responders are already assigned to Engine %.', v_conflict_engine;
  END IF;

  IF p_expected_revision = 0 THEN
    INSERT INTO bfp_engine_teams (station_id, engine_number, vehicle_id, officer_ids, lead_officer_id)
    VALUES (p_station_id, p_engine_number, p_vehicle_id, p_officer_ids, p_lead_officer_id)
    ON CONFLICT (station_id, engine_number) DO NOTHING RETURNING * INTO v_team;
  ELSE
    UPDATE bfp_engine_teams SET vehicle_id = p_vehicle_id, officer_ids = p_officer_ids,
      lead_officer_id = p_lead_officer_id, revision = revision + 1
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

COMMIT;
