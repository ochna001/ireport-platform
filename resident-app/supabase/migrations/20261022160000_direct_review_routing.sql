BEGIN;
-- Direct routing, with legacy state strings and RPC signatures preserved.
CREATE OR REPLACE FUNCTION public.manage_incident_intake(p_incident_id uuid,p_action text,p_expected_revision integer,
 p_actor_id uuid,p_target_station_id integer DEFAULT NULL,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE; prior jsonb; is_main boolean; is_owner boolean; destination integer;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 is_main:=intake_actor_is_main(p_actor_id);
 is_owner:=workflow_actor_is_station_dispatcher(coalesce(r.owner_station_id,r.target_station_id),p_actor_id);
 IF coalesce(r.revision,0) IS DISTINCT FROM p_expected_revision THEN
  RAISE EXCEPTION 'intake_revision_conflict: Refresh the routing before saving' USING ERRCODE='40001'; END IF;
 IF NOT is_main AND NOT is_owner THEN RAISE EXCEPTION 'The responsible station or Admin is required' USING ERRCODE='42501'; END IF;
 IF p_action IN ('accept','override_accept','cancel_transfer') THEN
  RETURN jsonb_build_object('success',true,'acceptance_required',false,'revision',r.revision); END IF;
 IF i.status IN ('resolved','closed','rejected','cancelled') THEN RAISE EXCEPTION 'Incident routing is closed'; END IF;
 IF i.assigned_station_id IS NOT NULL OR i.status IN ('assigned','in_progress','responding')
  OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0 OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0 THEN
  RAISE EXCEPTION 'Use operational lead transfer or collaboration after dispatch'; END IF;
 IF p_action NOT IN ('route','decline') THEN RAISE EXCEPTION 'Unsupported routing action'; END IF;
 destination:=CASE WHEN p_action='decline' THEN NULL ELSE p_target_station_id END;
 IF NOT is_main AND nullif(btrim(p_notes),'') IS NULL THEN RAISE EXCEPTION 'Explain the routing change'; END IF;
 IF destination IS NOT NULL AND NOT EXISTS(SELECT 1 FROM agency_stations s WHERE s.id=destination AND s.intake_enabled
  AND EXISTS(SELECT 1 FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id
   AND p.role IN ('Chief','Desk Officer') AND coalesce(p.status,'available') IN ('available','on_duty'))) THEN
  RAISE EXCEPTION 'Choose an enabled station with available station staff'; END IF;
 IF destination IS NOT DISTINCT FROM r.owner_station_id AND r.incident_id IS NOT NULL THEN
  RETURN jsonb_build_object('success',true,'acceptance_required',false,'revision',r.revision); END IF;
 prior:=CASE WHEN r.incident_id IS NOT NULL THEN to_jsonb(r) END;
 INSERT INTO incident_intake_routes(incident_id,owner_station_id,target_station_id,state,accepted_at,basis)
 VALUES(i.id,destination,NULL,CASE WHEN destination IS NULL THEN 'main_dispatcher' ELSE 'accepted' END,NULL,
  jsonb_build_object('source','dispatcher','workflow_mode','direct_routing','routed_by',p_actor_id))
 ON CONFLICT(incident_id) DO UPDATE SET owner_station_id=excluded.owner_station_id,target_station_id=NULL,state=excluded.state,
  accepted_at=NULL,basis=excluded.basis,revision=incident_intake_routes.revision+1,routed_at=now(),updated_at=now();
 PERFORM intake_record_change(i.id,'directly_routed',p_actor_id,prior,p_notes);
 RETURN jsonb_build_object('success',true,'acceptance_required',false);
END $$;

DO $$ DECLARE definition text; original text; BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='route_incident_intake';
 original:=definition;
 definition:=replace(definition,'INSERT INTO incident_intake_routes(incident_id,target_station_id,state,basis)',
  'INSERT INTO incident_intake_routes(incident_id,owner_station_id,state,basis)');
 definition:=replace(definition,'CASE WHEN station IS NULL THEN ''main_dispatcher'' ELSE ''awaiting_acceptance'' END',
  'CASE WHEN station IS NULL THEN ''main_dispatcher'' ELSE ''accepted'' END');
 definition:=replace(definition,'target_station_id=excluded.target_station_id,state=excluded.state,',
  'owner_station_id=excluded.owner_station_id,target_station_id=NULL,state=excluded.state,accepted_at=NULL,');
 definition:=replace(definition,'''source'',''agent_k'',''agency''', '''source'',''agent_k'',''workflow_mode'',''direct_routing'',''agency''');
 IF definition=original OR position('ELSE ''awaiting_acceptance'' END' IN definition)>0 THEN RAISE EXCEPTION 'Inspect routing before changing ownership'; END IF;
 EXECUTE definition;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_intake_dispatch_boundary() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r incident_intake_routes%ROWTYPE; actor uuid; responder_progress boolean;
BEGIN
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=NEW.id;
 IF r.incident_id IS NOT NULL AND NEW.status IN ('pending','received','ai_routing') AND NEW.assigned_station_id IS NOT NULL THEN
  RAISE EXCEPTION 'Keep review routing separate from named responder assignment'; END IF;
 IF NEW.status IN ('assigned','in_progress','responding') THEN
  actor:=auth.uid();
  IF auth.role()='service_role' THEN SELECT id INTO actor FROM profiles WHERE id::text=NEW.updated_by; END IF;
  responder_progress:=actor IS NOT NULL AND OLD.assigned_station_id IS NOT NULL
   AND NEW.status IN ('in_progress','responding') AND OLD.status IN ('assigned','in_progress','responding')
   AND NEW.assigned_station_id IS NOT DISTINCT FROM OLD.assigned_station_id
   AND NEW.assigned_officer_id IS NOT DISTINCT FROM OLD.assigned_officer_id
   AND NEW.assigned_officer_ids IS NOT DISTINCT FROM OLD.assigned_officer_ids
   AND NEW.assigned_resource_ids IS NOT DISTINCT FROM OLD.assigned_resource_ids
   AND NEW.agency_type IS NOT DISTINCT FROM OLD.agency_type
   AND EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=NEW.id
    AND actor=ANY(a.assigned_officer_ids) AND actor=ANY(a.arrived_officer_ids)
    AND NOT actor=ANY(a.completed_officer_ids) AND a.status='in_progress' AND a.operational_released_at IS NULL);
  IF NOT responder_progress AND r.incident_id IS NOT NULL AND actor IS NOT NULL AND NOT workflow_actor_is_dispatcher(NEW.id,actor) THEN
   RAISE EXCEPTION 'The responsible station or Admin is required' USING ERRCODE='42501'; END IF;
  IF NOT responder_progress AND actor IS NOT NULL AND NOT workflow_actor_is_station_dispatcher(NEW.assigned_station_id,actor) THEN
   RAISE EXCEPTION 'A dispatcher for the selected station is required' USING ERRCODE='42501'; END IF;
  IF NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,'{}'))=0 THEN
   RAISE EXCEPTION 'responder_required: Select a named responder'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.sync_intake_after_field_transfer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE prior jsonb; actor uuid;
BEGIN
 IF NEW.assigned_station_id IS NULL THEN RETURN NEW; END IF;
 SELECT to_jsonb(r) INTO prior FROM incident_intake_routes r WHERE r.incident_id=NEW.id FOR UPDATE;
 IF prior IS NULL OR (prior->>'owner_station_id')::integer IS DISTINCT FROM NEW.assigned_station_id
  OR prior->>'state' IS DISTINCT FROM 'accepted' THEN
  SELECT id INTO actor FROM profiles WHERE id::text=NEW.updated_by;
  INSERT INTO incident_intake_routes(incident_id,owner_station_id,target_station_id,state,accepted_at,basis)
  VALUES(NEW.id,NEW.assigned_station_id,NULL,'accepted',NULL,
   jsonb_build_object('source','dispatcher','workflow_mode','direct_routing','routed_by',actor))
  ON CONFLICT(incident_id) DO UPDATE SET owner_station_id=excluded.owner_station_id,target_station_id=NULL,state='accepted',
   accepted_at=NULL,revision=incident_intake_routes.revision+1,updated_at=now(),basis=excluded.basis;
  PERFORM intake_record_change(NEW.id,CASE WHEN OLD.assigned_station_id IS NULL THEN 'dispatch_station_linked' ELSE 'operational_lead_transferred' END,
   actor,prior,'Station responsibility follows the explicit responder assignment.');
 END IF;
 RETURN NEW;
END $$;

-- The combined-save aliases keep their old parameters without any accept step.
DO $$ DECLARE fname text; definition text; heading text; BEGIN
 FOREACH fname IN ARRAY ARRAY['review_and_dispatch_incident','override_review_and_dispatch_incident'] LOOP
  SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=fname;
  heading:=split_part(definition,'AS $function$',1);
  IF heading=definition THEN RAISE EXCEPTION 'Inspect combined dispatch function format'; END IF;
  EXECUTE heading||$body$AS $function$
BEGIN
 RETURN dispatch_incident_assignment(p_incident_id,p_status,p_expected_updated_at,p_actor_id,p_station_id,p_officer_ids,
  p_primary_officer_id,p_resource_ids,p_notes,p_casualties_category,p_casualties_count,p_release_assignments,p_transfer_lead,p_agency_type);
END
$function$;$body$;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.chief_review_route_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 PERFORM refresh_incident_chief_review(NEW.incident_id); RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.manage_chief_incident_review(p_incident_id uuid,p_actor_id uuid,p_expected_revision integer,p_action text,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chief_incident_reviews%ROWTYPE; prior jsonb;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 PERFORM 1 FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO STRICT r FROM chief_incident_reviews WHERE incident_id=p_incident_id FOR UPDATE;
 IF NOT chief_can_supervise_station(r.station_id,p_actor_id) THEN RAISE EXCEPTION 'This station Chief or Admin is required' USING ERRCODE='42501'; END IF;
 IF r.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'chief_review_revision_conflict: Refresh the review' USING ERRCODE='40001'; END IF;
 IF p_action='acknowledge' THEN RETURN jsonb_build_object('success',true,'review',to_jsonb(r),'acknowledgment_required',false); END IF;
 IF p_action<>'complete' THEN RAISE EXCEPTION 'Unsupported Chief review action'; END IF;
 IF r.status='completed' THEN RAISE EXCEPTION 'Chief review is already complete'; END IF;
 IF nullif(btrim(p_notes),'') IS NULL OR length(p_notes)>1000 THEN RAISE EXCEPTION 'Add a review outcome (1–1000 characters)'; END IF;
 prior:=to_jsonb(r);
 UPDATE chief_incident_reviews SET status='completed',completed_at=now(),review_notes=btrim(p_notes),updated_at=now(),revision=revision+1
 WHERE incident_id=p_incident_id RETURNING * INTO r;
 PERFORM workflow_store_activity('chief-review-complete:'||p_incident_id||':'||r.revision,p_incident_id,
  'workflow_chief_review_completed',p_actor_id,now(),jsonb_build_object('review_before',prior,'review_after',to_jsonb(r),'notes',p_notes));
 PERFORM chief_notify_review(p_incident_id,'action:'||r.revision,false,
  'Chief supervisory review is complete. Incident response and final reporting continue under their existing requirements.');
 RETURN jsonb_build_object('success',true,'review',to_jsonb(r),'acknowledgment_required',false);
END $$;
CREATE OR REPLACE FUNCTION public.escalate_unacknowledged_chief_reviews() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE item record; n integer:=0; BEGIN
 FOR item IN SELECT t.incident_id FROM incident_triage_assessments t JOIN incidents i ON i.id=t.incident_id
 WHERE t.is_current AND i.status NOT IN ('resolved','closed','cancelled','rejected')
 AND t.evidence->'agent_k_assessment'->'response_requirements'->>'priority'='immediate_review'
 LOOP PERFORM refresh_incident_chief_review(item.incident_id,true); n:=n+1; END LOOP;
 RETURN n;
END $$;
CREATE OR REPLACE FUNCTION public.escalate_unacknowledged_reports() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$ SELECT 0; $$;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname='dispatch-review-escalation';
CREATE OR REPLACE FUNCTION public.get_dispatch_review_queue(p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role IN ('Admin','Chief','Desk Officer')) THEN
  RAISE EXCEPTION 'A dispatcher is required' USING ERRCODE='42501'; END IF;
 WITH ready AS (
  SELECT i.id,i.incident_reference AS reference,s.name AS desk,coalesce(r.state,'main_dispatcher') AS state,
   coalesce(r.routed_at,i.created_at) AS waiting_since,NULL::timestamptz AS due_at,false AS overdue
  FROM incidents i LEFT JOIN incident_intake_routes r ON r.incident_id=i.id
  LEFT JOIN agency_stations s ON s.id=coalesce(r.owner_station_id,r.target_station_id)
  WHERE i.status IN ('pending','received','ai_routing') AND i.assigned_station_id IS NULL AND i.assigned_officer_id IS NULL
   AND cardinality(coalesce(i.assigned_officer_ids,'{}'))=0
   AND (intake_actor_is_main(p_actor_id) OR workflow_actor_is_station_dispatcher(coalesce(r.owner_station_id,r.target_station_id),p_actor_id))
 ) SELECT jsonb_build_object('total',count(*),'overdue',0,'items',coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM
  (SELECT * FROM ready ORDER BY waiting_since,id LIMIT 5)x),'[]'::jsonb)) INTO result FROM ready;
 RETURN result;
END $$;
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='intake_record_change';
 definition:=replace(definition,'The desk has accepted review responsibility. Responder assignment is a separate step.',
  'The report is routed to this station and ready for action. Responder assignment is a separate step.');
 definition:=replace(definition,'A report is routed to your desk for review. Responders have not been assigned.',
  'The report is routed to your station and ready for action. Responders have not been assigned.');
 EXECUTE definition;
END $$;
-- Legacy dashboard consumers should not see expired acknowledgment flags.
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='get_chief_supervision_dashboard';
 definition:=replace(definition,'r.due_at<=now() AND r.acknowledged_at IS NULL AS overdue','false AS overdue');
 EXECUTE definition;
END $$;

-- Preserve history and avoid fabricating acceptance timestamps or actors.
DO $$ DECLARE item record; prior jsonb; BEGIN
 FOR item IN SELECT r.* FROM incident_intake_routes r JOIN incidents i ON i.id=r.incident_id
 WHERE r.state IN ('awaiting_acceptance','transfer_pending') AND i.status NOT IN ('resolved','closed','cancelled','rejected') LOOP
  prior:=to_jsonb(item);
  UPDATE incident_intake_routes SET owner_station_id=item.target_station_id,target_station_id=NULL,
   state=CASE WHEN item.target_station_id IS NULL THEN 'main_dispatcher' ELSE 'accepted' END,
   accepted_at=NULL,basis=(basis-'accepted_by'-'acceptance_authority'-'override_reason')||jsonb_build_object('workflow_mode','direct_routing'),
   revision=revision+1,updated_at=now() WHERE incident_id=item.incident_id;
  PERFORM intake_record_change(item.incident_id,'direct_routing_enabled',NULL,prior,
   'Required acceptance was removed. Routing now establishes responsibility directly.');
 END LOOP;
END $$;
UPDATE chief_incident_reviews SET status='pending',fallback_at=NULL,fallback_reason=NULL,updated_at=now(),revision=revision+1
 WHERE status='admin_fallback' AND fallback_reason='acknowledgment_overdue' AND lead_chief_id IS NOT NULL;
NOTIFY pgrst,'reload schema';
COMMIT;