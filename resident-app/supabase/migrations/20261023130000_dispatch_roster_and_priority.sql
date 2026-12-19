BEGIN;

CREATE FUNCTION public.dispatch_can_read_responder(p_responder uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM profiles actor JOIN profiles responder ON responder.id=p_responder
 WHERE actor.id=p_actor AND NOT actor.account_disabled AND NOT responder.account_disabled
 AND responder.role='Field Officer' AND actor.role IN ('Admin','Chief','Desk Officer')
 AND (intake_actor_is_main(actor.id) OR (actor.agency_id=responder.agency_id
 AND (actor.station_id IS NULL OR actor.station_id=responder.station_id))));
$$;
REVOKE ALL ON FUNCTION public.dispatch_can_read_responder(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dispatch_can_read_responder(uuid,uuid) TO authenticated,service_role;
-- Also repairs roster reads from older builds that query profiles directly.
CREATE POLICY dispatch_station_responders_read ON public.profiles FOR SELECT TO authenticated
 USING(public.dispatch_can_read_responder(id,auth.uid()));

CREATE FUNCTION public.get_dispatch_responders(p_agency_type text,p_actor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE actor uuid:=auth.uid(); result jsonb;
BEGIN
 IF auth.role()='service_role' THEN actor:=p_actor_id; END IF;
 PERFORM workflow_require_actor_identity(actor);
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=actor AND role IN ('Admin','Chief','Desk Officer') AND NOT account_disabled) THEN
  RAISE EXCEPTION 'Only station dispatch staff can read the responder roster' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'display_name',p.display_name,'role',p.role,
  'phone_number',p.phone_number,'station_id',p.station_id,'agency_id',p.agency_id,'status',p.status)
  ORDER BY p.display_name,p.id),'[]') INTO result
 FROM profiles p JOIN agencies a ON a.id=p.agency_id
 WHERE lower(a.short_name)=CASE lower(p_agency_type) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(p_agency_type) END
 AND dispatch_can_read_responder(p.id,actor);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_dispatch_responders(text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_dispatch_responders(text,uuid) TO authenticated,service_role;

CREATE FUNCTION public.guard_new_team_responders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE previous uuid[]:='{}';
BEGIN
 IF TG_OP='UPDATE' THEN previous:=coalesce(OLD.assigned_officer_ids,'{}'); END IF;
 IF EXISTS(SELECT 1 FROM unnest(coalesce(NEW.assigned_officer_ids,'{}')) wanted(id)
   LEFT JOIN profiles p ON p.id=wanted.id
   WHERE NOT (wanted.id=ANY(previous)) AND (p.id IS NULL OR p.role<>'Field Officer' OR p.account_disabled)) THEN
  RAISE EXCEPTION 'Select an active field responder. Chief and desk accounts manage dispatch.';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_new_team_responders() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_new_team_responders BEFORE INSERT OR UPDATE OF assigned_officer_ids ON public.incident_station_assignments
FOR EACH ROW EXECUTE FUNCTION public.guard_new_team_responders();

CREATE TABLE public.incident_priority_decisions (
 incident_id uuid NOT NULL REFERENCES incidents(id), revision integer NOT NULL CHECK(revision>0),
 priority text NOT NULL CHECK(priority IN ('immediate_review','urgent_review','review_needed','routine_review','use_ai')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 1000),
 actor_id uuid NOT NULL REFERENCES profiles(id), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(incident_id,revision)
);
ALTER TABLE public.incident_priority_decisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY priority_decisions_staff_read ON public.incident_priority_decisions FOR SELECT TO authenticated
 USING(intake_actor_can_read(incident_id,auth.uid()));
GRANT SELECT ON public.incident_priority_decisions TO authenticated;
GRANT ALL ON public.incident_priority_decisions TO service_role;
REVOKE INSERT,UPDATE,DELETE ON public.incident_priority_decisions FROM authenticated,anon;

CREATE FUNCTION public.get_incident_priority(p_incident_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE d incident_priority_decisions%ROWTYPE; ai text;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 IF NOT intake_actor_can_read(p_incident_id,p_actor_id) THEN RAISE EXCEPTION 'Report is outside your station scope' USING ERRCODE='42501'; END IF;
 SELECT * INTO d FROM incident_priority_decisions WHERE incident_id=p_incident_id ORDER BY revision DESC LIMIT 1;
 SELECT evidence->'agent_k_assessment'->'response_requirements'->>'priority' INTO ai
 FROM incident_triage_assessments WHERE incident_id=p_incident_id AND is_current ORDER BY assessment_version DESC LIMIT 1;
 RETURN jsonb_build_object('revision',coalesce(d.revision,0),'selection',coalesce(d.priority,'use_ai'),
  'effective_priority',CASE WHEN d.priority IS NOT NULL AND d.priority<>'use_ai' THEN d.priority ELSE coalesce(ai,'undetermined') END,
  'ai_priority',coalesce(ai,'undetermined'),'source',CASE WHEN d.priority IS NOT NULL AND d.priority<>'use_ai' THEN 'staff' ELSE 'ai' END,
  'reason',d.reason,'actor_name',(SELECT display_name FROM profiles WHERE id=d.actor_id),'updated_at',d.created_at);
END $$;
REVOKE ALL ON FUNCTION public.get_incident_priority(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_incident_priority(uuid,uuid) TO authenticated,service_role;

-- Extend the existing escalation path: a staff decision remains independent
-- of model assessments, including when a later reanalysis is saved.
DO $patch$
DECLARE definition text; old_guard text; guard_start integer; guard_end integer; guard_last text;
BEGIN
 SELECT pg_get_functiondef('public.refresh_incident_chief_review(uuid,boolean)'::regprocedure) INTO definition;
 guard_last:='snapshot:=t.evidence->''agent_k_assessment''->''response_requirements''->>''input_snapshot_hash'';';
 guard_start:=strpos(definition,' IF t.id IS NULL'); guard_end:=strpos(definition,guard_last);
 IF guard_start=0 OR guard_end<=guard_start THEN RAISE EXCEPTION 'Chief review function changed; inspect before applying priority support'; END IF;
 old_guard:=substring(definition FROM guard_start FOR guard_end+length(guard_last)-guard_start);
 definition:=replace(definition,old_guard,$replacement$
 SELECT priority INTO staff_priority FROM incident_priority_decisions WHERE incident_id=p_incident ORDER BY revision DESC LIMIT 1;
 IF staff_priority IS NOT NULL AND staff_priority<>'use_ai' THEN
  IF staff_priority<>'immediate_review' THEN RETURN; END IF;
  SELECT 'staff:'||revision::text INTO snapshot FROM incident_priority_decisions WHERE incident_id=p_incident ORDER BY revision DESC LIMIT 1;
 ELSE
  IF t.id IS NULL OR coalesce(t.evidence->>'agent_k_response_requirements_stale','false')='true'
   OR t.evidence->'agent_k_assessment'->'response_requirements'->>'priority' IS DISTINCT FROM 'immediate_review'
   OR nullif(t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash','') IS NULL
   OR nullif(t.evidence->'agent_k_assessment'->'response_requirements'->>'rules_version','') IS NULL THEN RETURN; END IF;
  snapshot:=t.evidence->'agent_k_assessment'->'response_requirements'->>'input_snapshot_hash';
 END IF;
$replacement$);
 definition:=replace(definition,'snapshot text; old_data jsonb;', 'snapshot text; staff_priority text; old_data jsonb;');
 definition:=replace(definition,'VALUES(i.id,station,chief,t.id,t.assessment_version,snapshot,', 'VALUES(i.id,station,chief,t.id,coalesce(t.assessment_version,0),snapshot,');
 definition:=replace(definition,'notification_key:=t.id::text', 'notification_key:=coalesce(t.id::text,''staff'')');
 EXECUTE definition;
END $patch$;

CREATE FUNCTION public.set_incident_priority(p_incident_id uuid,p_actor_id uuid,p_expected_revision integer,p_priority text,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; next_revision integer; effective text;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF NOT FOUND OR NOT (intake_actor_is_main(p_actor_id) OR workflow_actor_is_dispatcher(p_incident_id,p_actor_id)) THEN
  RAISE EXCEPTION 'Only the responsible station or Admin can set priority' USING ERRCODE='42501'; END IF;
 IF i.status IN ('resolved','closed','rejected','cancelled') THEN RAISE EXCEPTION 'Priority cannot change on a finished report'; END IF;
 IF p_priority IS NULL OR p_priority NOT IN ('immediate_review','urgent_review','review_needed','routine_review','use_ai')
  OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 5 AND 1000 THEN
  RAISE EXCEPTION 'Choose a priority and record a reason (5–1000 characters)'; END IF;
 SELECT coalesce(max(revision),0)+1 INTO next_revision FROM incident_priority_decisions WHERE incident_id=p_incident_id;
 IF p_expected_revision IS DISTINCT FROM next_revision-1 THEN RAISE EXCEPTION 'Priority changed; refresh and review the latest decision' USING ERRCODE='40001'; END IF;
 INSERT INTO incident_priority_decisions(incident_id,revision,priority,reason,actor_id)
 VALUES(p_incident_id,next_revision,p_priority,btrim(p_reason),p_actor_id);
 PERFORM workflow_store_activity('priority:'||p_incident_id||':'||next_revision,p_incident_id,'workflow_priority_decided',p_actor_id,now(),
  jsonb_build_object('priority',p_priority,'reason',btrim(p_reason),'revision',next_revision));
 effective:=get_incident_priority(p_incident_id,p_actor_id)->>'effective_priority';
 IF effective='immediate_review' THEN
  PERFORM refresh_incident_chief_review(p_incident_id,true);
 ELSE
  UPDATE chief_incident_reviews SET status='completed',completed_at=now(),updated_at=now(),revision=revision+1,
   review_notes='Priority reviewed by staff: '||btrim(p_reason) WHERE incident_id=p_incident_id AND status<>'completed';
 END IF;
 RETURN get_incident_priority(p_incident_id,p_actor_id);
END $$;
REVOKE ALL ON FUNCTION public.set_incident_priority(uuid,uuid,integer,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_incident_priority(uuid,uuid,integer,text,text) TO authenticated,service_role;

COMMIT;
