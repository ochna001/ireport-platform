BEGIN;

-- Routing owns station responsibility. A routed report does not need a second
-- confirmation, and routing never chooses responders or reserves resources.
CREATE FUNCTION public.synchronize_routed_station_assignment(p_incident_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; r incident_intake_routes%ROWTYPE;
 station_name text; agency_code text; actor uuid; previous_flag text;
BEGIN
 SELECT * INTO i FROM incidents WHERE id=p_incident_id FOR UPDATE;
 IF NOT FOUND OR i.status NOT IN ('pending','received','ai_routing') OR i.assigned_station_id IS NOT NULL
  OR i.assigned_officer_id IS NOT NULL OR cardinality(coalesce(i.assigned_officer_ids,'{}'))>0
  OR cardinality(coalesce(i.assigned_resource_ids,'{}'))>0 THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND a.status IN ('pending','accepted','assigned','in_progress')) THEN RETURN false; END IF;
 SELECT * INTO r FROM incident_intake_routes WHERE incident_id=i.id FOR UPDATE;
 IF NOT FOUND OR r.state<>'accepted' OR r.owner_station_id IS NULL THEN RETURN false; END IF;
 SELECT s.name,lower(a.short_name) INTO station_name,agency_code
 FROM agency_stations s JOIN agencies a ON a.id=s.agency_id WHERE s.id=r.owner_station_id;
 IF agency_code IS NULL THEN RETURN false; END IF;
 IF r.basis->>'source'='dispatcher' THEN
  SELECT id INTO actor FROM profiles WHERE id::text=r.basis->>'routed_by' AND NOT account_disabled;
 END IF;
 previous_flag:=current_setting('ireport.automatic_station_assignment',true);
 PERFORM set_config('ireport.automatic_station_assignment','on',true);
 UPDATE incidents SET status='assigned',assigned_station_id=r.owner_station_id,agency_type=agency_code,
  updated_by=coalesce(actor::text,'System'),updated_at=now() WHERE id=i.id;
 PERFORM set_config('ireport.automatic_station_assignment',coalesce(previous_flag,''),true);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.synchronize_routed_station_assignment(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.synchronize_routed_station_assignment(uuid) TO service_role;

CREATE FUNCTION public.assign_station_after_intake_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 -- A field transfer already saved its canonical assignment before syncing intake.
 IF pg_trigger_depth()>1 THEN RETURN NEW; END IF;
 IF NEW.state='accepted' AND NEW.owner_station_id IS NOT NULL THEN
  PERFORM synchronize_routed_station_assignment(NEW.incident_id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER station_assignment_after_route AFTER INSERT OR UPDATE OF owner_station_id,state ON public.incident_intake_routes
FOR EACH ROW EXECUTE FUNCTION public.assign_station_after_intake_route();

-- Intake already notifies station staff. Avoid a second alert for the same route.
-- Reconciling old routed reports must not resend resident assignment alerts.
DO $notification_guards$
DECLARE function_name text; definition text; flag_name text;
BEGIN
 FOREACH function_name IN ARRAY ARRAY['notify_station_on_new_incident','notify_reporter_on_status_change'] LOOP
  SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=function_name;
  IF position(E'\nBEGIN' IN definition)=0 THEN RAISE EXCEPTION 'Inspect routing notification guard for %',function_name; END IF;
  flag_name:=CASE WHEN function_name='notify_station_on_new_incident' THEN 'ireport.automatic_station_assignment' ELSE 'ireport.reconcile_existing_station_routes' END;
  definition:=replace(definition,E'\nBEGIN',E'\nBEGIN\n IF current_setting('||quote_literal(flag_name)||',true)=''on'' THEN RETURN NEW; END IF;');
  EXECUTE definition;
 END LOOP;
END $notification_guards$;

-- Write the automatic event once, with its provenance, rather than editing a
-- generic status entry after it was appended by the normal history trigger.
DO $automatic_history$
DECLARE definition text; marker text := 'IF OLD.status IS DISTINCT FROM NEW.status THEN';
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='log_status_history';
 IF position(marker IN definition)=0 THEN RAISE EXCEPTION 'Inspect automatic routing history'; END IF;
 EXECUTE replace(definition,marker,$history$
 IF current_setting('ireport.automatic_station_assignment',true)='on' THEN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
   INSERT INTO incident_status_history(incident_id,status,changed_by,changed_at,previous_status,actor_provenance,notes)
   VALUES(NEW.id,NEW.status,coalesce(NEW.updated_by,'System'),now(),OLD.status,
    CASE WHEN NEW.updated_by='System' THEN 'system_routing' ELSE 'verified_workflow' END,
    'Automatically assigned to '||(SELECT name FROM agency_stations WHERE id=NEW.assigned_station_id)||' by report routing. No response team was assigned.');
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.status IS DISTINCT FROM NEW.status THEN
$history$);
END $automatic_history$;

SELECT set_config('ireport.reconcile_existing_station_routes','on',true);
SELECT count(*) AS reconciled_reports FROM (
 SELECT synchronize_routed_station_assignment(i.id) AS changed
 FROM incidents i JOIN incident_intake_routes r ON r.incident_id=i.id
 WHERE r.state='accepted' AND r.owner_station_id IS NOT NULL AND i.status IN ('pending','received','ai_routing')
  AND i.assigned_station_id IS NULL AND i.assigned_officer_id IS NULL
  AND cardinality(coalesce(i.assigned_officer_ids,'{}'))=0 AND cardinality(coalesce(i.assigned_resource_ids,'{}'))=0
) reconciled WHERE changed;
SELECT set_config('ireport.reconcile_existing_station_routes','',true);
NOTIFY pgrst,'reload schema';
COMMIT;
