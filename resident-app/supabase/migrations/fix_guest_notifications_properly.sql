-- Properly handle guest user notifications by making reporter_id optional
-- and only sending notifications when reporter_id exists in auth.users

-- Update the notification trigger to check if user exists before inserting
CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_body TEXT;
  agency_name TEXT;
  user_exists BOOLEAN;
BEGIN
  -- Only proceed if status actually changed
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  -- Skip if no reporter_id (true guest without auth)
  IF NEW.reporter_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Check if reporter exists in auth.users (not just profiles)
  SELECT EXISTS(
    SELECT 1 FROM auth.users WHERE id = NEW.reporter_id
  ) INTO user_exists;
  
  -- Skip notification if user doesn't exist in auth
  IF NOT user_exists THEN
    RAISE NOTICE 'Skipping notification for non-existent user: %', NEW.reporter_id;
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

  -- Insert notification (user exists in auth.users)
  BEGIN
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
  EXCEPTION WHEN foreign_key_violation THEN
    -- Log and skip if FK constraint still fails
    RAISE NOTICE 'Foreign key violation inserting notification for user: %', NEW.reporter_id;
  END;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

COMMENT ON FUNCTION public.notify_reporter_on_status_change() IS 'Notifies reporters on status changes, but only if they exist in auth.users';
