BEGIN;

CREATE FUNCTION public.is_default_mdrrmo_desk(p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM profiles p
   JOIN agency_stations s ON s.id=p.station_id AND s.agency_id=p.agency_id
   JOIN agencies a ON a.id=s.agency_id
   WHERE p.id=p_actor AND lower(a.short_name) IN ('mdrrmo','pdrrmo')
     AND s.intake_enabled AND p.role IN ('Chief','Desk Officer','DeskOfficer')
     AND NOT coalesce(p.account_disabled,false));
$$;
REVOKE ALL ON FUNCTION public.is_default_mdrrmo_desk(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.intake_actor_can_read(p_incident uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT intake_actor_is_main(p_actor)
 OR EXISTS(SELECT 1 FROM incident_intake_routes r WHERE r.incident_id=p_incident
  AND (workflow_actor_is_station_dispatcher(r.owner_station_id,p_actor)
    OR workflow_actor_is_station_dispatcher(r.target_station_id,p_actor)))
 OR (is_default_mdrrmo_desk(p_actor) AND EXISTS (
   SELECT 1 FROM incidents i WHERE i.id=p_incident AND i.assigned_station_id IS NULL
     AND i.status IN ('pending','received','ai_routing')
 ));
$$;

CREATE FUNCTION public.list_mdrrmo_default_intake(p_station_ids integer[])
RETURNS TABLE(incident_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT i.id FROM incidents i WHERE i.assigned_station_id IS NULL AND i.status IN ('pending','received','ai_routing')
 AND EXISTS(SELECT 1 FROM agency_stations s JOIN agencies a ON a.id=s.agency_id
   WHERE s.id=ANY(p_station_ids) AND s.intake_enabled AND lower(a.short_name) IN ('mdrrmo','pdrrmo'))
 ORDER BY i.id;
$$;
REVOKE ALL ON FUNCTION public.list_mdrrmo_default_intake(integer[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_mdrrmo_default_intake(integer[]) TO service_role;

CREATE FUNCTION public.mark_admin_incident_notifications_read(p_actor_id uuid,p_incident_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 INSERT INTO admin_notification_reads(actor_id,event_id)
 SELECT p_actor_id,e.id FROM admin_notification_events e
 WHERE e.incident_id=p_incident_id AND NOT e.initial_read AND workflow_admin_event_allowed(p_actor_id,e)
 ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.mark_admin_incident_notifications_read(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mark_admin_incident_notifications_read(uuid,uuid) TO authenticated,service_role;


-- Use one visibility rule for the feed, unread count and mark-as-read.
CREATE OR REPLACE FUNCTION public.workflow_admin_event_allowed(p_actor uuid,p_event public.admin_notification_events)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS (
   SELECT 1 FROM profiles p
   WHERE p.id=p_actor AND NOT coalesce(p.account_disabled,false)
     AND (p.email='pin-admin@system.ireport.local' OR p.role IN ('Admin','Chief','Desk Officer','DeskOfficer'))
     AND CASE
       WHEN p_event.source_kind='intake' THEN p.role='Admin' OR p.email='pin-admin@system.ireport.local' OR is_default_mdrrmo_desk(p.id)
       WHEN p_event.title IN ('Resident message','Dispatcher message','Responder message') THEN
         p.id=ANY(p_event.recipient_ids) AND incident_chat_can_access(p_event.incident_id,p.id)
       WHEN p_event.source_kind='notification' AND cardinality(p_event.recipient_ids)>0 THEN
         p.id=ANY(p_event.recipient_ids)
       ELSE p.email='pin-admin@system.ireport.local' OR p.role='Admin'
         OR p.station_id=ANY(p_event.station_ids)
         OR (cardinality(p_event.station_ids)=0 AND EXISTS (
           SELECT 1 FROM incident_station_assignments a
           WHERE a.incident_id=p_event.incident_id AND a.station_id=p.station_id
         ))
     END
 );
$$;

CREATE FUNCTION public.notify_admin_of_new_unassigned_report()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 INSERT INTO admin_notification_events(event_key,incident_id,title,body,created_at,source_kind)
 VALUES('intake:'||NEW.id,NEW.id,'New report received','Awaiting agency and station assignment.',NEW.created_at,'intake')
 ON CONFLICT(event_key) DO NOTHING;
 RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.notify_admin_of_new_unassigned_report() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER admin_unassigned_report_notification AFTER INSERT ON public.incidents
 FOR EACH ROW WHEN (NEW.assigned_station_id IS NULL AND NEW.status IN ('pending','received','ai_routing'))
 EXECUTE FUNCTION public.notify_admin_of_new_unassigned_report();

-- Bring existing queue items into the feed without creating a burst of unread alerts.
INSERT INTO public.admin_notification_events(event_key,incident_id,title,body,created_at,initial_read,source_kind)
SELECT 'intake:'||i.id,i.id,'New report received','Awaiting agency and station assignment.',i.created_at,true,'intake'
FROM public.incidents i WHERE i.assigned_station_id IS NULL AND i.status IN ('pending','received','ai_routing')
ON CONFLICT(event_key) DO NOTHING;

NOTIFY pgrst,'reload schema';
COMMIT;
