BEGIN;
-- Rejection is the disposition of an unassigned report. It must not enter the
-- response documentation/publishing flow, including through older app builds.
DO $migration$
DECLARE function_name text; definition text;
 marker text := '  IF NOT FOUND THEN RAISE EXCEPTION ''Incident not found''; END IF;';
BEGIN
 FOREACH function_name IN ARRAY ARRAY['save_final_report_draft','publish_final_report'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT definition FROM pg_proc p
   WHERE p.pronamespace='public'::regnamespace AND p.proname=function_name;
  IF position('rejected_report_final_report_unavailable' IN definition)>0 THEN CONTINUE; END IF;
  IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect final report guard location for %',function_name; END IF;
  EXECUTE replace(definition,marker,marker||$guard$
  IF v_incident.status='rejected' THEN
    RAISE EXCEPTION 'rejected_report_final_report_unavailable: Rejected reports do not have a response final report. See the rejection reason in history.';
  END IF;
$guard$);
 END LOOP;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
