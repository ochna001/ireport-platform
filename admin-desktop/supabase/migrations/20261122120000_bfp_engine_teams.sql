BEGIN;

CREATE TABLE public.bfp_engine_teams (
  station_id integer NOT NULL REFERENCES public.agency_stations(id) ON DELETE CASCADE,
  engine_number integer NOT NULL CHECK (engine_number BETWEEN 1 AND 3),
  vehicle_id integer NOT NULL REFERENCES public.agency_resources(id),
  officer_ids uuid[] NOT NULL CHECK (cardinality(officer_ids) = 3),
  lead_officer_id uuid NOT NULL REFERENCES public.profiles(id),
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (station_id, engine_number),
  UNIQUE (vehicle_id)
);

ALTER TABLE public.bfp_engine_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_station_assignments
  ADD COLUMN bfp_engine_number integer CHECK (bfp_engine_number BETWEEN 1 AND 3);

CREATE FUNCTION public.require_bfp_engine_station(p_station_id integer, p_actor_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_agency_id integer;
BEGIN
  PERFORM workflow_require_actor_identity(p_actor_id);
  SELECT s.agency_id INTO v_agency_id
    FROM agency_stations s JOIN agencies a ON a.id = s.agency_id
    WHERE s.id = p_station_id AND lower(a.short_name) = 'bfp';
  IF NOT FOUND OR NOT workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
    RAISE EXCEPTION 'A BFP station dispatcher is required' USING ERRCODE = '42501';
  END IF;
  RETURN v_agency_id;
END;
$$;

CREATE FUNCTION public.get_bfp_engine_teams(p_station_id integer, p_actor_id uuid)
RETURNS SETOF public.bfp_engine_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM require_bfp_engine_station(p_station_id, p_actor_id);
  RETURN QUERY SELECT * FROM bfp_engine_teams WHERE station_id = p_station_id ORDER BY engine_number;
END;
$$;

CREATE FUNCTION public.save_bfp_engine_team(
  p_station_id integer, p_engine_number integer, p_vehicle_id integer, p_officer_ids uuid[],
  p_lead_officer_id uuid, p_expected_revision integer, p_actor_id uuid
)
RETURNS public.bfp_engine_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_bfp_engine_station(p_station_id, p_actor_id);
  v_team bfp_engine_teams;
BEGIN
  IF (SELECT count(*) FROM profiles p WHERE p.id = ANY(p_officer_ids)
      AND p.station_id = p_station_id AND p.agency_id = v_agency_id
      AND p.role = 'Field Officer' AND NOT p.account_disabled) <> 3
     OR cardinality(p_officer_ids) <> 3
     OR NOT coalesce(p_lead_officer_id = ANY(p_officer_ids), false) THEN
    RAISE EXCEPTION 'Select three different responders from this station and designate one as lead.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = p_vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle') THEN
    RAISE EXCEPTION 'Select a vehicle registered to this station.';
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

CREATE FUNCTION public.dispatch_bfp_engine(
  p_incident_id uuid, p_status text, p_expected_updated_at timestamptz, p_actor_id uuid,
  p_station_id integer, p_engine_number integer, p_engine_revision integer, p_notes text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_bfp_engine_station(p_station_id, p_actor_id);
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

  v_result := dispatch_incident_assignment(
    p_incident_id => p_incident_id, p_status => p_status, p_expected_updated_at => p_expected_updated_at,
    p_actor_id => p_actor_id, p_station_id => p_station_id, p_officer_ids => v_team.officer_ids,
    p_primary_officer_id => v_team.lead_officer_id, p_resource_ids => ARRAY[v_team.vehicle_id],
    p_notes => p_notes, p_agency_type => 'bfp'
  );
  UPDATE incident_station_assignments SET bfp_engine_number = v_team.engine_number
    WHERE incident_id = p_incident_id AND station_id = p_station_id AND role = 'lead';
  RETURN jsonb_set(v_result, '{assignment,bfp_engine_number}', to_jsonb(v_team.engine_number));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.require_bfp_engine_station(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_bfp_engine_teams(integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_bfp_engine_team(integer, integer, integer, uuid[], uuid, integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dispatch_bfp_engine(uuid, text, timestamptz, uuid, integer, integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_bfp_engine_teams(integer, uuid),
  public.save_bfp_engine_team(integer, integer, integer, uuid[], uuid, integer, uuid),
  public.dispatch_bfp_engine(uuid, text, timestamptz, uuid, integer, integer, integer, text) TO authenticated, service_role;

COMMIT;
