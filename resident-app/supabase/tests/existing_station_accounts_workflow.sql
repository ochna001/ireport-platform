-- Live integration check using existing PNP/BFP station profiles, never PIN Admin.
-- JWT identity is set at the SQL boundary; this does not prove password login or UI rendering.
-- All fixture writes and temporary trigger changes are rolled back.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.incidents DISABLE TRIGGER "Trigger AI Triage";
ALTER TABLE public.notifications DISABLE TRIGGER notify_push_on_insert;

CREATE FUNCTION pg_temp.station_assert(p_ok boolean, p_message text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Station workflow: %', p_message; END IF;
END;
$$;

DO $$
DECLARE
  v_primary_dispatcher uuid := '31bd50f5-c939-4d50-83f7-cc2e6c2510bc';
  v_receiving_dispatcher uuid := '66b76289-4fc3-4f23-b9d4-63504e449f54';
  v_primary_officer uuid := '009f733f-8b06-4f13-a7fe-fea059f73414';
  v_support_officer uuid := '9acc4ee4-7916-4e34-91ea-703df2417c4d';
  v_incident uuid := gen_random_uuid();
  v_expected timestamptz;
  v_request bigint;
  v_result jsonb;
  v_primary_before jsonb;
  v_compat_before jsonb;
  v_count integer;
BEGIN
  PERFORM pg_temp.station_assert((SELECT count(*)=2 FROM public.profiles
    WHERE id IN (v_primary_dispatcher,v_receiving_dispatcher) AND role='Desk Officer'
      AND email IS DISTINCT FROM 'pin-admin@system.ireport.local'), 'ordinary station dispatchers');
  PERFORM pg_temp.station_assert((SELECT station_id=6 AND agency_id=4 FROM public.profiles WHERE id=v_primary_dispatcher)
    AND (SELECT station_id=5 AND agency_id=5 FROM public.profiles WHERE id=v_receiving_dispatcher), 'expected station identities');
  PERFORM pg_temp.station_assert((SELECT station_id=6 AND role='Field Officer' AND status='available' FROM public.profiles WHERE id=v_primary_officer)
    AND (SELECT station_id=5 AND role='Field Officer' AND status='available' FROM public.profiles WHERE id=v_support_officer), 'officers available at own stations');
  INSERT INTO public.incidents(id,agency_type,reporter_name,reporter_age,description,latitude,longitude,
    location_address,status,ai_status,reference_year,reference_number)
  VALUES(v_incident,'pnp','Station verification fixture',30,'Rollback integration check',14.112,122.955,
    'Daet','pending','completed',9999,90101);
  SELECT updated_at INTO v_expected FROM public.incidents WHERE id=v_incident;
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub',v_primary_dispatcher::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.dispatch_incident_assignment(v_incident,'assigned',v_expected,v_primary_dispatcher,
    6,ARRAY[v_primary_officer],v_primary_officer,ARRAY[]::integer[],p_agency_type=>'pnp');
  SELECT to_jsonb(a) INTO v_primary_before FROM public.incident_station_assignments a
    WHERE a.incident_id=v_incident AND a.station_id=6;
  SELECT jsonb_build_object('station',assigned_station_id,'officer',assigned_officer_id,
    'officers',assigned_officer_ids,'resources',assigned_resource_ids,'agency',agency_type)
    INTO v_compat_before FROM public.incidents WHERE id=v_incident;
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert(v_primary_before->>'role'='lead'
    AND v_primary_before->'assigned_officer_ids'=to_jsonb(ARRAY[v_primary_officer]), 'PNP dispatcher assigns own officer');

  PERFORM set_config('request.jwt.claim.sub',v_primary_officer::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  -- The same two-stage assignment -> incidents path used by Responder repositories.
  SELECT count(*) INTO v_count FROM public.incidents i
    WHERE i.id=v_incident AND i.status IN ('assigned','in_progress','resolved') AND i.id IN (
      SELECT a.incident_id FROM public.incident_station_assignments a
      WHERE a.assigned_officer_ids @> ARRAY[v_primary_officer]
        AND a.status IN ('accepted','assigned','in_progress','completed'));
  v_result := public.request_incident_assistance(v_incident,NULL,v_incident::text || ':station-verification','{}');
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert(v_count=1, 'primary officer sees incident through Responder queries');
  v_request := (v_result->>'id')::bigint;
  PERFORM set_config('request.jwt.claim.sub',v_primary_dispatcher::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public.route_backup_request(v_request,5,v_primary_dispatcher);
  EXECUTE 'RESET ROLE';

  PERFORM set_config('request.jwt.claim.sub',v_receiving_dispatcher::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_count FROM public.incidents WHERE id=v_incident;
  PERFORM public.respond_to_backup_request(v_request,'accepted',5,v_receiving_dispatcher);
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert(v_count=1, 'receiving dispatcher discovers routed incident');
  PERFORM pg_temp.station_assert(NOT EXISTS(SELECT 1 FROM public.incident_station_assignments
    WHERE incident_id=v_incident AND station_id=5), 'acceptance precedes personnel dispatch');
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.dispatch_backup_request(v_request,5,ARRAY[v_primary_officer],ARRAY[]::integer[],v_receiving_dispatcher);
    RAISE EXCEPTION 'Expected cross-station officer rejection';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'officer_unavailable:%' THEN RAISE; END IF;
  END;
  PERFORM public.dispatch_backup_request(v_request,5,ARRAY[v_support_officer],ARRAY[]::integer[],v_receiving_dispatcher);
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert((SELECT role='supporting' AND assigned_officer_ids=ARRAY[v_support_officer]
    FROM public.incident_station_assignments WHERE incident_id=v_incident AND station_id=5), 'BFP dispatcher assigns own officer');
  PERFORM pg_temp.station_assert((SELECT to_jsonb(a)=v_primary_before FROM public.incident_station_assignments a
    WHERE a.incident_id=v_incident AND a.station_id=6), 'support dispatch preserves complete primary assignment');
  PERFORM pg_temp.station_assert((SELECT jsonb_build_object('station',assigned_station_id,'officer',assigned_officer_id,
    'officers',assigned_officer_ids,'resources',assigned_resource_ids,'agency',agency_type)=v_compat_before
    FROM public.incidents WHERE id=v_incident), 'support dispatch preserves primary compatibility fields');

  PERFORM set_config('request.jwt.claim.sub',v_support_officer::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_count FROM public.incidents i
    WHERE i.id=v_incident AND i.status IN ('assigned','in_progress','resolved') AND i.id IN (
      SELECT a.incident_id FROM public.incident_station_assignments a
      WHERE a.assigned_officer_ids @> ARRAY[v_support_officer]
        AND a.status IN ('accepted','assigned','in_progress','completed'));
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert(v_count=1, 'support officer sees PNP incident through Responder queries');
  PERFORM set_config('request.jwt.claim.sub',v_primary_officer::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_count FROM public.incidents i
    WHERE i.id=v_incident AND i.id IN (SELECT a.incident_id FROM public.incident_station_assignments a
      WHERE a.assigned_officer_ids @> ARRAY[v_primary_officer]
        AND a.status IN ('accepted','assigned','in_progress','completed'));
  EXECUTE 'RESET ROLE';
  PERFORM pg_temp.station_assert(v_count=1, 'primary officer still sees incident after support dispatch');
END;
$$;
ROLLBACK;
SELECT 'Existing PNP/BFP station identity integration passed; authenticated app sign-in remains unverified' AS result;
