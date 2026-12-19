BEGIN;

-- Additive: older apps may continue omitting this context.
ALTER TABLE public.incidents ADD COLUMN IF NOT EXISTS report_context jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.notify_resident_incident_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE recipient record;
BEGIN
  IF NEW.source NOT IN ('resident','citizen') OR NOT NEW.visible_to_reporter THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM incidents i WHERE i.id=NEW.incident_id AND i.reporter_id=NEW.author_id) THEN RETURN NEW; END IF;
  FOR recipient IN SELECT p.id FROM profiles p
    WHERE p.id<>NEW.author_id AND p.role IN ('Admin','Chief','Desk Officer')
      AND incident_chat_can_access(NEW.incident_id,p.id)
  LOOP
    INSERT INTO notifications(recipient_id,incident_id,title,body,is_read,event_key,created_at)
    VALUES(recipient.id,NEW.incident_id,
      CASE WHEN NEW.update_type='correction' THEN 'Resident report correction' ELSE 'Resident report update' END,
      left(NEW.update_text,200),false,'resident-update:'||NEW.id::text||':'||recipient.id::text,now())
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.notify_resident_incident_update() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS notify_resident_incident_update ON public.incident_updates;
CREATE TRIGGER notify_resident_incident_update AFTER INSERT ON public.incident_updates
FOR EACH ROW EXECUTE FUNCTION public.notify_resident_incident_update();

COMMIT;
