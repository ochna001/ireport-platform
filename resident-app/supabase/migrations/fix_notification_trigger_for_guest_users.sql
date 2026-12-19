-- Fix notification trigger to handle guest users who don't have profiles
-- This prevents foreign key constraint violations when notifying reporters

CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_body TEXT;
  agency_name TEXT;
  reporter_has_profile BOOLEAN;
BEGIN
  -- Only proceed if status actually changed and reporter exists
  IF OLD.status = NEW.status OR NEW.reporter_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Check if reporter has a profile (skip notification for guest users without profiles)
  SELECT EXISTS(
    SELECT 1 FROM public.profiles WHERE id = NEW.reporter_id
  ) INTO reporter_has_profile;
  
  IF NOT reporter_has_profile THEN
    -- Reporter is a guest user without profile, skip notification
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

  -- Insert notification for reporter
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

-- Trigger is already created, just updating the function
