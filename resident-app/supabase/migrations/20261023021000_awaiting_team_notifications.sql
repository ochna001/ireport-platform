BEGIN;

-- Notification cards need current team membership to distinguish a station
-- owner from responders. Keep read/unread independent from action required.
DO $notifications$
DECLARE definition text; marker text;
BEGIN
 SELECT pg_get_functiondef(oid) INTO STRICT definition FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname='get_admin_notification_page';
 IF strpos(definition,'''assigned_officer_ids'',i.assigned_officer_ids')>0 THEN RETURN; END IF;
 marker:='''description'',i.description,''status'',i.status)';
 IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect notification incident projection'; END IF;
 definition:=replace(definition,marker,'''description'',i.description,''status'',i.status,''assigned_station_id'',i.assigned_station_id,''assigned_officer_id'',i.assigned_officer_id,''assigned_officer_ids'',i.assigned_officer_ids)');
 marker:='(i.assigned_station_id IS NULL AND i.status IN (''pending'',''ai_routing''))';
 IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect notification action queue'; END IF;
 definition:=replace(definition,marker,'(i.status IN (''pending'',''received'',''ai_routing'',''assigned'') AND i.assigned_officer_id IS NULL AND cardinality(coalesce(i.assigned_officer_ids,''{}''))=0)');
 EXECUTE definition;
END $notifications$;

NOTIFY pgrst,'reload schema';
COMMIT;
