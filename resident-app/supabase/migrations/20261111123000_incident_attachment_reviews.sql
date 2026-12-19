BEGIN;

CREATE TABLE public.incident_media_reviews (
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  media_url text NOT NULL,
  warning text CHECK (warning IN ('credibility','non_emergency','unavailable')),
  acknowledged boolean NOT NULL DEFAULT false,
  PRIMARY KEY (incident_id,actor_id,media_url)
);
ALTER TABLE public.incident_media_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.incident_media_reviews FROM anon,authenticated;

CREATE FUNCTION public.record_incident_media_review(
 p_incident_id uuid,p_actor_id uuid,p_media_urls text[],p_warning text,p_acknowledge boolean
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
   INSERT INTO incident_media_reviews(incident_id,actor_id,media_url,warning)
   SELECT p_incident_id,p_actor_id,url,p_warning FROM unnest(p_media_urls) AS media(url)
   ON CONFLICT(incident_id,actor_id,media_url) DO UPDATE SET warning=excluded.warning,
     acknowledged=incident_media_reviews.acknowledged AND
       incident_media_reviews.warning IS NOT DISTINCT FROM excluded.warning;
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.record_incident_media_review(uuid,uuid,text[],text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_incident_media_review(uuid,uuid,text[],text,boolean) TO service_role;

CREATE FUNCTION public.require_reviewed_resident_attachments()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE urls text[]; actor uuid;
BEGIN
 IF TG_TABLE_NAME='incident_messages' THEN
   IF NEW.sender_role<>'resident' THEN RETURN NEW; END IF;
   actor:=NEW.sender_id;
   urls:=NEW.media_urls;
 ELSE
   IF NEW.source NOT IN ('resident','citizen','agent_k') THEN RETURN NEW; END IF;
   actor:=NEW.author_id;
   SELECT array_agg(DISTINCT rtrim(parts[1],',.;)')) INTO urls
   FROM regexp_split_to_table(NEW.update_text,E'\n') AS line
   CROSS JOIN LATERAL regexp_matches(line,'https://[^[:space:],]+','g') AS parts
   WHERE btrim(line) ~ '^Attached (photo|follow-up|video) evidence:';
 END IF;
 IF EXISTS(SELECT 1 FROM unnest(urls) AS media(url) WHERE NOT EXISTS(
   SELECT 1 FROM incident_media_reviews r WHERE r.incident_id=NEW.incident_id
     AND r.actor_id=actor AND r.media_url=media.url AND (r.warning IS NULL OR r.acknowledged)
 )) THEN RAISE EXCEPTION 'Review and confirm attached media before sending' USING ERRCODE='22023';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.require_reviewed_resident_attachments() FROM PUBLIC,anon,authenticated;

CREATE TRIGGER require_reviewed_conversation_attachments BEFORE INSERT ON public.incident_messages
 FOR EACH ROW EXECUTE FUNCTION public.require_reviewed_resident_attachments();
CREATE TRIGGER require_reviewed_followup_attachments BEFORE INSERT ON public.incident_updates
 FOR EACH ROW EXECUTE FUNCTION public.require_reviewed_resident_attachments();

NOTIFY pgrst,'reload schema';
COMMIT;
