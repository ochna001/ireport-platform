BEGIN;
-- Add supervisory ownership alongside the existing station intake contract.
-- Existing route states, dispatch RPCs, reports and publishing gates stay intact.
CREATE TABLE public.chief_incident_reviews (
 incident_id uuid PRIMARY KEY REFERENCES public.incidents(id) ON DELETE CASCADE,
 station_id integer REFERENCES public.agency_stations(id),
 lead_chief_id uuid REFERENCES public.profiles(id),
 assessment_id uuid REFERENCES public.incident_triage_assessments(id),
 assessment_version integer NOT NULL,
 input_snapshot_hash text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','acknowledged','admin_fallback','completed')),
 revision integer NOT NULL DEFAULT 1,
 raised_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz NOT NULL,
 acknowledged_at timestamptz,
 completed_at timestamptz,
 fallback_at timestamptz,
 fallback_reason text,
 review_notes text,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chief_review_work_queue ON public.chief_incident_reviews(station_id,status,due_at);
ALTER TABLE public.chief_incident_reviews ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.chief_can_supervise_station(p_station integer,p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT intake_actor_is_main(p_actor) OR EXISTS(
  SELECT 1 FROM profiles p JOIN agency_stations s ON s.id=p_station
  WHERE p.id=p_actor AND p.role='Chief' AND p.agency_id=s.agency_id
  AND (p.station_id IS NULL OR p.station_id=s.id));
$$;
CREATE POLICY chief_review_staff_read ON public.chief_incident_reviews FOR SELECT TO authenticated
 USING(chief_can_supervise_station(station_id,auth.uid()) OR intake_actor_can_read(incident_id,auth.uid()));
GRANT SELECT ON public.chief_incident_reviews TO authenticated;
GRANT ALL ON public.chief_incident_reviews TO service_role;
REVOKE INSERT,UPDATE,DELETE ON public.chief_incident_reviews FROM authenticated,anon;

CREATE FUNCTION public.chief_notify_review(p_incident uuid,p_key text,p_admin boolean,p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chief_incident_reviews%ROWTYPE; BEGIN
 SELECT * INTO STRICT r FROM chief_incident_reviews WHERE incident_id=p_incident;
 INSERT INTO notifications(recipient_id,incident_id,title,body,event_key,is_read,created_at)
 SELECT p.id,p_incident,CASE WHEN p_admin THEN 'Urgent review needs Admin attention' ELSE 'Chief-led urgent review' END,
 p_body,'chief-review:'||p_incident||':'||p_key||':'||p.id,false,now()
 FROM profiles p WHERE CASE WHEN p_admin THEN intake_actor_is_main(p.id) ELSE
  NOT intake_actor_is_main(p.id) AND (
   (p.role='Chief' AND chief_can_supervise_station(r.station_id,p.id)) OR
   (p.role='Desk Officer' AND p.station_id=r.station_id)) END
 ON CONFLICT(event_key) WHERE event_key IS NOT NULL DO NOTHING;
END $$;

CREATE FUNCTION public.refresh_incident_chief_review(p_incident uuid,p_allow_unrouted boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; t incident_triage_assessments%ROWTYPE; route incident_intake_routes%ROWTYPE;
 old_review chief_incident_reviews%ROWTYPE; station integer; chief uuid; minutes integer;
 snapshot text; old_data jsonb; next_status text; notification_key text;
BEGIN
 SELECT * INTO i FROM incidents WHERE id=p_incident FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO old_review FROM chief_incident_reviews WHERE incident_id=p_incident FOR UPDATE;
 IF i.status IN ('resolved','closed','rejected','cancelled') THEN
  IF old_review.incident_id IS NOT NULL AND old_review.status<>'completed' THEN
   UPDATE chief_incident_reviews SET status='completed',completed_at=now(),updated_at=now(),revision=revision+1
    WHERE incident_id=i.id;
   PERFORM workflow_store_activity('chief-terminal:'||i.id||':'||(old_review.revision+1),i.id,'workflow_chief_review_closed',NULL,now(),
    jsonb_build_object('reason','incident_terminal','incident_status',i.status));
  END IF;
  RETURN;
 END IF;
 SELECT * INTO t FROM incident_triage_assessments WHERE incident_id=i.id AND is_current ORDER BY assessment_version DESC LIMIT 1;
 IF t.id IS NULL OR coalesce(t.evidence->>'agent_k_response_requirements_stale','false')='true'
  OR t.evidence->'agent_k_assessment'->'response_requirements'->>'priority' IS DISTINCT FROM 'immediate_review'
  OR nullif(t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash','') IS NULL
  OR nullif(t.evidence->'agent_k_assessment'->'response_requirements'->>'rules_version','') IS NULL THEN RETURN; END IF;
 snapshot:=t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash';
 SELECT * INTO route FROM incident_intake_routes WHERE incident_id=i.id;
 IF route.incident_id IS NULL AND NOT p_allow_unrouted THEN RETURN; END IF;
 -- Preserve a pending transfer's current responsibility until the new station accepts.
 station:=coalesce(i.assigned_station_id,route.owner_station_id,route.target_station_id);
 IF old_review.incident_id IS NOT NULL AND old_review.input_snapshot_hash=snapshot
    AND old_review.station_id IS NOT DISTINCT FROM station THEN
  IF old_review.assessment_id IS DISTINCT FROM t.id THEN
   UPDATE chief_incident_reviews SET assessment_id=t.id,assessment_version=t.assessment_version WHERE incident_id=i.id;
  END IF;
  RETURN;
 END IF;
 old_data:=CASE WHEN old_review.incident_id IS NOT NULL THEN to_jsonb(old_review) END;
 SELECT acknowledgment_minutes INTO minutes FROM dispatch_review_settings WHERE id;
 SELECT p.id INTO chief FROM profiles p JOIN agency_stations s ON s.id=station
 WHERE p.role='Chief' AND NOT intake_actor_is_main(p.id) AND p.agency_id=s.agency_id
  AND (p.station_id=s.id OR p.station_id IS NULL) AND coalesce(p.status,'available') IN ('available','on_duty')
 ORDER BY (SELECT count(*) FROM chief_incident_reviews w WHERE w.lead_chief_id=p.id AND w.status IN ('pending','acknowledged')),
  CASE WHEN p.station_id=s.id THEN 0 ELSE 1 END,p.created_at,p.id LIMIT 1;
 next_status:=CASE WHEN chief IS NULL THEN 'admin_fallback' ELSE 'pending' END;
 -- New evidence updates an open review without resetting its acknowledgment deadline.
 IF old_review.incident_id IS NOT NULL AND old_review.status<>'completed' AND old_review.station_id IS NOT DISTINCT FROM station THEN
  chief:=old_review.lead_chief_id; next_status:=old_review.status;
 END IF;
 INSERT INTO chief_incident_reviews(incident_id,station_id,lead_chief_id,assessment_id,assessment_version,input_snapshot_hash,status,due_at,fallback_at,fallback_reason)
 VALUES(i.id,station,chief,t.id,t.assessment_version,snapshot,next_status,now()+make_interval(mins=>coalesce(minutes,5)),
  CASE WHEN next_status='admin_fallback' THEN now() END,
  CASE WHEN next_status='admin_fallback' THEN CASE WHEN station IS NULL THEN 'no_receiving_station' ELSE 'no_available_chief' END END)
 ON CONFLICT(incident_id) DO UPDATE SET station_id=excluded.station_id,lead_chief_id=excluded.lead_chief_id,
  assessment_id=excluded.assessment_id,assessment_version=excluded.assessment_version,input_snapshot_hash=excluded.input_snapshot_hash,
  status=excluded.status,revision=chief_incident_reviews.revision+1,updated_at=now(),
  raised_at=CASE WHEN chief_incident_reviews.status='completed' OR chief_incident_reviews.station_id IS DISTINCT FROM excluded.station_id THEN now() ELSE chief_incident_reviews.raised_at END,
  due_at=CASE WHEN chief_incident_reviews.status='completed' OR chief_incident_reviews.station_id IS DISTINCT FROM excluded.station_id THEN excluded.due_at ELSE chief_incident_reviews.due_at END,
  acknowledged_at=CASE WHEN excluded.status='acknowledged' THEN chief_incident_reviews.acknowledged_at END,
  completed_at=NULL,review_notes=NULL,
  fallback_at=CASE WHEN excluded.status='admin_fallback' THEN
   CASE WHEN chief_incident_reviews.status='completed' OR chief_incident_reviews.station_id IS DISTINCT FROM excluded.station_id
    THEN excluded.fallback_at ELSE coalesce(chief_incident_reviews.fallback_at,now()) END END,
  fallback_reason=CASE WHEN excluded.status='admin_fallback' THEN
   CASE WHEN chief_incident_reviews.status='completed' OR chief_incident_reviews.station_id IS DISTINCT FROM excluded.station_id
    THEN excluded.fallback_reason ELSE coalesce(chief_incident_reviews.fallback_reason,excluded.fallback_reason) END END;
 notification_key:=t.id::text||':'||coalesce(station::text,'admin')||':'||snapshot;
 PERFORM workflow_store_activity('chief-review-raised:'||notification_key,i.id,'workflow_chief_review_escalated',NULL,now(),
  jsonb_build_object('station_id',station,'lead_chief_id',chief,'assessment_version',t.assessment_version,
   'priority','immediate_review','input_snapshot_hash',snapshot,'previous_review',old_data,'status',next_status));
 PERFORM chief_notify_review(i.id,notification_key,false,
  'Highest urgency requires Chief-led review. The Desk Officer can assist and continue necessary handling; responders are not automatically assigned.');
 IF next_status='admin_fallback' THEN
  PERFORM chief_notify_review(i.id,notification_key,true,
   CASE WHEN station IS NULL THEN 'Highest urgency has no receiving station. Admin routing and review are required.'
   ELSE 'Highest urgency has no available Chief. Admin follow-up is required; the station desk can continue handling the report.' END);
 END IF;
END $$;

CREATE FUNCTION public.chief_review_assessment_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NEW.is_current THEN PERFORM refresh_incident_chief_review(NEW.incident_id); END IF; RETURN NEW;
END $$;
CREATE TRIGGER chief_review_after_assessment AFTER INSERT OR UPDATE OF is_current,evidence ON public.incident_triage_assessments
 FOR EACH ROW EXECUTE FUNCTION chief_review_assessment_trigger();
CREATE FUNCTION public.chief_review_route_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE acknowledged chief_incident_reviews%ROWTYPE; BEGIN
 PERFORM refresh_incident_chief_review(NEW.incident_id);
 -- Existing clients' normal Chief acknowledgment also records supervisory ownership.
 IF NEW.state='accepted' AND NEW.accepted_at IS NOT NULL AND NEW.basis->>'accepted_by' IS NOT NULL
    AND (TG_OP='INSERT' OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at) THEN
  UPDATE chief_incident_reviews r SET lead_chief_id=p.id,status='acknowledged',acknowledged_at=now(),updated_at=now(),revision=r.revision+1
  FROM profiles p WHERE r.incident_id=NEW.incident_id AND r.status IN ('pending','admin_fallback')
   AND p.id::text=NEW.basis->>'accepted_by' AND p.role='Chief' AND NOT intake_actor_is_main(p.id)
   AND chief_can_supervise_station(r.station_id,p.id) RETURNING r.* INTO acknowledged;
  IF FOUND THEN
   PERFORM workflow_store_activity('chief-review-ack:'||acknowledged.incident_id||':'||acknowledged.revision,
    acknowledged.incident_id,'workflow_chief_review_acknowledged',acknowledged.lead_chief_id,now(),
    jsonb_build_object('via','station_acknowledgment','review_after',to_jsonb(acknowledged)));
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER chief_review_after_route AFTER INSERT OR UPDATE ON public.incident_intake_routes
 FOR EACH ROW EXECUTE FUNCTION chief_review_route_trigger();
CREATE FUNCTION public.chief_review_terminal_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NEW.status IN ('resolved','closed','rejected','cancelled') THEN PERFORM refresh_incident_chief_review(NEW.id); END IF; RETURN NEW;
END $$;
CREATE TRIGGER chief_review_on_terminal AFTER UPDATE OF status ON public.incidents
 FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION chief_review_terminal_trigger();

CREATE FUNCTION public.manage_chief_incident_review(p_incident_id uuid,p_actor_id uuid,p_expected_revision integer,p_action text,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r chief_incident_reviews%ROWTYPE; route incident_intake_routes%ROWTYPE; prior jsonb; i incidents%ROWTYPE;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO STRICT i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 SELECT * INTO STRICT r FROM chief_incident_reviews WHERE incident_id=i.id FOR UPDATE;
 IF NOT chief_can_supervise_station(r.station_id,p_actor_id) THEN RAISE EXCEPTION 'This station Chief or Admin is required' USING ERRCODE='42501'; END IF;
 IF r.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'chief_review_revision_conflict: Refresh the Chief review' USING ERRCODE='40001'; END IF;
 prior:=to_jsonb(r);
 IF p_action='acknowledge' THEN
  IF intake_actor_is_main(p_actor_id) THEN RAISE EXCEPTION 'Admin must use the explicit station override; Chief acknowledgment requires a Chief account'; END IF;
  IF i.status IN ('resolved','closed','cancelled','rejected') OR r.status='completed' THEN RAISE EXCEPTION 'Chief review is already complete'; END IF;
  SELECT * INTO route FROM incident_intake_routes WHERE incident_id=i.id;
  IF i.assigned_station_id IS NULL AND route.state='awaiting_acceptance' AND route.target_station_id=r.station_id THEN
   PERFORM manage_incident_intake(i.id,'accept',route.revision,p_actor_id,NULL,p_notes);
  END IF;
  SELECT * INTO r FROM chief_incident_reviews WHERE incident_id=i.id;
  IF r.status<>'acknowledged' OR r.lead_chief_id IS DISTINCT FROM p_actor_id THEN
   UPDATE chief_incident_reviews SET lead_chief_id=p_actor_id,status='acknowledged',acknowledged_at=coalesce(acknowledged_at,now()),
    updated_at=now(),revision=revision+1 WHERE incident_id=i.id;
  END IF;
 ELSIF p_action='complete' THEN
  IF r.status<>'acknowledged' THEN RAISE EXCEPTION 'Acknowledge the Chief review before completing it'; END IF;
  IF nullif(btrim(p_notes),'') IS NULL OR length(p_notes)>1000 THEN RAISE EXCEPTION 'Add a review outcome (1–1000 characters)'; END IF;
  UPDATE chief_incident_reviews SET status='completed',completed_at=now(),review_notes=btrim(p_notes),updated_at=now(),revision=revision+1 WHERE incident_id=i.id;
 ELSE RAISE EXCEPTION 'Unsupported Chief review action'; END IF;
 SELECT * INTO r FROM chief_incident_reviews WHERE incident_id=i.id;
 PERFORM workflow_store_activity(CASE WHEN p_action='acknowledge' THEN 'chief-review-ack:' ELSE 'chief-review-complete:' END||i.id||':'||r.revision,i.id,
  CASE WHEN p_action='acknowledge' THEN 'workflow_chief_review_acknowledged' ELSE 'workflow_chief_review_completed' END,
  p_actor_id,now(),jsonb_build_object('review_before',prior,'review_after',to_jsonb(r),'notes',p_notes));
 PERFORM chief_notify_review(i.id,'action:'||r.revision,false,
  CASE WHEN p_action='acknowledge' THEN 'A Chief has taken the lead on this urgent review. The station desk remains able to assist.'
  ELSE 'Chief supervisory review is complete. The incident and its existing reporting requirements are unchanged.' END);
 RETURN jsonb_build_object('success',true,'review',to_jsonb(r));
END $$;

CREATE FUNCTION public.escalate_unacknowledged_chief_reviews() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE row record; old_review jsonb; n integer:=0;
BEGIN
 -- Catch a failed intake call and new priority versions without reprocessing legacy U codes.
 FOR row IN SELECT t.incident_id FROM incident_triage_assessments t JOIN incidents i ON i.id=t.incident_id
 WHERE t.is_current AND i.status NOT IN ('resolved','closed','cancelled','rejected')
 AND t.evidence->'agent_k_assessment'->'response_requirements'->>'priority'='immediate_review'
 LOOP PERFORM refresh_incident_chief_review(row.incident_id,true); END LOOP;
 FOR row IN SELECT r.incident_id FROM chief_incident_reviews r WHERE r.status='pending' AND r.due_at<=now() LOOP
  -- Match the workflow lock order: incident first, then supervisory review.
  PERFORM 1 FROM incidents WHERE id=row.incident_id FOR UPDATE;
  SELECT to_jsonb(r) INTO old_review FROM chief_incident_reviews r WHERE r.incident_id=row.incident_id FOR UPDATE;
  UPDATE chief_incident_reviews SET status='admin_fallback',fallback_at=now(),fallback_reason='acknowledgment_overdue',revision=revision+1,updated_at=now()
   WHERE incident_id=row.incident_id AND status='pending' AND due_at<=now();
  IF FOUND THEN
   PERFORM chief_notify_review(row.incident_id,'deadline:'||(old_review->>'revision'),true,
    'The Chief acknowledgment deadline passed. Admin follow-up is required; the Desk Officer can continue handling the report.');
   PERFORM workflow_store_activity('chief-review-overdue:'||row.incident_id||':'||(old_review->>'revision'),row.incident_id,
    'workflow_chief_review_overdue',NULL,now(),jsonb_build_object('reason','acknowledgment_overdue','review_before',old_review));
   n:=n+1;
  END IF;
 END LOOP;
 RETURN n;
END $$;

-- Additive response field: older callers ignore it and keep their station workflow.
DO $$ DECLARE definition text; marker text:=' IF staff THEN result:=result||'; BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='get_incident_intake';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect the intake response before extending it'; END IF;
 definition:=replace(definition,marker,
  ' IF staff THEN result:=result||jsonb_build_object(''chief_review'',(SELECT to_jsonb(c)||jsonb_build_object(''lead_name'',(SELECT display_name FROM profiles WHERE id=c.lead_chief_id)) FROM chief_incident_reviews c WHERE c.incident_id=p_incident_id)); END IF;'||marker);
 EXECUTE definition;
END $$;

REVOKE ALL ON FUNCTION public.chief_can_supervise_station(integer,uuid),public.manage_chief_incident_review(uuid,uuid,integer,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.chief_can_supervise_station(integer,uuid),public.manage_chief_incident_review(uuid,uuid,integer,text,text) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.refresh_incident_chief_review(uuid,boolean),public.chief_notify_review(uuid,text,boolean,text),public.escalate_unacknowledged_chief_reviews() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_incident_chief_review(uuid,boolean),public.escalate_unacknowledged_chief_reviews() TO service_role;

CREATE FUNCTION public.get_chief_supervision_dashboard(p_actor_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_is_main(p_actor_id) AND NOT EXISTS(SELECT 1 FROM profiles WHERE id=p_actor_id AND role='Chief') THEN
  RAISE EXCEPTION 'Chief or Admin account required' USING ERRCODE='42501'; END IF;
 WITH my_stations AS (
  SELECT s.id,s.name,s.agency_id FROM agency_stations s WHERE chief_can_supervise_station(s.id,p_actor_id)
 ), scoped AS (
  SELECT i.* FROM incidents i WHERE i.assigned_station_id IN (SELECT id FROM my_stations)
  OR EXISTS(SELECT 1 FROM incident_intake_routes r WHERE r.incident_id=i.id AND
    (r.owner_station_id IN (SELECT id FROM my_stations) OR r.target_station_id IN (SELECT id FROM my_stations)))
  OR EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.station_id IN (SELECT id FROM my_stations))
 ), holds AS (
  SELECT * FROM incident_station_assignments WHERE status IN ('accepted','assigned','in_progress','completed') AND operational_released_at IS NULL
 ), urgent AS (
  SELECT r.incident_id AS id,i.incident_reference AS reference,i.description,r.station_id,s.name AS station,r.lead_chief_id,
   p.display_name AS lead_name,r.status,r.revision,r.raised_at,r.due_at,r.acknowledged_at,r.fallback_reason,
   r.due_at<=now() AND r.acknowledged_at IS NULL AS overdue
  FROM chief_incident_reviews r JOIN incidents i ON i.id=r.incident_id
  LEFT JOIN agency_stations s ON s.id=r.station_id LEFT JOIN profiles p ON p.id=r.lead_chief_id
  WHERE r.status<>'completed' AND chief_can_supervise_station(r.station_id,p_actor_id)
   AND i.status NOT IN ('resolved','closed','cancelled','rejected')
 ), delayed AS (
  SELECT i.id,i.incident_reference AS reference,i.description,i.status,
   coalesce((SELECT min(a.dispatched_at) FROM holds a WHERE a.incident_id=i.id),
    (SELECT max(h.changed_at) FROM incident_status_history h WHERE h.incident_id=i.id AND h.status='assigned' AND h.superseded_by IS NULL)) AS assigned_at
  FROM scoped i WHERE i.status='assigned' AND i.first_response_at IS NULL
 ), assistance AS (
  SELECT b.id,b.incident_id,i.incident_reference AS reference,b.status,b.created_at,
   b.created_at+make_interval(mins=>cfg.acknowledgment_minutes)<=now() AS overdue
  FROM backup_requests b JOIN incidents i ON i.id=b.incident_id CROSS JOIN dispatch_review_settings cfg
  WHERE b.status IN ('pending','acknowledged') AND i.status NOT IN ('resolved','closed','cancelled','rejected')
   AND (b.target_station_id IN (SELECT id FROM my_stations) OR
    (b.target_station_id IS NULL AND b.target_agency_id IN (SELECT agency_id FROM my_stations)) OR
    i.assigned_station_id IN (SELECT id FROM my_stations))
 ), capacity AS (
  SELECT s.id,s.name,
   (SELECT count(*) FROM profiles p WHERE p.station_id=s.id AND p.agency_id=s.agency_id AND p.role='Field Officer'
     AND coalesce(p.status,'available') IN ('available','on_duty')
     AND NOT EXISTS(SELECT 1 FROM holds a WHERE p.id=ANY(a.assigned_officer_ids))) AS available_responders,
   (SELECT count(*) FROM agency_resources r WHERE r.station_id=s.id AND r.status='available'
     AND NOT EXISTS(SELECT 1 FROM holds a WHERE r.id=ANY(a.assigned_resource_ids))) AS available_resources,
   (SELECT count(*) FROM incident_intake_routes r JOIN incidents i ON i.id=r.incident_id
     WHERE coalesce(r.owner_station_id,r.target_station_id)=s.id AND i.status IN ('pending','received','ai_routing')) AS waiting_reports,
   (SELECT count(DISTINCT incident_id) FROM holds a WHERE a.station_id=s.id) AS active_teams
  FROM my_stations s
 ), conflicts AS (
  SELECT 'responder' kind,p.id::text item_id,p.display_name AS name,min(a.incident_id::text)::uuid AS incident_id,count(DISTINCT a.incident_id) incident_count
  FROM holds a CROSS JOIN LATERAL unnest(a.assigned_officer_ids) member(id) JOIN profiles p ON p.id=member.id
  WHERE p.station_id IN (SELECT id FROM my_stations) GROUP BY p.id,p.display_name HAVING count(DISTINCT a.incident_id)>1
  UNION ALL
  SELECT 'resource',r.id::text,r.name,min(a.incident_id::text)::uuid,count(DISTINCT a.incident_id)
  FROM holds a CROSS JOIN LATERAL unnest(a.assigned_resource_ids) member(id) JOIN agency_resources r ON r.id=member.id
  WHERE r.station_id IN (SELECT id FROM my_stations) GROUP BY r.id,r.name HAVING count(DISTINCT a.incident_id)>1
 )
 SELECT jsonb_build_object(
  'urgent_cases',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY CASE WHEN u.status='pending' THEN 0 WHEN u.status='admin_fallback' THEN 1 ELSE 2 END,u.due_at) FROM urgent u),'[]'),
  'delayed_responses',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.assigned_at) FROM delayed d WHERE d.assigned_at<=now()-interval '15 minutes'),'[]'),
  'assistance_requests',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at) FROM assistance a),'[]'),
  'capacity',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name) FROM capacity c),'[]'),
  'resource_conflicts',coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM conflicts c),'[]'),
  'acknowledgment_minutes',(SELECT acknowledgment_minutes FROM dispatch_review_settings WHERE id),
  'generated_at',now()) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_chief_supervision_dashboard(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_chief_supervision_dashboard(uuid) TO authenticated,service_role;

SELECT cron.schedule('chief-review-escalation','* * * * *','SELECT public.escalate_unacknowledged_chief_reviews()');
NOTIFY pgrst,'reload schema';
COMMIT;
