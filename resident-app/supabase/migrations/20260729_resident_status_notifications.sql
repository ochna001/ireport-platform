-- Resident notifications represent meaningful public milestones only.
-- Internal routing/review states (ai_routing and pending) remain visible to
-- operators but must not create resident-facing noise.

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_recipient_event_key_uidx
  ON public.notifications (recipient_id, event_key)
  WHERE event_key IS NOT NULL;

-- This legacy trigger fires for every row update (including the same status
-- transition handled below) and is the source of the duplicate "Incident
-- Update" plus generic "updated by the response team" notifications.
DROP TRIGGER IF EXISTS notify_reporter_on_incident_update_trigger ON public.incidents;

CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_body TEXT;
  event_key_value TEXT;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.reporter_id IS NULL THEN
    RETURN NEW;
  END IF;

  CASE NEW.status
    WHEN 'assigned' THEN
      notification_title := 'Report Assigned';
      notification_body := 'An agency has accepted your report and is reviewing the details.';
    WHEN 'in_progress' THEN
      notification_title := 'Response In Progress';
      notification_body := 'The assigned agency is responding to your report.';
    WHEN 'responding' THEN
      notification_title := 'Responders At The Scene';
      notification_body := 'Responders are handling the incident at the reported location.';
    WHEN 'resolved' THEN
      notification_title := 'Incident Resolved';
      notification_body := 'The response to your reported incident has been completed.';
    WHEN 'closed' THEN
      notification_title := 'Report Closed';
      notification_body := 'Your report has been closed.';
    WHEN 'rejected' THEN
      notification_title := 'Report Needs Attention';
      notification_body := 'Your report could not be accepted. Open the report for more information.';
    WHEN 'cancelled' THEN
      notification_title := 'Report Cancelled';
      notification_body := 'Your report was cancelled.';
    ELSE
      RETURN NEW;
  END CASE;

  event_key_value := 'incident:' || NEW.id::text || ':resident-status:' || NEW.status;

  INSERT INTO public.notifications (
    recipient_id, incident_id, title, body, is_read, event_key, created_at
  ) VALUES (
    NEW.reporter_id, NEW.id, notification_title, notification_body, false, event_key_value, NOW()
  )
  ON CONFLICT (recipient_id, event_key) WHERE event_key IS NOT NULL DO NOTHING;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS on_incident_status_change ON public.incidents;

CREATE TRIGGER on_incident_status_change
AFTER UPDATE ON public.incidents
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.notify_reporter_on_status_change();
