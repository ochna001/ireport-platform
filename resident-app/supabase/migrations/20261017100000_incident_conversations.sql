BEGIN;

-- Human conversation is deliberately separate from incident evidence and AI turns.
CREATE TABLE public.incident_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_role text NOT NULL CHECK (sender_role IN ('resident', 'dispatcher')),
  client_message_id uuid NOT NULL,
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  media_urls text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(btrim(body)) > 0 OR cardinality(media_urls) > 0),
  CHECK (cardinality(media_urls) <= 4),
  UNIQUE (incident_id, sender_id, client_message_id)
);
CREATE INDEX incident_messages_thread ON public.incident_messages(incident_id, created_at, id);
ALTER TABLE public.incident_messages ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.incident_chat_can_access(p_incident_id uuid, p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT p_actor_id IS NOT NULL AND EXISTS (
   SELECT 1 FROM incidents i
   WHERE i.id=p_incident_id AND i.reporter_id IS NOT NULL AND (
     i.reporter_id=p_actor_id OR EXISTS(SELECT 1 FROM profiles p WHERE p.id=p_actor_id AND (
     p.role='Admin' OR p.email='pin-admin@system.ireport.local' OR
     (p.role IN ('Chief','Desk Officer') AND (
       workflow_actor_is_dispatcher(i.id,p.id) OR p.station_id=i.assigned_station_id OR
       EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.station_id=p.station_id) OR
       EXISTS(SELECT 1 FROM backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged')
         AND workflow_actor_is_station_dispatcher(b.target_station_id,p.id))
     ))))
   )
 );
$$;
REVOKE ALL ON FUNCTION public.incident_chat_can_access(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.incident_chat_can_access(uuid,uuid) TO authenticated,service_role;
CREATE POLICY incident_messages_read ON public.incident_messages FOR SELECT TO authenticated
 USING (public.incident_chat_can_access(incident_id,auth.uid()));
GRANT SELECT ON public.incident_messages TO authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.incident_messages FROM anon,authenticated;

CREATE FUNCTION public.get_incident_messages(p_incident_id uuid,p_actor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE u uuid:=auth.uid(); result jsonb;
BEGIN
 IF auth.role()='service_role' THEN u:=p_actor_id; END IF;
 IF NOT incident_chat_can_access(p_incident_id,u) THEN
   RAISE EXCEPTION 'Conversation is not available to this account' USING ERRCODE='42501';
 END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at,x.id),'[]') INTO result FROM (
   SELECT 'chat:'||m.id::text id,m.body,m.media_urls,m.sender_role,m.sender_id,m.created_at,false legacy,m.client_message_id
   FROM incident_messages m WHERE m.incident_id=p_incident_id
   UNION ALL
   SELECT 'update:'||v.id::text,v.update_text,'{}'::text[],
     CASE WHEN v.source='dispatcher' THEN 'dispatcher'
          WHEN v.source IN ('resident','citizen') THEN 'resident' ELSE 'agent_k' END,
     v.author_id,v.created_at,true,NULL::uuid
   FROM incident_updates v WHERE v.incident_id=p_incident_id AND v.visible_to_reporter
     AND v.source IN ('dispatcher','resident','citizen','agent_k')
 ) x;
 RETURN result;
END $$;

CREATE FUNCTION public.send_incident_message(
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
 SELECT CASE WHEN reporter_id=u THEN 'resident' ELSE 'dispatcher' END INTO role_label
 FROM incidents WHERE id=p_incident_id;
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
     SELECT i.reporter_id AS id FROM incidents i WHERE i.id=p_incident_id
       AND role_label='dispatcher' AND i.reporter_id<>u
     UNION
     SELECT p.id FROM profiles p WHERE p.id<>u AND role_label='resident'
       AND p.role IN ('Admin','Chief','Desk Officer') AND incident_chat_can_access(p_incident_id,p.id)
   LOOP
     INSERT INTO notifications(recipient_id,incident_id,title,body,is_read,event_key,created_at)
     VALUES(recipient.id,p_incident_id,
       CASE WHEN role_label='resident' THEN 'Resident message' ELSE 'Dispatcher message' END,
       CASE WHEN length(m.body)>0 THEN left(m.body,180) ELSE 'Sent a photo' END,false,
       'incident:'||p_incident_id::text||':chat:'||m.id::text||':'||recipient.id::text,m.created_at);
   END LOOP;
 END IF;
 RETURN jsonb_build_object('id','chat:'||m.id::text,'body',m.body,'media_urls',m.media_urls,
   'sender_role',m.sender_role,'sender_id',m.sender_id,'created_at',m.created_at,'legacy',false);
END $$;

REVOKE ALL ON FUNCTION public.get_incident_messages(uuid,uuid),public.send_incident_message(uuid,uuid,text,text[],uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_incident_messages(uuid,uuid),public.send_incident_message(uuid,uuid,text,text[],uuid) TO authenticated,service_role;

DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN
   ALTER PUBLICATION supabase_realtime ADD TABLE public.incident_messages;
 END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
