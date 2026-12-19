BEGIN;

CREATE OR REPLACE FUNCTION public.workflow_project_assignment_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_station integer;
  v_actor uuid;
  v_action text := coalesce(NEW.action,NEW.reason,'assignment_updated');
  v_title text := 'Response team activity';
  v_body text;
BEGIN
  SELECT id INTO v_actor FROM profiles WHERE id=coalesce(NEW.actor_id,NEW.changed_by);
  v_station := coalesce(NEW.new_station_id,NEW.previous_station_id);

  IF v_action IN ('station_team_report_submitted','responder_contribution_submitted') THEN
    v_title := 'Field report submitted';
    IF v_station IS NULL THEN
      SELECT station_id INTO v_station FROM incident_station_assignments
      WHERE id=NEW.station_assignment_id AND incident_id=NEW.incident_id;
    END IF;
  END IF;

  v_body := CASE v_action
    WHEN 'incident_terminal_team_released' THEN 'Team and resources automatically released after incident completion'
    WHEN 'station_operational_team_released' THEN 'Station released the team for another incident'
    WHEN 'final_report_published' THEN 'Final report published'
    WHEN 'responder_contribution_submitted' THEN 'Field documentation was submitted for desk review'
    WHEN 'station_team_report_submitted' THEN 'Field documentation was submitted for desk review'
    WHEN 'support_team_dispatched' THEN 'Supporting response team assigned'
    WHEN 'responder_progress_updated' THEN 'Responder progress updated'
    WHEN 'lead_assignment_updated' THEN 'Lead response assignment updated'
    WHEN 'incident_reopened' THEN 'Incident reopened'
    WHEN 'reopened' THEN 'Incident reopened'
    WHEN 'supporting_team_released' THEN 'Supporting team released'
    ELSE 'Response assignment updated' END ||
    CASE WHEN NEW.notes IS NULL THEN '.' ELSE ': '||NEW.notes END;

  PERFORM workflow_store_activity('assignment:'||NEW.id,NEW.incident_id,'workflow_'||v_action,v_actor,NEW.created_at,
    jsonb_build_object('assignment_id',NEW.station_assignment_id,'before_state',NEW.before_state,'after_state',NEW.after_state,
      'notes',NEW.notes,'station_id',v_station),NEW.action='incident_terminal_team_released' AND v_actor IS NULL);
  INSERT INTO admin_notification_events(event_key,incident_id,title,body,created_at,station_ids,source_kind)
  VALUES('assignment:'||NEW.id,NEW.incident_id,v_title,v_body,NEW.created_at,
    CASE WHEN v_station IS NULL THEN '{}'::integer[] ELSE ARRAY[v_station] END,'assignment_history')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;

-- Relabel the existing events in place so timestamps and per-user read receipts survive.
UPDATE public.admin_notification_events n
SET title='Field report submitted',
    body='Field documentation was submitted for desk review' ||
      CASE WHEN h.notes IS NULL THEN '.' ELSE ': '||h.notes END,
    station_ids=CASE WHEN cardinality(n.station_ids)=0 AND a.station_id IS NOT NULL
      THEN ARRAY[a.station_id] ELSE n.station_ids END
FROM public.incident_assignment_history h
LEFT JOIN public.incident_station_assignments a
  ON a.id=h.station_assignment_id AND a.incident_id=h.incident_id
WHERE n.event_key='assignment:'||h.id AND n.incident_id=h.incident_id
  AND n.source_kind='assignment_history'
  AND coalesce(h.action,h.reason) IN ('station_team_report_submitted','responder_contribution_submitted');

COMMIT;
