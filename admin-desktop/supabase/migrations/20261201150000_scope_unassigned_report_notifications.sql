BEGIN;

-- The generic receipt belongs to the general review desk only while the
-- report has no station. Routing generates its own station-specific updates.
-- The feed, counts and read operations all use this visibility rule.
CREATE OR REPLACE FUNCTION public.workflow_admin_event_allowed(
  p_actor uuid, p_event public.admin_notification_events
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = p_actor AND NOT coalesce(p.account_disabled, false)
      AND (p.email = 'pin-admin@system.ireport.local' OR p.role IN ('Admin', 'Chief', 'Desk Officer', 'DeskOfficer'))
      AND CASE
        WHEN p_event.source_kind = 'intake' THEN
          p.role = 'Admin' OR p.email = 'pin-admin@system.ireport.local'
          OR (
            is_default_mdrrmo_desk(p.id)
            AND EXISTS (
              SELECT 1 FROM dispatch_review_settings cfg
              WHERE cfg.id AND cfg.general_station_id = p.station_id
            )
            AND EXISTS (
              SELECT 1 FROM incidents i
              WHERE i.id = p_event.incident_id
                AND i.status IN ('pending', 'received', 'ai_routing')
                AND i.assigned_station_id IS NULL
                AND i.assigned_officer_id IS NULL
                AND cardinality(coalesce(i.assigned_officer_ids, '{}')) = 0
                AND NOT EXISTS (
                  SELECT 1 FROM incident_intake_routes route
                  WHERE route.incident_id = i.id
                    AND (route.owner_station_id IS NOT NULL OR route.target_station_id IS NOT NULL)
                )
            )
          )
        WHEN p_event.title IN ('Resident message', 'Dispatcher message', 'Responder message') THEN
          p.id = ANY(p_event.recipient_ids) AND incident_chat_can_access(p_event.incident_id, p.id)
        WHEN p_event.source_kind = 'notification' AND cardinality(p_event.recipient_ids) > 0 THEN
          p.id = ANY(p_event.recipient_ids)
        ELSE p.email = 'pin-admin@system.ireport.local' OR p.role = 'Admin'
          OR p.station_id = ANY(p_event.station_ids)
          OR (cardinality(p_event.station_ids) = 0 AND EXISTS (
            SELECT 1 FROM incident_station_assignments a
            WHERE a.incident_id = p_event.incident_id AND a.station_id = p.station_id
          ))
      END
  );
$$;

COMMIT;
