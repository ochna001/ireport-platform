BEGIN;

-- Routing reads capacity; only the existing manual dispatch workflow reserves
-- named responders and resources. Counts are a snapshot, not a reservation.
CREATE FUNCTION public.intake_station_capacity(p_station_id integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH holds AS (
  SELECT assigned_officer_ids,assigned_resource_ids FROM incident_station_assignments
  WHERE operational_released_at IS NULL AND status<>'released'
 ), legacy_holds AS (
  -- Older builds can have canonical assignments without a station-team row.
  -- A released team row takes precedence over its historical canonical IDs.
  SELECT i.assigned_officer_id,i.assigned_officer_ids,i.assigned_resource_ids FROM incidents i
  WHERE i.status IN ('assigned','in_progress','responding')
   AND NOT EXISTS(SELECT 1 FROM incident_station_assignments a
    WHERE a.incident_id=i.id AND a.station_id=i.assigned_station_id)
 )
 SELECT jsonb_build_object(
  'available_responders',(SELECT count(*) FROM profiles p JOIN agency_stations s ON s.id=p.station_id
   WHERE s.id=p_station_id AND p.agency_id=s.agency_id AND p.role='Field Officer'
    AND p.status IN ('available','on_duty')
    AND NOT EXISTS(SELECT 1 FROM holds h WHERE p.id=ANY(h.assigned_officer_ids))
    AND NOT EXISTS(SELECT 1 FROM legacy_holds h
     WHERE p.id=h.assigned_officer_id OR p.id=ANY(h.assigned_officer_ids))),
  'available_vehicles',(SELECT count(*) FROM agency_resources r
   WHERE r.station_id=p_station_id AND r.status='available' AND lower(r.type)='vehicle'
    AND NOT EXISTS(SELECT 1 FROM holds h WHERE r.id=ANY(h.assigned_resource_ids))
    AND NOT EXISTS(SELECT 1 FROM legacy_holds h WHERE r.id=ANY(h.assigned_resource_ids)))
 );
$$;
REVOKE ALL ON FUNCTION public.intake_station_capacity(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.intake_station_capacity(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.route_incident_intake(p_incident_id uuid,p_agency text,
 p_assessment_version integer DEFAULT NULL,p_basis jsonb DEFAULT '{}'::jsonb,p_required_capabilities text[] DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; station integer; prior jsonb; general integer;
 capacity jsonb; routing_basis jsonb; fallback text;
BEGIN
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 -- Availability never silently moves an existing station's responsibility.
 IF i.status NOT IN ('pending','ai_routing','received') OR i.assigned_station_id IS NOT NULL
  OR i.assigned_officer_id IS NOT NULL OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0 OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0
  OR EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.status IN ('accepted','assigned','in_progress'))
  OR (r.incident_id IS NOT NULL AND (r.state<>'main_dispatcher' OR coalesce(r.basis->>'source','')<>'agent_k')) THEN
  RETURN jsonb_build_object('changed',false,'reason','existing_responsibility');
 END IF;
 IF p_assessment_version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM incident_triage_assessments t
   WHERE t.incident_id=i.id AND t.is_current AND t.assessment_version=p_assessment_version
    AND (p_basis->>'input_snapshot_hash' IS NULL OR t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash'=p_basis->>'input_snapshot_hash')) THEN
  RETURN jsonb_build_object('changed',false,'reason','stale_assessment'); END IF;
 SELECT general_station_id INTO general FROM dispatch_review_settings WHERE id;
 IF p_agency IS NULL THEN
  -- A clarification/general-review desk does not require a field deployment.
  SELECT s.id INTO station FROM agency_stations s WHERE s.id=general AND s.intake_enabled
   AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
    AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available') IN ('available','on_duty'))
   AND (s.intake_radius_km IS NULL OR (i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180
    AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float)<=s.intake_radius_km));
 ELSIF lower(p_agency) IN ('bfp','pnp','mdrrmo') AND i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180 THEN
  SELECT s.id,c.capacity INTO station,capacity FROM agency_stations s JOIN agencies a ON a.id=s.agency_id
   CROSS JOIN LATERAL (SELECT intake_station_capacity(s.id) AS capacity) c
   WHERE lower(a.short_name)=lower(p_agency) AND s.intake_enabled
    AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND (s.intake_radius_km IS NULL OR calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float)<=s.intake_radius_km)
    AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
       AND p.role IN ('Desk Officer','Chief') AND coalesce(p.status,'available') IN ('available','on_duty'))
    AND NOT EXISTS(SELECT 1 FROM unnest(p_required_capabilities) capability WHERE NOT EXISTS(
       SELECT 1 FROM agency_capabilities ac WHERE ac.agency_id=s.agency_id AND ac.capability_code=capability))
    -- The inventory records vehicles, not certified equipment/crew capability.
    -- This is a minimum readiness check; a dispatcher confirms the actual team.
    AND (c.capacity->>'available_responders')::integer>0
    AND (c.capacity->>'available_vehicles')::integer>0
   ORDER BY calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float),s.id LIMIT 1;
 END IF;
 IF station IS NULL THEN
  fallback:=CASE WHEN p_agency IS NULL THEN 'General review is handled by Admin; no eligible designated desk.'
   WHEN lower(p_agency) NOT IN ('bfp','pnp','mdrrmo') THEN 'The response agency needs Admin review.'
   WHEN i.latitude IS NULL OR i.longitude IS NULL OR i.latitude NOT BETWEEN -90 AND 90 OR i.longitude NOT BETWEEN -180 AND 180
    THEN 'A valid incident location is needed to choose the nearest available station. Admin review is required.'
   ELSE 'No station in the required agency and coverage has available desk staff, a free field responder, a free vehicle, and the configured agency capabilities. Admin coordination is required.' END;
 END IF;
 routing_basis:=coalesce(p_basis,'{}'::jsonb)||jsonb_build_object('source','agent_k','workflow_mode','direct_routing',
  'agency',p_agency,'assessment_version',p_assessment_version,
  'routing_mode',CASE WHEN p_agency IS NULL THEN 'general_intake' ELSE 'agency_intake' END,
  'required_capabilities',p_required_capabilities,'fallback_reason',fallback,
  'capacity_policy',CASE WHEN p_agency IS NULL THEN 'general_review_desk' ELSE 'free_responder_and_vehicle_v1' END,
  'capacity_at_routing',capacity);
 -- Repeated identical fallback attempts do not create duplicate logs/alerts.
 IF r.incident_id IS NOT NULL AND station IS NULL AND r.basis=routing_basis THEN
  RETURN jsonb_build_object('changed',false,'reason','main_dispatcher_fallback'); END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 INSERT INTO incident_intake_routes(incident_id,owner_station_id,state,basis)
 VALUES(i.id,station,CASE WHEN station IS NULL THEN 'main_dispatcher' ELSE 'accepted' END,routing_basis)
 ON CONFLICT(incident_id) DO UPDATE SET owner_station_id=excluded.owner_station_id,target_station_id=NULL,state=excluded.state,accepted_at=NULL,
  basis=excluded.basis,revision=incident_intake_routes.revision+1,routed_at=now(),updated_at=now();
 PERFORM intake_record_change(i.id,'automatically_routed',NULL,prior,NULL);
 RETURN jsonb_build_object('changed',true,'station_id',station,'capacity',capacity);
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
