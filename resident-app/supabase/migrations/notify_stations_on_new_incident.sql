-- =====================================================
-- Notify Stations/Desk Officers When New Incident is Reported
-- =====================================================
-- This trigger notifies all Desk Officers at the assigned station
-- when a new incident is created or assigned to their station.
-- =====================================================

-- Function: Notify station officers when a new incident is created
CREATE OR REPLACE FUNCTION public.notify_station_on_new_incident()
RETURNS TRIGGER AS $$
DECLARE
  officer_record RECORD;
  notification_title TEXT;
  notification_body TEXT;
  agency_name TEXT;
  station_name TEXT;
BEGIN
  -- Only proceed for new incidents (INSERT) or when station is assigned (UPDATE with new station)
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.assigned_station_id IS NOT NULL AND (OLD.assigned_station_id IS NULL OR OLD.assigned_station_id != NEW.assigned_station_id)) THEN
    
    -- Get agency name
    agency_name := UPPER(COALESCE(NEW.agency_type, 'INCIDENT'));
    
    -- Get station name if assigned
    IF NEW.assigned_station_id IS NOT NULL THEN
      SELECT name INTO station_name
      FROM public.agency_stations
      WHERE id = NEW.assigned_station_id;
    END IF;
    
    -- Set notification message
    notification_title := '🚨 New ' || agency_name || ' Report';
    notification_body := 'New incident reported at ' || 
      COALESCE(SUBSTRING(NEW.location_address FROM 1 FOR 60), 'Unknown location') || 
      '. Reporter: ' || COALESCE(NEW.reporter_name, 'Anonymous') || '.';
    
    -- Notify all Desk Officers and Chiefs at the assigned station
    IF NEW.assigned_station_id IS NOT NULL THEN
      FOR officer_record IN
        SELECT p.id
        FROM public.profiles p
        WHERE p.station_id = NEW.assigned_station_id
          AND p.role IN ('Desk Officer', 'Chief')
          AND p.id != COALESCE(NEW.reporter_id, '00000000-0000-0000-0000-000000000000'::uuid)
      LOOP
        INSERT INTO public.notifications (
          recipient_id,
          incident_id,
          title,
          body,
          is_read,
          created_at
        ) VALUES (
          officer_record.id,
          NEW.id,
          notification_title,
          notification_body,
          false,
          NOW()
        );
      END LOOP;
    ELSE
      -- If no station assigned yet, notify all Desk Officers of the matching agency
      FOR officer_record IN
        SELECT p.id
        FROM public.profiles p
        JOIN public.agencies a ON p.agency_id = a.id
        WHERE LOWER(a.short_name) = LOWER(NEW.agency_type)
          AND p.role IN ('Desk Officer', 'Chief')
          AND p.id != COALESCE(NEW.reporter_id, '00000000-0000-0000-0000-000000000000'::uuid)
      LOOP
        INSERT INTO public.notifications (
          recipient_id,
          incident_id,
          title,
          body,
          is_read,
          created_at
        ) VALUES (
          officer_record.id,
          NEW.id,
          notification_title,
          notification_body,
          false,
          NOW()
        );
      END LOOP;
    END IF;
    
  END IF;
  
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Drop existing trigger if exists
DROP TRIGGER IF EXISTS notify_station_on_incident_insert ON public.incidents;
DROP TRIGGER IF EXISTS notify_station_on_incident_update ON public.incidents;

-- Create trigger for new incidents
CREATE TRIGGER notify_station_on_incident_insert
AFTER INSERT ON public.incidents
FOR EACH ROW
EXECUTE FUNCTION public.notify_station_on_new_incident();

-- Create trigger for station assignment updates
CREATE TRIGGER notify_station_on_incident_update
AFTER UPDATE ON public.incidents
FOR EACH ROW
WHEN (NEW.assigned_station_id IS DISTINCT FROM OLD.assigned_station_id)
EXECUTE FUNCTION public.notify_station_on_new_incident();

-- =====================================================
-- Notify Reporter on Status Changes (Enhanced)
-- =====================================================
-- This ensures reporters get notified for ALL status changes
-- including: assigned, in_progress, resolved, closed
-- =====================================================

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
    WHEN 'ai_routing' THEN
      notification_title := '🤖 Analyzing Your Report';
      notification_body := 'Your fast report is being analyzed and routed to the appropriate agency.';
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

-- Drop and recreate the status change trigger
DROP TRIGGER IF EXISTS on_incident_status_change ON public.incidents;

CREATE TRIGGER on_incident_status_change
AFTER UPDATE ON public.incidents
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.notify_reporter_on_status_change();

-- =====================================================
-- Notify Assigned Officers on Assignment
-- =====================================================
-- When officers are assigned to an incident, notify them
-- =====================================================

CREATE OR REPLACE FUNCTION public.notify_officers_on_assignment()
RETURNS TRIGGER AS $$
DECLARE
  officer_id UUID;
  notification_title TEXT;
  notification_body TEXT;
  old_officers UUID[];
  new_officers UUID[];
  added_officers UUID[];
  removed_officers UUID[];
BEGIN
  -- Get old and new officer arrays
  old_officers := COALESCE(OLD.assigned_officer_ids, ARRAY[]::UUID[]);
  new_officers := COALESCE(NEW.assigned_officer_ids, ARRAY[]::UUID[]);
  
  -- Find newly added officers
  added_officers := ARRAY(
    SELECT unnest(new_officers)
    EXCEPT
    SELECT unnest(old_officers)
  );
  
  -- Find removed officers
  removed_officers := ARRAY(
    SELECT unnest(old_officers)
    EXCEPT
    SELECT unnest(new_officers)
  );
  
  -- Notify newly assigned officers
  IF array_length(added_officers, 1) > 0 THEN
    notification_title := '🚔 New Assignment';
    notification_body := 'You have been assigned to a ' || 
      UPPER(COALESCE(NEW.agency_type, 'incident')) || ' incident at ' || 
      COALESCE(SUBSTRING(NEW.location_address FROM 1 FOR 50), 'Unknown location') || '.';
    
    FOREACH officer_id IN ARRAY added_officers
    LOOP
      INSERT INTO public.notifications (
        recipient_id,
        incident_id,
        title,
        body,
        is_read,
        created_at
      ) VALUES (
        officer_id,
        NEW.id,
        notification_title,
        notification_body,
        false,
        NOW()
      );
    END LOOP;
  END IF;
  
  -- Notify removed officers
  IF array_length(removed_officers, 1) > 0 THEN
    notification_title := '📋 Unassigned';
    notification_body := 'You have been unassigned from incident #' || 
      SUBSTRING(NEW.id::TEXT FROM 1 FOR 8) || '.';
    
    FOREACH officer_id IN ARRAY removed_officers
    LOOP
      INSERT INTO public.notifications (
        recipient_id,
        incident_id,
        title,
        body,
        is_read,
        created_at
      ) VALUES (
        officer_id,
        NEW.id,
        notification_title,
        notification_body,
        false,
        NOW()
      );
    END LOOP;
  END IF;
  
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Drop and recreate the officer assignment trigger
DROP TRIGGER IF EXISTS on_officer_assignment_change ON public.incidents;

CREATE TRIGGER on_officer_assignment_change
AFTER UPDATE ON public.incidents
FOR EACH ROW
WHEN (OLD.assigned_officer_ids IS DISTINCT FROM NEW.assigned_officer_ids)
EXECUTE FUNCTION public.notify_officers_on_assignment();

-- =====================================================
-- Comments for documentation
-- =====================================================
COMMENT ON FUNCTION public.notify_station_on_new_incident() IS 'Notifies Desk Officers and Chiefs at the assigned station when a new incident is reported';
COMMENT ON FUNCTION public.notify_reporter_on_status_change() IS 'Notifies the reporter when their incident status changes (ai_routing, assigned, in_progress, resolved, closed, rejected)';
COMMENT ON FUNCTION public.notify_officers_on_assignment() IS 'Notifies officers when they are assigned or unassigned from an incident';
