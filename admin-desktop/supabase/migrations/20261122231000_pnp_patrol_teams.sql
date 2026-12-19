BEGIN;

-- Incident queries can read station assignments. Take policy locks in that order.
LOCK TABLE public.incidents, public.incident_station_assignments IN ACCESS EXCLUSIVE MODE NOWAIT;

CREATE TABLE public.pnp_patrol_teams (
  station_id integer NOT NULL REFERENCES public.agency_stations(id) ON DELETE CASCADE,
  team_number integer NOT NULL CHECK (team_number BETWEEN 1 AND 3),
  vehicle_id integer NOT NULL REFERENCES public.agency_resources(id),
  officer_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  lead_officer_id uuid REFERENCES public.profiles(id),
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (station_id, team_number),
  UNIQUE (vehicle_id),
  CONSTRAINT pnp_patrol_lead_in_crew CHECK (lead_officer_id IS NULL OR lead_officer_id = ANY(officer_ids))
);

ALTER TABLE public.pnp_patrol_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_station_assignments
  ADD COLUMN IF NOT EXISTS pnp_team_number integer CHECK (pnp_team_number BETWEEN 1 AND 3);

CREATE FUNCTION public.require_pnp_patrol_station(p_station_id integer, p_actor_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_agency_id integer;
BEGIN
  PERFORM workflow_require_actor_identity(p_actor_id);
  SELECT s.agency_id INTO v_agency_id
    FROM agency_stations s JOIN agencies a ON a.id = s.agency_id
    WHERE s.id = p_station_id AND lower(a.short_name) = 'pnp';
  IF NOT FOUND OR NOT workflow_actor_is_station_dispatcher(p_station_id, p_actor_id) THEN
    RAISE EXCEPTION 'A PNP station dispatcher is required' USING ERRCODE = '42501';
  END IF;
  RETURN v_agency_id;
END;
$$;

CREATE FUNCTION public.get_pnp_patrol_teams(p_station_id integer, p_actor_id uuid)
RETURNS SETOF public.pnp_patrol_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM require_pnp_patrol_station(p_station_id, p_actor_id);
  RETURN QUERY SELECT * FROM pnp_patrol_teams WHERE station_id = p_station_id ORDER BY team_number;
END;
$$;

CREATE FUNCTION public.save_pnp_patrol_team(
  p_station_id integer, p_team_number integer, p_vehicle_id integer, p_officer_ids uuid[],
  p_lead_officer_id uuid, p_expected_revision integer, p_actor_id uuid
)
RETURNS public.pnp_patrol_teams LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_pnp_patrol_station(p_station_id, p_actor_id);
  v_officer_ids uuid[] := coalesce(p_officer_ids, '{}'::uuid[]);
  v_lead_officer_id uuid := CASE WHEN cardinality(v_officer_ids) = 0 THEN NULL ELSE p_lead_officer_id END;
  v_conflict_team integer;
  v_team pnp_patrol_teams;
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

  PERFORM pg_advisory_xact_lock(hashtext('pnp_patrol_teams:' || p_station_id::text));

  IF cardinality(v_officer_ids) > 0 THEN
    SELECT team_number INTO v_conflict_team
    FROM pnp_patrol_teams
    WHERE station_id = p_station_id
      AND team_number <> p_team_number
      AND officer_ids && v_officer_ids
    ORDER BY team_number
    LIMIT 1;
    IF v_conflict_team IS NOT NULL THEN
      RAISE EXCEPTION 'One or more selected responders are already assigned to Patrol Team %.', v_conflict_team;
    END IF;
  END IF;

  IF p_expected_revision = 0 THEN
    INSERT INTO pnp_patrol_teams (station_id, team_number, vehicle_id, officer_ids, lead_officer_id)
    VALUES (p_station_id, p_team_number, p_vehicle_id, v_officer_ids, v_lead_officer_id)
    ON CONFLICT (station_id, team_number) DO NOTHING RETURNING * INTO v_team;
  ELSE
    UPDATE pnp_patrol_teams SET vehicle_id = p_vehicle_id, officer_ids = v_officer_ids,
      lead_officer_id = v_lead_officer_id, revision = revision + 1
    WHERE station_id = p_station_id AND team_number = p_team_number AND revision = p_expected_revision
    RETURNING * INTO v_team;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pnp_patrol_changed: The patrol team changed. Reload it before saving.';
  END IF;
  RETURN v_team;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'This vehicle is already linked to another patrol team.';
END;
$$;

CREATE FUNCTION public.clear_pnp_patrol_team(
  p_station_id integer, p_team_number integer, p_expected_revision integer, p_actor_id uuid
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM require_pnp_patrol_station(p_station_id, p_actor_id);
  PERFORM pg_advisory_xact_lock(hashtext('pnp_patrol_teams:' || p_station_id::text));

  DELETE FROM pnp_patrol_teams
  WHERE station_id = p_station_id
    AND team_number = p_team_number
    AND revision = p_expected_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pnp_patrol_changed: The patrol team changed. Reload it before clearing.';
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.dispatch_pnp_patrol_team(
  p_incident_id uuid, p_status text, p_expected_updated_at timestamptz, p_actor_id uuid,
  p_station_id integer, p_team_number integer, p_team_revision integer, p_notes text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_agency_id integer := require_pnp_patrol_station(p_station_id, p_actor_id);
  v_previous_dispatch text := coalesce(current_setting('ireport.pnp_patrol_dispatch', true), '');
  v_team pnp_patrol_teams;
  v_result jsonb;
BEGIN
  PERFORM 1 FROM incidents WHERE id = p_incident_id AND assigned_station_id = p_station_id
    AND lower(agency_type) = 'pnp' FOR UPDATE;
  IF NOT FOUND OR p_status IS NULL OR p_status NOT IN ('assigned', 'in_progress', 'responding') THEN
    RAISE EXCEPTION 'pnp_patrol_routing: Save PNP station routing before assigning a patrol team.';
  END IF;

  SELECT * INTO v_team FROM pnp_patrol_teams WHERE station_id = p_station_id AND team_number = p_team_number
    AND revision = p_team_revision FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pnp_patrol_changed: The patrol team changed. Reload it before dispatching.';
  END IF;
  IF coalesce(cardinality(v_team.officer_ids), 0) < 2
     OR v_team.lead_officer_id IS NULL
     OR NOT (v_team.lead_officer_id = ANY(v_team.officer_ids))
     OR (SELECT count(*) FROM profiles p WHERE p.id = ANY(v_team.officer_ids)
      AND p.station_id = p_station_id AND p.agency_id = v_agency_id
      AND p.role = 'Field Officer' AND NOT p.account_disabled) <> cardinality(v_team.officer_ids)
     OR NOT EXISTS (SELECT 1 FROM agency_resources WHERE id = v_team.vehicle_id
      AND station_id = p_station_id AND lower(type) = 'vehicle' AND status IS DISTINCT FROM 'maintenance') THEN
    RAISE EXCEPTION 'pnp_patrol_unavailable: The saved crew or vehicle is unavailable. Review the patrol team.';
  END IF;

  PERFORM set_config('ireport.pnp_patrol_dispatch', p_incident_id::text, true);
  v_result := dispatch_incident_assignment(
    p_incident_id => p_incident_id, p_status => p_status, p_expected_updated_at => p_expected_updated_at,
    p_actor_id => p_actor_id, p_station_id => p_station_id, p_officer_ids => v_team.officer_ids,
    p_primary_officer_id => v_team.lead_officer_id, p_resource_ids => ARRAY[v_team.vehicle_id],
    p_notes => p_notes, p_agency_type => 'pnp'
  );
  PERFORM set_config('ireport.pnp_patrol_dispatch', v_previous_dispatch, true);
  UPDATE incident_station_assignments SET pnp_team_number = v_team.team_number
    WHERE incident_id = p_incident_id AND station_id = p_station_id AND role = 'lead';
  RETURN jsonb_set(v_result, '{assignment,pnp_team_number}', to_jsonb(v_team.team_number));
END;
$$;

-- Only the team lead sees a patrol-team incident in the Responder app.
CREATE FUNCTION public.is_nonlead_pnp_patrol_crew(p_incident_id uuid, p_station_id integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND a.station_id = p_station_id AND a.role = 'lead'
      AND a.pnp_team_number IS NOT NULL AND auth.uid() = ANY(a.assigned_officer_ids)
      AND auth.uid() IS DISTINCT FROM a.lead_officer_id
  );
$$;

CREATE POLICY pnp_patrol_assignment_lead_only ON public.incident_station_assignments
AS RESTRICTIVE FOR SELECT TO authenticated
USING (pnp_team_number IS NULL OR lead_officer_id = auth.uid()
  OR workflow_actor_is_station_dispatcher(station_id, auth.uid()));

CREATE POLICY pnp_patrol_incident_lead_only ON public.incidents
AS RESTRICTIVE FOR SELECT TO authenticated
USING (reporter_id = auth.uid() OR assigned_officer_id = auth.uid()
  OR NOT coalesce(auth.uid() = ANY(assigned_officer_ids), false)
  OR NOT is_nonlead_pnp_patrol_crew(id, assigned_station_id));

-- Team dispatches (BFP engine or PNP patrol team) notify only the lead.
CREATE OR REPLACE FUNCTION public.notify_officers_on_assignment()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_is_team_dispatch boolean;
  v_pending_team_dispatch boolean;
  v_recipients uuid[];
  v_officer_id uuid;
BEGIN
  v_pending_team_dispatch := (
    lower(NEW.agency_type) = 'bfp'
      AND coalesce(current_setting('ireport.bfp_engine_dispatch', true) = NEW.id::text, false)
  ) OR (
    lower(NEW.agency_type) = 'pnp'
      AND coalesce(current_setting('ireport.pnp_patrol_dispatch', true) = NEW.id::text, false)
  );
  v_is_team_dispatch := EXISTS (
    SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id = NEW.id AND a.station_id = NEW.assigned_station_id
      AND a.role = 'lead'
      AND ((lower(NEW.agency_type) = 'bfp' AND a.bfp_engine_number IS NOT NULL)
        OR (lower(NEW.agency_type) = 'pnp' AND a.pnp_team_number IS NOT NULL))
  );

  IF v_pending_team_dispatch OR v_is_team_dispatch THEN
    IF NEW.assigned_officer_id IS NULL OR (
      NEW.assigned_officer_ids IS NOT DISTINCT FROM OLD.assigned_officer_ids
      AND NEW.assigned_officer_id IS NOT DISTINCT FROM OLD.assigned_officer_id
      AND NEW.assigned_resource_ids IS NOT DISTINCT FROM OLD.assigned_resource_ids
      AND NOT (v_pending_team_dispatch AND NOT v_is_team_dispatch)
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

REVOKE EXECUTE ON FUNCTION public.require_pnp_patrol_station(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_pnp_patrol_teams(integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_pnp_patrol_team(integer, integer, integer, uuid[], uuid, integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.clear_pnp_patrol_team(integer, integer, integer, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dispatch_pnp_patrol_team(uuid, text, timestamptz, uuid, integer, integer, integer, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_nonlead_pnp_patrol_crew(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pnp_patrol_teams(integer, uuid),
  public.save_pnp_patrol_team(integer, integer, integer, uuid[], uuid, integer, uuid),
  public.clear_pnp_patrol_team(integer, integer, integer, uuid),
  public.dispatch_pnp_patrol_team(uuid, text, timestamptz, uuid, integer, integer, integer, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_nonlead_pnp_patrol_crew(uuid, integer) TO authenticated;

COMMIT;
