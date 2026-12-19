BEGIN;

-- A review desk is an inbox owner, never an automatic field assignment.
CREATE TABLE public.dispatch_review_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 general_station_id integer REFERENCES public.agency_stations(id) ON DELETE SET NULL,
 acknowledgment_minutes integer NOT NULL DEFAULT 5 CHECK(acknowledgment_minutes BETWEEN 1 AND 120)
);
INSERT INTO public.dispatch_review_settings(id) VALUES(true);
ALTER TABLE public.dispatch_review_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dispatch_review_settings FROM anon,authenticated;
GRANT ALL ON public.dispatch_review_settings TO service_role;
ALTER TABLE public.agency_stations ADD COLUMN intake_radius_km numeric CHECK(intake_radius_km > 0 AND intake_radius_km <= 500);

CREATE FUNCTION public.get_dispatch_review_settings(p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role IN ('Admin','Chief','Desk Officer')) THEN
  RAISE EXCEPTION 'A dispatcher is required' USING ERRCODE='42501'; END IF;
 RETURN (SELECT to_jsonb(s)-'id' FROM dispatch_review_settings s WHERE id);
END $$;

CREATE FUNCTION public.save_dispatch_review_settings(p_actor_id uuid,p_general_station_id integer,p_acknowledgment_minutes integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Main dispatcher required' USING ERRCODE='42501'; END IF;
 IF p_general_station_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM agency_stations s
   WHERE s.id=p_general_station_id AND s.intake_enabled AND EXISTS(SELECT 1 FROM profiles p
    WHERE p.station_id=s.id AND p.agency_id=s.agency_id AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available') IN ('available','on_duty'))) THEN
  RAISE EXCEPTION 'Choose an enabled station with a configured desk account'; END IF;
 UPDATE dispatch_review_settings SET general_station_id=p_general_station_id,acknowledgment_minutes=p_acknowledgment_minutes WHERE id;
 RETURN get_dispatch_review_settings(p_actor_id);
END $$;

CREATE OR REPLACE FUNCTION public.route_incident_intake(p_incident_id uuid,p_agency text,
 p_assessment_version integer DEFAULT NULL,p_basis jsonb DEFAULT '{}'::jsonb,p_required_capabilities text[] DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; station integer; prior jsonb; general integer;
BEGIN
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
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
  -- An unclear agency is not permission to select an arbitrary specialist desk.
  SELECT s.id INTO station FROM agency_stations s WHERE s.id=general AND s.intake_enabled
   AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
    AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available') IN ('available','on_duty'))
   AND (s.intake_radius_km IS NULL OR (i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180
    AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float)<=s.intake_radius_km));
 ELSIF lower(p_agency) IN ('bfp','pnp','mdrrmo') AND i.latitude BETWEEN -90 AND 90 AND i.longitude BETWEEN -180 AND 180 THEN
  SELECT s.id INTO station FROM agency_stations s JOIN agencies a ON a.id=s.agency_id
   WHERE lower(a.short_name)=lower(p_agency) AND s.intake_enabled
    AND s.latitude BETWEEN -90 AND 90 AND s.longitude BETWEEN -180 AND 180
    AND (s.intake_radius_km IS NULL OR calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float)<=s.intake_radius_km)
    AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
       AND p.role IN ('Desk Officer','Chief') AND coalesce(p.status,'available') IN ('available','on_duty'))
    AND NOT EXISTS(SELECT 1 FROM unnest(p_required_capabilities) c WHERE NOT EXISTS(
       SELECT 1 FROM agency_capabilities ac WHERE ac.agency_id=s.agency_id AND ac.capability_code=c))
   ORDER BY calculate_distance(i.latitude::float,i.longitude::float,s.latitude::float,s.longitude::float),s.id LIMIT 1;
 END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 IF r.incident_id IS NOT NULL AND station IS NULL THEN RETURN jsonb_build_object('changed',false,'reason','main_dispatcher_fallback'); END IF;
 INSERT INTO incident_intake_routes(incident_id,target_station_id,state,basis)
 VALUES(i.id,station,CASE WHEN station IS NULL THEN 'main_dispatcher' ELSE 'awaiting_acceptance' END,
  p_basis||jsonb_build_object('source','agent_k','agency',p_agency,'assessment_version',p_assessment_version,
   'routing_mode',CASE WHEN p_agency IS NULL THEN 'general_intake' ELSE 'agency_intake' END,
   'required_capabilities',p_required_capabilities,'fallback_reason',CASE WHEN station IS NULL THEN
    CASE WHEN p_agency IS NULL THEN 'General review is handled by the main dispatcher; no eligible designated desk.'
    ELSE 'No enabled desk within configured coverage with the required agency and capabilities.' END END))
 ON CONFLICT(incident_id) DO UPDATE SET target_station_id=excluded.target_station_id,state=excluded.state,
  basis=excluded.basis,revision=incident_intake_routes.revision+1,routed_at=now(),updated_at=now();
 PERFORM intake_record_change(i.id,'automatically_routed',NULL,prior,NULL);
 RETURN jsonb_build_object('changed',true,'station_id',station);
END $$;

-- The existing dispatch routine still validates people, resources and status.
-- Any failure rolls back the acknowledgment and its audit records as well.
CREATE FUNCTION public.review_and_dispatch_incident(
 p_incident_id uuid,p_status text,p_expected_updated_at timestamptz,p_actor_id uuid,
 p_station_id integer DEFAULT NULL,p_officer_ids uuid[] DEFAULT NULL,p_primary_officer_id uuid DEFAULT NULL,
 p_resource_ids integer[] DEFAULT NULL,p_notes text DEFAULT NULL,p_casualties_category text DEFAULT NULL,
 p_casualties_count integer DEFAULT NULL,p_release_assignments boolean DEFAULT false,
 p_transfer_lead boolean DEFAULT false,p_agency_type text DEFAULT NULL,p_intake_revision integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; stamp timestamptz;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF p_expected_updated_at IS NULL OR i.updated_at IS DISTINCT FROM p_expected_updated_at THEN
  RAISE EXCEPTION 'incident_revision_conflict: Refresh this incident before dispatching' USING ERRCODE='40001'; END IF;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 IF coalesce(r.revision,0) IS DISTINCT FROM p_intake_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the receiving desk before dispatching' USING ERRCODE='40001'; END IF;
 IF p_status<>'assigned' OR p_station_id IS NULL OR cardinality(coalesce(p_officer_ids,'{}'))=0 THEN
  RAISE EXCEPTION 'responder_required: Select a station and named responders'; END IF;
 IF r.incident_id IS NULL OR r.state='main_dispatcher' THEN
  IF NOT intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Main dispatcher required' USING ERRCODE='42501'; END IF;
  PERFORM manage_incident_intake(i.id,'route',coalesce(r.revision,0),p_actor_id,p_station_id,p_notes);
  SELECT * INTO STRICT r FROM incident_intake_routes WHERE incident_id=i.id;
 ELSIF r.state NOT IN ('awaiting_acceptance','transfer_pending') OR r.target_station_id IS DISTINCT FROM p_station_id THEN
  RAISE EXCEPTION 'The selected station must be the receiving review desk'; END IF;
 PERFORM manage_incident_intake(i.id,'accept',r.revision,p_actor_id,NULL,p_notes);
 SELECT updated_at INTO stamp FROM incidents WHERE id=i.id;
 RETURN dispatch_incident_assignment(i.id,p_status,stamp,p_actor_id,p_station_id,p_officer_ids,
  p_primary_officer_id,p_resource_ids,p_notes,p_casualties_category,p_casualties_count,
  p_release_assignments,p_transfer_lead,p_agency_type);
END $$;

CREATE FUNCTION public.get_dispatch_review_queue(p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role IN ('Admin','Chief','Desk Officer')) THEN
  RAISE EXCEPTION 'A dispatcher is required' USING ERRCODE='42501'; END IF;
 WITH waiting AS (
  SELECT i.id,i.incident_reference AS reference,s.name AS desk,
   coalesce(r.state,'main_dispatcher') AS state,
   coalesce(r.updated_at,i.created_at) AS waiting_since,
   coalesce(r.updated_at,i.created_at)+make_interval(mins=>cfg.acknowledgment_minutes) AS due_at
  FROM incidents i LEFT JOIN incident_intake_routes r ON r.incident_id=i.id
  LEFT JOIN agency_stations s ON s.id=r.target_station_id CROSS JOIN dispatch_review_settings cfg
  WHERE i.status IN ('pending','received','ai_routing') AND i.assigned_station_id IS NULL
   AND i.assigned_officer_id IS NULL AND cardinality(coalesce(i.assigned_officer_ids,'{}'))=0
   AND (r.incident_id IS NULL OR r.state IN ('awaiting_acceptance','transfer_pending','main_dispatcher'))
   AND (intake_actor_is_main(p_actor_id) OR workflow_actor_is_station_dispatcher(r.target_station_id,p_actor_id))
 ) SELECT jsonb_build_object('total',count(*),'overdue',count(*) FILTER(WHERE due_at<=now()),
  'items',coalesce((SELECT jsonb_agg(to_jsonb(first_rows)) FROM
   (SELECT *,due_at<=now() AS overdue FROM waiting ORDER BY due_at,id LIMIT 5) first_rows),'[]'::jsonb)) INTO result FROM waiting;
 RETURN result;
END $$;

CREATE FUNCTION public.escalate_unacknowledged_reports() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE inserted integer;
BEGIN
 INSERT INTO notifications(recipient_id,incident_id,title,body,event_key,is_read,created_at)
 SELECT p.id,i.id,'Review overdue',
  'A report is still awaiting desk acknowledgment. Main dispatcher follow-up is required.',
  'review-overdue:'||i.id||':'||coalesce(r.revision,0)||':'||p.id,false,now()
 FROM incidents i LEFT JOIN incident_intake_routes r ON r.incident_id=i.id
 CROSS JOIN dispatch_review_settings cfg CROSS JOIN profiles p
 WHERE intake_actor_is_main(p.id) AND i.status IN ('pending','received','ai_routing')
  AND i.assigned_station_id IS NULL AND i.assigned_officer_id IS NULL
  AND cardinality(coalesce(i.assigned_officer_ids,'{}'))=0
  AND (r.incident_id IS NULL OR r.state IN ('awaiting_acceptance','transfer_pending','main_dispatcher'))
  AND coalesce(r.updated_at,i.created_at)+make_interval(mins=>cfg.acknowledgment_minutes)<=now()
 ON CONFLICT(event_key) WHERE event_key IS NOT NULL DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted;
END $$;

REVOKE ALL ON FUNCTION public.get_dispatch_review_settings(uuid),public.save_dispatch_review_settings(uuid,integer,integer),
 public.get_dispatch_review_queue(uuid),public.review_and_dispatch_incident(uuid,text,timestamptz,uuid,integer,uuid[],uuid,integer[],text,text,integer,boolean,boolean,text,integer)
 FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_dispatch_review_settings(uuid),public.save_dispatch_review_settings(uuid,integer,integer),
 public.get_dispatch_review_queue(uuid),public.review_and_dispatch_incident(uuid,text,timestamptz,uuid,integer,uuid[],uuid,integer[],text,text,integer,boolean,boolean,text,integer)
 TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.escalate_unacknowledged_reports() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.escalate_unacknowledged_reports() TO service_role;
SELECT cron.schedule('dispatch-review-escalation','* * * * *','SELECT public.escalate_unacknowledged_reports()');
NOTIFY pgrst,'reload schema';
COMMIT;
