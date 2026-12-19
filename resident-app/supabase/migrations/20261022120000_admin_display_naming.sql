BEGIN;
-- Display copy only: keep role checks, action keys, routing states and signatures.
DO $$
DECLARE item record; original text; renamed text;
BEGIN
 FOR item IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.prokind='f' AND p.proname IN (
  'enforce_intake_dispatch_boundary','escalate_unacknowledged_reports',
  'intake_record_change','manage_incident_intake','override_review_and_dispatch_incident',
  'route_incident_intake','save_dispatch_review_settings')
 LOOP
  original:=pg_get_functiondef(item.oid);
  renamed:=regexp_replace(original,'\mMain dispatcher\M','Admin','gi');
  IF renamed<>original THEN EXECUTE renamed; END IF;
 END LOOP;
END $$;
-- Normalize only known system-created names; retain the existing account and role.
UPDATE public.profiles SET display_name='Admin (PIN)'
 WHERE email='pin-admin@system.ireport.local'
 AND display_name IN ('System Admin (PIN)','Main Dispatcher (PIN)','Admin (PIN)');
UPDATE auth.users SET raw_user_meta_data=jsonb_set(coalesce(raw_user_meta_data,'{}'::jsonb),'{full_name}',to_jsonb('Admin (PIN)'::text))
 WHERE email='pin-admin@system.ireport.local'
 AND raw_user_meta_data->>'full_name' IN ('System Admin (PIN)','Main Dispatcher (PIN)');
-- Existing notifications/history stay intact. Updated clients translate legacy copy.
NOTIFY pgrst,'reload schema';
COMMIT;
