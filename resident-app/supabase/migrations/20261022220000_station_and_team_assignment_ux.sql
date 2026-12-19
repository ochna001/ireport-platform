BEGIN;

-- Keep legacy status values and RPC signatures. `assigned` confirms a station;
-- named responder membership independently confirms an actual response team.
DO $migration$
DECLARE definition text; marker text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='enforce_intake_dispatch_boundary';
 marker := 'IF NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,''{}''))=0 THEN';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect responder guard before changing station assignment'; END IF;
 definition:=replace(definition,marker,
  'IF NEW.status IN (''in_progress'',''responding'') AND NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,''{}''))=0 THEN');
 marker := 'IF NEW.status IN (''assigned'',''in_progress'',''responding'') THEN';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect active station guard'; END IF;
 definition:=replace(definition,marker,marker||E'\n  IF NEW.assigned_station_id IS NULL THEN RAISE EXCEPTION ''dispatch_plan_required: Select a receiving station''; END IF;');
 EXECUTE definition;

 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='dispatch_incident_assignment';
 marker := 'v_now, p_actor_id, p_actor_id, v_now, v_now';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect team dispatch timestamp'; END IF;
 definition:=replace(definition,marker,
  'CASE WHEN cardinality(v_officers)>0 THEN v_now ELSE NULL END, p_actor_id, p_actor_id, v_now, v_now');
 marker := 'assigned_resource_ids = EXCLUDED.assigned_resource_ids,';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect response team upsert'; END IF;
 definition:=replace(definition,marker,marker||E'\n    dispatched_at = CASE WHEN cardinality(EXCLUDED.assigned_officer_ids)>0 THEN COALESCE(incident_station_assignments.dispatched_at, v_now) ELSE NULL END,');
 EXECUTE definition;

 -- Capacity counters must not count a station-only assignment as a field team.
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='get_chief_supervision_dashboard';
 marker := '(SELECT count(DISTINCT incident_id) FROM holds a WHERE a.station_id=s.id) AS active_teams';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect Chief team count'; END IF;
 definition:=replace(definition,marker,
  '(SELECT count(DISTINCT incident_id) FROM holds a WHERE a.station_id=s.id AND cardinality(coalesce(a.assigned_officer_ids,''{}''))>0) AS active_teams');
 marker := 'i.status IN (''pending'',''received'',''ai_routing'')) AS waiting_reports';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect Chief waiting report count'; END IF;
 definition:=replace(definition,marker,
  '(i.status IN (''pending'',''received'',''ai_routing'') OR (i.status=''assigned'' AND i.assigned_officer_id IS NULL AND cardinality(coalesce(i.assigned_officer_ids,''{}''))=0))) AS waiting_reports');
 EXECUTE definition;
END $migration$;

DO $routing_history_copy$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='sync_intake_after_field_transfer';
 EXECUTE replace(definition,'Station responsibility follows the explicit responder assignment.',
  'Station responsibility follows the saved agency and station.');
END $routing_history_copy$;

CREATE OR REPLACE FUNCTION public.notify_reporter_on_status_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_title text; v_body text;
BEGIN
 IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.reporter_id IS NULL THEN RETURN NEW; END IF;
 CASE NEW.status
 WHEN 'assigned' THEN
  IF NEW.assigned_officer_id IS NOT NULL OR cardinality(coalesce(NEW.assigned_officer_ids,'{}'))>0 THEN
   v_title:='Team assigned'; v_body:='A response team has been assigned to your report. This does not yet mean it is on the way.';
  ELSE
   v_title:='Station assigned'; v_body:='A station is responsible for your report. A response team has not yet been assigned.';
  END IF;
 WHEN 'in_progress' THEN v_title:='Response In Progress'; v_body:='Response to your report is in progress.';
 WHEN 'responding' THEN v_title:='Response In Progress'; v_body:='Response to your report is in progress.';
 WHEN 'resolved' THEN v_title:='Incident Resolved'; v_body:='The response to your reported incident has been completed.';
 WHEN 'closed' THEN v_title:='Report Closed'; v_body:='Your report has been closed.';
 WHEN 'rejected' THEN v_title:='Report not accepted'; v_body:='Your report could not proceed. Open the report history to read the reason.';
 WHEN 'cancelled' THEN v_title:='Report Cancelled'; v_body:='Your report was cancelled.';
 ELSE RETURN NEW;
 END CASE;
 INSERT INTO notifications(recipient_id,incident_id,title,body,is_read,event_key,created_at)
 VALUES(NEW.reporter_id,NEW.id,v_title,v_body,false,
  'incident:'||NEW.id||':resident-status:'||NEW.status||':'||extract(epoch FROM now())::text,now())
 ON CONFLICT(recipient_id,event_key) WHERE event_key IS NOT NULL DO NOTHING;
 RETURN NEW;
END $$;

-- Adding the first team need not change the legacy `assigned` status again.
CREATE FUNCTION public.notify_reporter_on_team_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.reporter_id IS NULL OR NEW.status<>'assigned' OR OLD.status IS DISTINCT FROM NEW.status
  OR OLD.assigned_officer_id IS NOT NULL OR cardinality(coalesce(OLD.assigned_officer_ids,'{}'))>0
  OR (NEW.assigned_officer_id IS NULL AND cardinality(coalesce(NEW.assigned_officer_ids,'{}'))=0) THEN RETURN NEW; END IF;
 INSERT INTO notifications(recipient_id,incident_id,title,body,is_read,event_key,created_at)
 VALUES(NEW.reporter_id,NEW.id,'Team assigned','A response team has now been assigned to your report. We will update you when the response starts.',false,
  'incident:'||NEW.id||':resident-team-assigned:'||extract(epoch FROM now())::text,now())
 ON CONFLICT(recipient_id,event_key) WHERE event_key IS NOT NULL DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER reporter_on_team_assignment AFTER UPDATE OF assigned_officer_id,assigned_officer_ids ON public.incidents
FOR EACH ROW EXECUTE FUNCTION public.notify_reporter_on_team_assignment();

NOTIFY pgrst,'reload schema';
COMMIT;
