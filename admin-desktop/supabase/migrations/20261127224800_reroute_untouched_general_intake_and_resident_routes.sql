-- 1. Allow Agent K reassessment to re-route an untouched automatic general_intake report
--    (e.g., unclear photo initially caught by MDRRMO Daet) when the resident adds details
--    identifying a specific agency (BFP / PNP / MDRRMO), while never moving a report once
--    a human dispatcher claims, transfers, or assigns it.
-- 2. Add get_my_incident_intakes(uuid[]) so the Resident app Updates list can show the
--    receiving station/desk in one batch call without N+1 RPC requests.

CREATE OR REPLACE FUNCTION public.route_incident_intake(
  p_incident_id uuid,
  p_agency text,
  p_assessment_version integer DEFAULT NULL::integer,
  p_basis jsonb DEFAULT '{}'::jsonb,
  p_required_capabilities text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  i incidents%ROWTYPE;
  r incident_intake_routes%ROWTYPE;
  station integer;
  prior jsonb;
  general integer;
  capacity jsonb;
  routing_basis jsonb;
  fallback text;
BEGIN
  SELECT * INTO STRICT i FROM incidents WHERE id = p_incident_id FOR UPDATE;
  SELECT * INTO r FROM incident_intake_routes WHERE incident_id = i.id FOR UPDATE;

  -- Availability never silently moves an existing station's responsibility.
  -- Exception: an untouched automatic Agent K fallback (main_dispatcher or general_intake)
  -- may be re-routed once Agent K identifies a concrete response agency from added details.
  IF i.status NOT IN ('pending','ai_routing','received')
    OR i.assigned_station_id IS NOT NULL
    OR i.assigned_officer_id IS NOT NULL
    OR cardinality(coalesce(i.assigned_officer_ids,'{}')) > 0
    OR cardinality(coalesce(i.assigned_resource_ids,'{}')) > 0
    OR EXISTS(
      SELECT 1 FROM incident_station_assignments a
      WHERE a.incident_id = i.id AND a.status IN ('accepted','assigned','in_progress')
    )
    OR (
      r.incident_id IS NOT NULL
      AND NOT (
        coalesce(r.basis->>'source','') = 'agent_k'
        AND (
          r.state = 'main_dispatcher'
          OR (
            r.state = 'accepted'
            AND r.accepted_at IS NULL
            AND coalesce(r.basis->>'routing_mode','') = 'general_intake'
            AND p_agency IS NOT NULL
          )
        )
      )
    )
  THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'existing_responsibility');
  END IF;

  IF p_assessment_version IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM incident_triage_assessments t
    WHERE t.incident_id = i.id
      AND t.is_current
      AND t.assessment_version = p_assessment_version
      AND (
        coalesce(p_basis->>'agency_selection','') <> 'configured_capabilities'
        OR (
          coalesce(t.evidence->>'agent_k_response_requirements_stale','false') <> 'true'
          AND t.evidence->'agent_k_assessment'->'response_requirements'->>'rules_version' = p_basis->>'rules_version'
        )
      )
      AND (
        p_basis->>'input_snapshot_hash' IS NULL
        OR t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash' = p_basis->>'input_snapshot_hash'
      )
  ) THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'stale_assessment');
  END IF;

  SELECT general_station_id INTO general FROM dispatch_review_settings WHERE id;

  IF p_agency IS NULL THEN
    -- A clarification/general-review desk does not require a field deployment.
    SELECT s.id INTO station
    FROM agency_stations s
    WHERE s.id = general
      AND s.intake_enabled
      AND EXISTS(
        SELECT 1 FROM profiles p
        WHERE p.station_id = s.id
          AND p.agency_id = s.agency_id
          AND p.role IN ('Chief','Desk Officer')
          AND coalesce(p.status,'available') IN ('available','on_duty')
      )
      AND (
        s.intake_radius_km IS NULL
        OR (
          i.latitude BETWEEN -90 AND 90
          AND i.longitude BETWEEN -180 AND 180
          AND s.latitude BETWEEN -90 AND 90
          AND s.longitude BETWEEN -180 AND 180
          AND calculate_distance(i.latitude::float, i.longitude::float, s.latitude::float, s.longitude::float) <= s.intake_radius_km
        )
      );
  ELSIF workflow_registered_agency(p_agency) AND i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180 THEN
    SELECT s.id, c.capacity INTO station, capacity
    FROM agency_stations s
    JOIN agencies a ON a.id = s.agency_id
    CROSS JOIN LATERAL (SELECT intake_station_capacity(s.id) AS capacity) c
    WHERE (
      lower(a.short_name) = lower(p_agency)
      OR (
        p_basis->>'agency_selection' = 'configured_capabilities'
        AND cardinality(p_required_capabilities) > 0
        AND p_assessment_version IS NOT NULL
        AND nullif(p_basis->>'input_snapshot_hash','') IS NOT NULL
        AND nullif(p_basis->>'rules_version','') IS NOT NULL
      )
    )
      AND a.auto_routing_enabled
      AND a.routing_role IN ('primary','both')
      AND s.intake_enabled
      AND s.latitude BETWEEN -90 AND 90
      AND s.longitude BETWEEN -180 AND 180
      AND (
        s.intake_radius_km IS NULL
        OR calculate_distance(i.latitude::float, i.longitude::float, s.latitude::float, s.longitude::float) <= s.intake_radius_km
      )
      AND EXISTS(
        SELECT 1 FROM profiles p
        WHERE p.station_id = s.id
          AND p.agency_id = s.agency_id
          AND p.role IN ('Desk Officer','Chief')
          AND coalesce(p.status,'available') IN ('available','on_duty')
      )
      AND NOT EXISTS(
        SELECT 1 FROM unnest(p_required_capabilities) capability
        WHERE NOT EXISTS(
          SELECT 1 FROM agency_capabilities ac
          WHERE ac.agency_id = s.agency_id AND ac.capability_code = capability
        )
      )
      -- The inventory records vehicles, not certified equipment/crew capability.
      -- This is a minimum readiness check; a dispatcher confirms the actual team.
      AND (c.capacity->>'available_responders')::integer > 0
      AND (c.capacity->>'available_vehicles')::integer > 0
    ORDER BY calculate_distance(i.latitude::float, i.longitude::float, s.latitude::float, s.longitude::float), s.id
    LIMIT 1;
  END IF;

  IF station IS NULL THEN
    fallback := CASE
      WHEN p_agency IS NULL THEN 'General review is handled by Admin; no eligible designated desk.'
      WHEN NOT workflow_registered_agency(p_agency) THEN 'The response agency needs Admin review.'
      WHEN i.latitude IS NULL OR i.longitude IS NULL OR i.latitude NOT BETWEEN -90 AND 90 OR i.longitude NOT BETWEEN -180 AND 180
        THEN 'A valid incident location is needed to choose the nearest available station. Admin review is required.'
      ELSE 'No station in the required agency and coverage has available desk staff, a free field responder, a free vehicle, and the configured agency capabilities. Admin coordination is required.'
    END;
  END IF;

  routing_basis := coalesce(p_basis,'{}'::jsonb) || jsonb_build_object(
    'source', 'agent_k',
    'workflow_mode', 'direct_routing',
    'agency', coalesce((SELECT lower(a.short_name) FROM agencies a JOIN agency_stations s ON s.agency_id = a.id WHERE s.id = station), p_agency),
    'suggested_agency', p_agency,
    'assessment_version', p_assessment_version,
    'routing_mode', CASE WHEN p_agency IS NULL THEN 'general_intake' ELSE 'agency_intake' END,
    'required_capabilities', p_required_capabilities,
    'fallback_reason', fallback,
    'capacity_policy', CASE WHEN p_agency IS NULL THEN 'general_review_desk' ELSE 'free_responder_and_vehicle_v1' END,
    'capacity_at_routing', capacity
  );

  -- Repeated identical fallback attempts do not create duplicate logs/alerts.
  IF r.incident_id IS NOT NULL AND station IS NULL AND r.basis = routing_basis THEN
    RETURN jsonb_build_object('changed', false, 'reason', 'main_dispatcher_fallback');
  END IF;

  prior := CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;

  INSERT INTO incident_intake_routes(incident_id, owner_station_id, state, basis)
  VALUES(i.id, station, CASE WHEN station IS NULL THEN 'main_dispatcher' ELSE 'accepted' END, routing_basis)
  ON CONFLICT(incident_id) DO UPDATE SET
    owner_station_id = excluded.owner_station_id,
    target_station_id = NULL,
    state = excluded.state,
    accepted_at = NULL,
    basis = excluded.basis,
    revision = incident_intake_routes.revision + 1,
    routed_at = now(),
    updated_at = now();

  PERFORM intake_record_change(i.id, 'automatically_routed', NULL, prior, NULL);
  RETURN jsonb_build_object('changed', true, 'station_id', station, 'capacity', capacity);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_my_incident_intakes(p_incident_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'incident_id', i.id,
        'state', r.state,
        'assigned_station', CASE
          WHEN assigned_s.id IS NOT NULL THEN jsonb_build_object('id', assigned_s.id, 'name', assigned_s.name, 'agency', lower(assigned_a.short_name))
          ELSE NULL
        END,
        'owner_station', CASE
          WHEN owner_s.id IS NOT NULL THEN jsonb_build_object('id', owner_s.id, 'name', owner_s.name, 'agency', lower(owner_a.short_name))
          ELSE NULL
        END,
        'target_station', CASE
          WHEN target_s.id IS NOT NULL THEN jsonb_build_object('id', target_s.id, 'name', target_s.name, 'agency', lower(target_a.short_name))
          ELSE NULL
        END
      )
    ),
    '[]'::jsonb
  )
  FROM public.incidents i
  LEFT JOIN public.incident_intake_routes r ON r.incident_id = i.id
  LEFT JOIN public.agency_stations assigned_s ON assigned_s.id = i.assigned_station_id
  LEFT JOIN public.agencies assigned_a ON assigned_a.id = assigned_s.agency_id
  LEFT JOIN public.agency_stations owner_s ON owner_s.id = r.owner_station_id
  LEFT JOIN public.agencies owner_a ON owner_a.id = owner_s.agency_id
  LEFT JOIN public.agency_stations target_s ON target_s.id = r.target_station_id
  LEFT JOIN public.agencies target_a ON target_a.id = target_s.agency_id
  WHERE i.id = ANY(p_incident_ids)
    AND i.reporter_id = auth.uid();
$function$;

GRANT EXECUTE ON FUNCTION public.get_my_incident_intakes(uuid[]) TO authenticated;
