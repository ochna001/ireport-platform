BEGIN;

ALTER TABLE public.incident_media_reviews ADD COLUMN photo_provenance jsonb
  CHECK (jsonb_typeof(photo_provenance) = 'object');
GRANT SELECT ON public.incident_media_reviews TO service_role;

DROP FUNCTION public.record_incident_media_review(uuid,uuid,text[],text,boolean);
CREATE FUNCTION public.record_incident_media_review(
 p_incident_id uuid,p_actor_id uuid,p_media_urls text[],p_warning text,p_acknowledge boolean,
 p_photo_provenance_by_url jsonb DEFAULT '{}'::jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE affected integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM incidents WHERE id=p_incident_id AND reporter_id=p_actor_id) THEN
   RAISE EXCEPTION 'Report unavailable' USING ERRCODE='42501';
 END IF;
 IF p_acknowledge THEN
   UPDATE incident_media_reviews SET acknowledged=true
   WHERE incident_id=p_incident_id AND actor_id=p_actor_id AND media_url=ANY(p_media_urls);
   GET DIAGNOSTICS affected=ROW_COUNT;
   IF affected<>cardinality(p_media_urls) THEN
     RAISE EXCEPTION 'Review these attachments before acknowledging the warning' USING ERRCODE='22023';
   END IF;
 ELSE
   INSERT INTO incident_media_reviews(incident_id,actor_id,media_url,warning,photo_provenance)
   SELECT p_incident_id,p_actor_id,url,p_warning,p_photo_provenance_by_url -> url
   FROM unnest(p_media_urls) AS media(url)
   ON CONFLICT(incident_id,actor_id,media_url) DO UPDATE SET warning=excluded.warning,
     acknowledged=incident_media_reviews.acknowledged AND
       incident_media_reviews.warning IS NOT DISTINCT FROM excluded.warning,
     photo_provenance=coalesce(incident_media_reviews.photo_provenance,excluded.photo_provenance);
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.record_incident_media_review(uuid,uuid,text[],text,boolean,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_incident_media_review(uuid,uuid,text[],text,boolean,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.get_incident_messages(p_incident_id uuid,p_actor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE u uuid:=auth.uid(); result jsonb;
BEGIN
 IF auth.role()='service_role' THEN u:=p_actor_id; END IF;
 IF NOT incident_chat_can_access(p_incident_id,u) THEN
   RAISE EXCEPTION 'Conversation is not available to this account' USING ERRCODE='42501';
 END IF;
 WITH messages AS (
   SELECT 'chat:'||m.id::text id,m.body,m.media_urls,m.sender_role,m.sender_id,m.created_at,
          false legacy,m.client_message_id,m.media_urls AS attachment_urls
   FROM incident_messages m WHERE m.incident_id=p_incident_id
   UNION ALL
   SELECT 'update:'||v.id::text,v.update_text,'{}'::text[],
     CASE WHEN v.source='dispatcher' THEN 'dispatcher'
          WHEN v.source IN ('resident','citizen') THEN 'resident' ELSE 'agent_k' END,
     v.author_id,v.created_at,true,NULL::uuid,
     ARRAY(SELECT DISTINCT rtrim(parts[1],',.;)')
       FROM regexp_split_to_table(v.update_text,E'\n') AS line
       CROSS JOIN LATERAL regexp_matches(line,'https://[^[:space:],]+','g') AS parts
       WHERE v.source IN ('resident','citizen') AND btrim(line) ~ '^Attached (photo|follow-up) evidence:')
   FROM incident_updates v WHERE v.incident_id=p_incident_id AND v.visible_to_reporter
     AND v.source IN ('dispatcher','resident','citizen','agent_k')
 )
 SELECT coalesce(jsonb_agg(
   (to_jsonb(m) - 'attachment_urls') || jsonb_build_object('photo_provenance_by_url', p.metadata)
   ORDER BY m.created_at,m.id
 ),'[]') INTO result
 FROM messages m CROSS JOIN LATERAL (
   SELECT coalesce(jsonb_object_agg(r.media_url,r.photo_provenance),'{}') AS metadata
   FROM incident_media_reviews r
   WHERE m.sender_role='resident' AND r.incident_id=p_incident_id AND r.actor_id=m.sender_id
     AND r.media_url=ANY(m.attachment_urls) AND r.photo_provenance IS NOT NULL
 ) p;
 RETURN result;
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
