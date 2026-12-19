-- Allow notifications for guest users who don't have profiles yet
-- This removes the foreign key constraint on recipient_id so guests can receive notifications

-- Drop the existing foreign key constraint
ALTER TABLE public.notifications 
DROP CONSTRAINT IF EXISTS notifications_recipient_id_fkey;

-- Add a new constraint that allows NULL or references profiles
-- This way, guest users can still receive notifications even without a profile
ALTER TABLE public.notifications
ADD CONSTRAINT notifications_recipient_id_fkey 
FOREIGN KEY (recipient_id) 
REFERENCES auth.users(id) ON DELETE CASCADE;

-- Add index for performance
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_user ON public.notifications(recipient_id);

-- Update the notification trigger to use auth.users instead of profiles
CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_body TEXT;
  agency_name TEXT;
BEGIN
  -- Only proceed if status actually changed and reporter exists
  IF OLD.status = NEW.status OR NEW.reporter_id IS NULL THEN
    RETURN NEW;
  END IF;

  agency_name := UPPER(COALESCE(NEW.agency_type, 'Agency'));

  -- Set notification message based on new status
  CASE NEW.status
    WHEN 'assigned' THEN
      notification_title := '🚔 Report Assigned';
      notification_body := 'Your ' || LOWER(COALESCE(NEW.agency_type, 'incident')) || 
        ' report has been assigned to a station and is being reviewed.';
    WHEN 'in_progress' THEN
      notification_title := '🚨 Responders On The Way';
      notification_body := agency_name || ' responders are now responding to your report at ' || 
        COALESCE(SUBSTRING(NEW.location_address FROM 1 FOR 50), 'your location') || '.';
    WHEN 'resolved' THEN
      notification_title := '✅ Incident Resolved';
      notification_body := 'Your ' || LOWER(COALESCE(NEW.agency_type, 'incident')) || 
        ' report has been resolved. Thank you for helping keep our community safe!';
    WHEN 'closed' THEN
      notification_title := '📋 Case Closed';
      notification_body := 'Your ' || LOWER(COALESCE(NEW.agency_type, 'incident')) || 
        ' report has been officially closed. You can view the final report in the app.';
    WHEN 'rejected' THEN
      notification_title := '❌ Report Rejected';
      notification_body := 'Your ' || LOWER(COALESCE(NEW.agency_type, 'incident')) || 
        ' report could not be processed. Please contact the station for more information.';
    ELSE
      notification_title := '📢 Status Update';
      notification_body := 'Your ' || LOWER(COALESCE(NEW.agency_type, 'incident')) || 
        ' report status changed to: ' || NEW.status;
  END CASE;

  -- Insert notification for reporter (now works for all auth.users, not just profiles)
  INSERT INTO public.notifications (
    recipient_id,
    incident_id,
    title,
    body,
    is_read,
    created_at
  ) VALUES (
    NEW.reporter_id,
    NEW.id,
    notification_title,
    notification_body,
    false,
    NOW()
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

COMMENT ON CONSTRAINT notifications_recipient_id_fkey ON public.notifications IS 'References auth.users instead of profiles to allow guest user notifications';
