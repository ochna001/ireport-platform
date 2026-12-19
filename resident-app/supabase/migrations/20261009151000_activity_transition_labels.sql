BEGIN;
CREATE OR REPLACE FUNCTION public.workflow_record_status_history(p_incident_id uuid,p_status text,p_notes text,
 p_actor_id uuid,p_changed_at timestamptz) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 UPDATE incident_status_history SET changed_by=coalesce(p_actor_id::text,changed_by),
   notes=coalesce(p_notes,notes),actor_provenance=CASE WHEN p_actor_id IS NULL THEN actor_provenance ELSE 'verified_workflow' END
 WHERE incident_id=p_incident_id AND status=p_status AND changed_at=p_changed_at AND superseded_by IS NULL;
 IF NOT FOUND THEN
  -- Assignment edits and publication are recorded separately; do not invent a status transition.
  IF p_status IS NOT DISTINCT FROM (SELECT status FROM incident_status_history WHERE incident_id=p_incident_id
     AND superseded_by IS NULL ORDER BY changed_at DESC,id DESC LIMIT 1) THEN RETURN; END IF;
  INSERT INTO incident_status_history(incident_id,status,notes,changed_by,changed_at,actor_provenance)
  VALUES(p_incident_id,p_status,p_notes,coalesce(p_actor_id::text,'Unrecorded'),p_changed_at,
   CASE WHEN p_actor_id IS NULL THEN 'unrecorded' ELSE 'verified_workflow' END);
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.workflow_project_assignment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_station integer; v_actor uuid; v_body text; BEGIN
 SELECT id INTO v_actor FROM profiles WHERE id=coalesce(NEW.actor_id,NEW.changed_by);
 v_station:=coalesce(NEW.new_station_id,NEW.previous_station_id);
 v_body:=CASE coalesce(NEW.action,NEW.reason,'assignment_updated')
  WHEN 'incident_terminal_team_released' THEN 'Team and resources automatically released after incident completion'
  WHEN 'station_operational_team_released' THEN 'Station released the team for another incident'
  WHEN 'final_report_published' THEN 'Final report published'
  WHEN 'responder_contribution_submitted' THEN 'Responder report submitted'
  WHEN 'support_team_dispatched' THEN 'Supporting response team assigned'
  WHEN 'responder_progress_updated' THEN 'Responder progress updated'
  WHEN 'lead_assignment_updated' THEN 'Lead response assignment updated'
  WHEN 'incident_reopened' THEN 'Incident reopened'
  WHEN 'reopened' THEN 'Incident reopened'
  WHEN 'supporting_team_released' THEN 'Supporting team released'
  ELSE 'Response assignment updated' END||
  CASE WHEN NEW.notes IS NULL THEN '.' ELSE ': '||NEW.notes END;
 PERFORM workflow_store_activity('assignment:'||NEW.id,NEW.incident_id,'workflow_'||coalesce(NEW.action,NEW.reason,'assignment_updated'),v_actor,NEW.created_at,
  jsonb_build_object('assignment_id',NEW.station_assignment_id,'before_state',NEW.before_state,'after_state',NEW.after_state,
    'notes',NEW.notes,'station_id',v_station),NEW.action='incident_terminal_team_released' AND v_actor IS NULL);
 INSERT INTO admin_notification_events(event_key,incident_id,title,body,created_at,station_ids,source_kind)
 VALUES('assignment:'||NEW.id,NEW.incident_id,'Response team activity',v_body,NEW.created_at,
   CASE WHEN v_station IS NULL THEN '{}'::integer[] ELSE ARRAY[v_station] END,'assignment_history') ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
COMMIT;
