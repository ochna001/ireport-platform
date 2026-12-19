-- Bug 1 fix (incident-lifecycle-consistency): single authoritative station assignment
--
-- Wraps the existing find_nearest_station(lat, lon, agency_id) RPC + write into one
-- Postgres function so every call site (mobile online submit, mobile offline replay,
-- admin auto-assign-on-status-change) defers to the same DB-side logic instead of each
-- reimplementing its own RPC-then-update pair (or, in the admin app's case, its own
-- inline haversine calculation).
--
-- This migration is purely additive (new function only) — it does not alter any table,
-- column, constraint, or existing function, so it is safe to deploy before any client
-- code changes (migration order step (c) in design.md).
--
-- Behavior:
--   1. Reads the incident's agency_type, latitude, longitude, and current assigned_station_id.
--   2. If assigned_station_id IS NOT NULL, returns immediately without modification
--      (no overwrite of an existing assignment — Property 1 / Property 2 in design.md).
--   3. Otherwise resolves the agency id from agency_type (case-insensitive match against
--      agencies.short_name, mirroring the client's existing `.ilike('short_name', agency)`
--      lookup), calls the existing find_nearest_station RPC, and if a station is found,
--      writes assigned_station_id and sets status = 'assigned'.
--   4. Returns the resulting station id (existing or newly computed) so callers can use it
--      without a second round-trip.

CREATE OR REPLACE FUNCTION public.assign_station_if_unset(incident_id uuid)
RETURNS INTEGER AS $$
DECLARE
    v_agency_type TEXT;
    v_latitude FLOAT;
    v_longitude FLOAT;
    v_assigned_station_id INTEGER;
    v_agency_id INTEGER;
    v_station RECORD;
BEGIN
    -- 1. Read the incident's current assignment-relevant fields
    -- (table qualified below to disambiguate from the incident_id parameter)
    SELECT public.incidents.agency_type, public.incidents.latitude::FLOAT,
           public.incidents.longitude::FLOAT, public.incidents.assigned_station_id
    INTO v_agency_type, v_latitude, v_longitude, v_assigned_station_id
    FROM public.incidents
    WHERE public.incidents.id = incident_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- 2. Already assigned — do not overwrite, return existing value as-is
    IF v_assigned_station_id IS NOT NULL THEN
        RETURN v_assigned_station_id;
    END IF;

    -- Need coordinates and an agency to resolve a station
    IF v_agency_type IS NULL OR v_latitude IS NULL OR v_longitude IS NULL THEN
        RETURN v_assigned_station_id;
    END IF;

    SELECT id INTO v_agency_id
    FROM public.agencies
    WHERE short_name ILIKE v_agency_type
    LIMIT 1;

    IF v_agency_id IS NULL THEN
        RETURN v_assigned_station_id;
    END IF;

    -- 3. Defer to the single authoritative nearest-station lookup
    SELECT station_id, station_name, distance_km INTO v_station
    FROM public.find_nearest_station(v_latitude, v_longitude, v_agency_id)
    LIMIT 1;

    IF v_station.station_id IS NULL THEN
        RETURN v_assigned_station_id;
    END IF;

    UPDATE public.incidents
    SET assigned_station_id = v_station.station_id,
        status = 'assigned'
    WHERE public.incidents.id = incident_id
      AND public.incidents.assigned_station_id IS NULL; -- guard against a concurrent assignment

    -- 4. Return the resulting station id (re-read in case the guarded UPDATE lost a race)
    SELECT public.incidents.assigned_station_id INTO v_assigned_station_id
    FROM public.incidents
    WHERE public.incidents.id = incident_id;

    RETURN v_assigned_station_id;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION public.assign_station_if_unset(uuid) IS
    'Single authoritative station auto-assignment: no-op if assigned_station_id is already set, otherwise calls find_nearest_station and writes the result. Returns the resulting (existing or newly assigned) station id.';
