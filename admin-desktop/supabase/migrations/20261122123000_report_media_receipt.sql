BEGIN;

ALTER TABLE public.incidents ADD COLUMN report_media_receipt jsonb;

CREATE FUNCTION public.record_report_media_receipt()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.report_media_receipt := OLD.report_media_receipt;
  ELSIF cardinality(NEW.media_urls) > 0 THEN
    NEW.report_media_receipt := jsonb_build_object(
      'received_at', clock_timestamp(),
      'media_urls', NEW.media_urls
    );
  ELSE
    NEW.report_media_receipt := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- Keep the first receipt tied to the files submitted with the original report.
CREATE TRIGGER record_report_media_receipt
BEFORE INSERT OR UPDATE OF report_media_receipt ON public.incidents
FOR EACH ROW EXECUTE FUNCTION public.record_report_media_receipt();

COMMIT;
