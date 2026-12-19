-- Keep one in-app notification per recipient and status transition.
-- Push delivery should consume the notification row; it must not create another row.

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_recipient_event_key_uidx
  ON public.notifications (recipient_id, event_key)
  WHERE event_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_body TEXT;
  transition_key TEXT;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.reporter_id IS NULL THEN
    RETURN NEW;
  END IF;

  transition_key := 'incident:' || NEW.id::text || ':status:' || COALESCE(OLD.status, 'none') || '->' || NEW.status;

  CASE NEW.status
    WHEN 'assigned' THEN
      notification_title := 'Report Assigned';
      notification_body := 'Your report has been assigned to a station and is being reviewed.';
    WHEN 'in_progress' THEN
      notification_title := 'Responders On The Way';
      notification_body := 'Responders are now on their way to the incident location.';
    WHEN 'resolved' THEN
      notification_title := 'Incident Resolved';
      notification_body := 'Your reported incident has been resolved.';
    WHEN 'closed' THEN
      notification_title := 'Report Closed';
      notification_body := 'Your report has been closed.';
    WHEN 'rejected' THEN
      notification_title := 'Report Rejected';
      notification_body := 'Your report could not be processed. Please review the report details.';
    ELSE
      notification_title := 'Status Update';
      notification_body := 'Your report status changed to: ' || NEW.status;
  END CASE;

  INSERT INTO public.notifications (
    recipient_id, incident_id, title, body, is_read, event_key, created_at
  ) VALUES (
    NEW.reporter_id, NEW.id, notification_title, notification_body, false, transition_key, NOW()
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
