BEGIN;

ALTER TABLE public.incident_station_assignments ADD COLUMN IF NOT EXISTS arrived_officer_ids uuid[] NOT NULL DEFAULT '{}';
-- Earlier Responder versions recorded their individual arrival in history.
UPDATE public.incident_station_assignments a SET arrived_officer_ids=ARRAY(
 SELECT DISTINCT h.actor_id FROM public.incident_assignment_history h
 WHERE h.station_assignment_id=a.id AND h.action='responder_progress_updated'
 AND h.actor_id=ANY(a.assigned_officer_ids) AND h.after_state->>'status'='in_progress'
);

CREATE OR REPLACE FUNCTION public.workflow_release_terminal_teams(p_incident_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_actor uuid; v_team record;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM incidents WHERE id=p_incident_id AND status IN ('resolved','closed','cancelled','rejected')) THEN RETURN; END IF;
 v_actor:=auth.uid();
 PERFORM 1 FROM profiles WHERE id IN (SELECT unnest(assigned_officer_ids) FROM incident_station_assignments WHERE incident_id=p_incident_id) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM agency_resources WHERE id IN (SELECT unnest(assigned_resource_ids) FROM incident_station_assignments WHERE incident_id=p_incident_id) ORDER BY id FOR UPDATE;
 FOR v_team IN SELECT * FROM incident_station_assignments WHERE incident_id=p_incident_id AND operational_released_at IS NULL AND status<>'released' ORDER BY id FOR UPDATE LOOP
  UPDATE incident_station_assignments SET status='completed',operational_released_at=now(),operational_released_by=v_actor,revision=revision+1,updated_at=now() WHERE id=v_team.id;
  INSERT INTO incident_assignment_history(incident_id,station_assignment_id,action,before_state,after_state,actor_id,notes)
  SELECT p_incident_id,id,'incident_terminal_team_released',to_jsonb(v_team),to_jsonb(a),v_actor,'Automatically released when the incident response ended' FROM incident_station_assignments a WHERE id=v_team.id;
 END LOOP;
 UPDATE profiles p SET status='available' WHERE p.status='busy' AND p.id IN(SELECT unnest(assigned_officer_ids) FROM incident_station_assignments WHERE incident_id=p_incident_id)
 AND NOT EXISTS(SELECT 1 FROM incident_station_assignments a WHERE p.id=ANY(a.assigned_officer_ids) AND a.operational_released_at IS NULL AND a.status<>'released');
 UPDATE agency_resources r SET status='available',updated_at=now() WHERE r.status='deployed' AND r.id IN(SELECT unnest(assigned_resource_ids) FROM incident_station_assignments WHERE incident_id=p_incident_id)
 AND NOT EXISTS(SELECT 1 FROM incident_station_assignments a WHERE r.id=ANY(a.assigned_resource_ids) AND a.operational_released_at IS NULL AND a.status<>'released');
 UPDATE backup_requests SET status='resolved',resolved_at=now(),resolved_by=v_actor WHERE incident_id=p_incident_id AND status='assigned';
END $$;
REVOKE ALL ON FUNCTION public.workflow_release_terminal_teams(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.workflow_release_on_terminal_incident()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.status IN ('resolved','closed','cancelled','rejected') AND NEW.status IS DISTINCT FROM OLD.status THEN
  PERFORM public.workflow_release_terminal_teams(NEW.id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER release_teams_on_terminal_incident AFTER UPDATE OF status ON public.incidents
 FOR EACH ROW EXECUTE FUNCTION public.workflow_release_on_terminal_incident();

DO $$
DECLARE v_definition text; v_old text; v_new text; v_id uuid;
BEGIN
 SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='update_my_station_progress';
 v_old:='  UPDATE public.incident_station_assignments SET status = ''in_progress'',';
 IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Arrival function changed; review migration'; END IF;
 v_new:=$patch$  IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 OR v_incident.latitude IS NULL OR v_incident.longitude IS NULL THEN
    RAISE EXCEPTION 'arrival_location_required: Confirm your location before marking arrival';
  END IF;
  IF 6371000 * 2 * asin(sqrt(least(1.0,
    power(sin(radians(p_latitude-v_incident.latitude)/2),2) +
    cos(radians(v_incident.latitude))*cos(radians(p_latitude))*power(sin(radians(p_longitude-v_incident.longitude)/2),2)))) > 20 THEN
    RAISE EXCEPTION 'arrival_too_far: Move within 20 meters before marking arrival';
  END IF;
  UPDATE public.incident_station_assignments SET status = 'in_progress',
    arrived_officer_ids = CASE WHEN v_user_id=ANY(arrived_officer_ids) THEN arrived_officer_ids ELSE array_append(arrived_officer_ids,v_user_id) END,$patch$;
 EXECUTE replace(v_definition,v_old,v_new);

 SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='submit_responder_contribution';
 v_old:='  INSERT INTO public.unit_reports';
 IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Submission function changed; review migration'; END IF;
 v_new:=$patch$  IF NOT (v_user_id=ANY(v_assignment.arrived_officer_ids)) THEN
    RAISE EXCEPTION 'arrival_required: Mark yourself as arrived before submitting an accomplishment report';
  END IF;
  INSERT INTO public.unit_reports$patch$;
 EXECUTE replace(v_definition,v_old,v_new);

 FOR v_id IN SELECT id FROM incidents WHERE status IN ('resolved','closed','cancelled','rejected') ORDER BY id LOOP
  PERFORM public.workflow_release_terminal_teams(v_id);
 END LOOP;
END $$;
COMMIT;
