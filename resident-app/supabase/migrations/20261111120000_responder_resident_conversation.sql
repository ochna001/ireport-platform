BEGIN;

ALTER TABLE public.incident_messages DROP CONSTRAINT incident_messages_sender_role_check;
ALTER TABLE public.incident_messages ADD CONSTRAINT incident_messages_sender_role_check
  CHECK (sender_role IN ('resident', 'dispatcher', 'responder'));

CREATE FUNCTION public.incident_chat_responder_is_assigned(p_incident_id uuid,p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS (
   SELECT 1 FROM profiles p
   JOIN incident_station_assignments a ON a.station_id=p.station_id AND a.agency_id=p.agency_id
   JOIN incidents i ON i.id=a.incident_id
   WHERE p.id=p_actor_id AND p.role='Field Officer' AND NOT coalesce(p.account_disabled,false)
     AND a.incident_id=p_incident_id AND p.id=ANY(a.assigned_officer_ids)
     AND a.status IN ('accepted','assigned','in_progress')
     AND a.operational_released_at IS NULL
     AND i.status NOT IN ('closed','rejected','cancelled')
 );
$$;
REVOKE ALL ON FUNCTION public.incident_chat_responder_is_assigned(uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.incident_chat_can_access(p_incident_id uuid,p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT p_actor_id IS NOT NULL AND EXISTS(SELECT 1 FROM incidents i WHERE i.id=p_incident_id AND i.reporter_id IS NOT NULL
  AND (CASE
   WHEN EXISTS(SELECT 1 FROM profiles p WHERE p.id=p_actor_id AND p.role='Field Officer')
   THEN incident_chat_responder_is_assigned(i.id,p_actor_id)
   ELSE i.reporter_id=p_actor_id OR intake_actor_can_read(i.id,p_actor_id) OR workflow_actor_is_dispatcher(i.id,p_actor_id)
   OR EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND workflow_actor_is_station_dispatcher(a.station_id,p_actor_id))
   OR EXISTS(SELECT 1 FROM backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged') AND workflow_actor_is_station_dispatcher(b.target_station_id,p_actor_id)) END));
$$;

CREATE OR REPLACE FUNCTION public.send_incident_message(
 p_incident_id uuid,p_client_message_id uuid,p_body text DEFAULT '',
 p_media_urls text[] DEFAULT '{}',p_actor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE u uuid:=auth.uid(); role_label text; m incident_messages; recipient record;
BEGIN
 IF auth.role()='service_role' THEN u:=p_actor_id; END IF;
 IF NOT incident_chat_can_access(p_incident_id,u) THEN
   RAISE EXCEPTION 'Conversation is not available to this account' USING ERRCODE='42501';
 END IF;
 IF p_client_message_id IS NULL OR length(coalesce(p_body,''))>2000 OR
    (length(btrim(coalesce(p_body,'')))=0 AND cardinality(coalesce(p_media_urls,'{}'))=0) OR
    cardinality(coalesce(p_media_urls,'{}'))>4 OR
    EXISTS(SELECT 1 FROM unnest(p_media_urls) url WHERE url IS NULL OR url !~ '^https://') THEN
   RAISE EXCEPTION 'Enter a message of up to 2000 characters or attach a photo' USING ERRCODE='22023';
 END IF;
 SELECT CASE WHEN i.reporter_id=u THEN 'resident'
   WHEN p.role='Field Officer' THEN 'responder' ELSE 'dispatcher' END INTO role_label
 FROM incidents i LEFT JOIN profiles p ON p.id=u WHERE i.id=p_incident_id;
 INSERT INTO incident_messages(incident_id,sender_id,sender_role,client_message_id,body,media_urls)
 VALUES(p_incident_id,u,role_label,p_client_message_id,btrim(coalesce(p_body,'')),coalesce(p_media_urls,'{}'))
 ON CONFLICT(incident_id,sender_id,client_message_id) DO NOTHING RETURNING * INTO m;
 IF m.id IS NULL THEN
   SELECT * INTO m FROM incident_messages WHERE incident_id=p_incident_id AND sender_id=u AND client_message_id=p_client_message_id;
   IF m.body IS DISTINCT FROM btrim(coalesce(p_body,'')) OR m.media_urls IS DISTINCT FROM coalesce(p_media_urls,'{}') THEN
     RAISE EXCEPTION 'This message identifier was already used for different content' USING ERRCODE='22023';
   END IF;
 ELSE
   -- Notification and message commit together. Retrying does not notify twice.
   FOR recipient IN
     SELECT i.reporter_id AS id FROM incidents i WHERE i.id=p_incident_id AND i.reporter_id<>u
     UNION
     SELECT p.id FROM profiles p
     WHERE p.id<>u AND NOT coalesce(p.account_disabled,false)
       AND (p.role IN ('Chief','Desk Officer','DeskOfficer','Admin','Field Officer')
         OR p.email='pin-admin@system.ireport.local')
       AND incident_chat_can_access(p_incident_id,p.id)
   LOOP
     INSERT INTO notifications(recipient_id,incident_id,title,body,is_read,event_key,created_at)
     VALUES(recipient.id,p_incident_id,
       CASE role_label WHEN 'resident' THEN 'Resident message'
         WHEN 'responder' THEN 'Responder message' ELSE 'Dispatcher message' END,
       'Open the incident conversation to view the new message.',false,
       'incident:'||p_incident_id::text||':chat:'||m.id::text||':'||recipient.id::text,m.created_at);
   END LOOP;
 END IF;
 RETURN jsonb_build_object('id','chat:'||m.id::text,'body',m.body,'media_urls',m.media_urls,
   'sender_role',m.sender_role,'sender_id',m.sender_id,'created_at',m.created_at,'legacy',false);
END $$;


NOTIFY pgrst,'reload schema';
COMMIT;
