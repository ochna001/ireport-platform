-- Run via supabase db query --linked --file supabase/tests/auth_signup_cleanup.sql.
-- Every fixture and mutation is rolled back; this never sends emails.
BEGIN;
SET LOCAL statement_timeout = '15s';
CREATE TABLE public._auth_signup_cleanup_probe (
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE
);

DO $$
DECLARE
  verified uuid := gen_random_uuid();
  stale uuid := gen_random_uuid();
  fresh uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  active_account uuid := gen_random_uuid();
  result json;
BEGIN
  INSERT INTO auth.users (id, email, created_at, is_anonymous, raw_user_meta_data)
  VALUES (verified, verified::text || '@example.invalid', now(), false,
    '{"full_name":"Signup Regression","date_of_birth":"2000-01-01"}'::jsonb);
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = verified) THEN
    RAISE EXCEPTION 'Unverified signup unexpectedly created a profile';
  END IF;
  UPDATE auth.users SET email_confirmed_at = now() WHERE id = verified;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = verified
      AND display_name = 'Signup Regression' AND date_of_birth = '2000-01-01'::date
      AND age = date_part('year', age(current_date, '2000-01-01'::date))::integer) THEN
    RAISE EXCEPTION 'Verified profile lost signup details';
  END IF;

  INSERT INTO auth.users (id, email, created_at, confirmation_sent_at, is_anonymous)
  VALUES
    (stale, stale::text || '@example.invalid', now()-interval '48 hours', now()-interval '48 hours', false),
    (fresh, fresh::text || '@example.invalid', now()-interval '48 hours', now(), false),
    (guest, NULL, now()-interval '48 hours', NULL, true),
    (staff, staff::text || '@example.invalid', now()-interval '48 hours', NULL, false),
    (active_account, active_account::text || '@example.invalid', now()-interval '48 hours', NULL, false);
  INSERT INTO public.profiles (id, email, role, display_name)
  VALUES (staff, staff::text || '@example.invalid', 'Chief', 'Staff Regression');
  INSERT INTO public._auth_signup_cleanup_probe VALUES (active_account);

  PERFORM public.expire_unverified_signups();
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = stale) THEN
    RAISE EXCEPTION 'Stale unused signup did not expire';
  END IF;
  IF (SELECT count(*) FROM auth.users WHERE id IN (verified, fresh, guest, staff, active_account)) <> 5 THEN
    RAISE EXCEPTION 'Cleanup deleted a verified, recent, guest, staff or active account';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', verified::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', verified)::text, true);
  result := public.update_user_profile_after_signup(staff, 'Wrong Owner', NULL, NULL, NULL);
  IF (result->>'success')::boolean THEN
    RAISE EXCEPTION 'Profile RPC allowed another account to be updated';
  END IF;
  result := public.update_user_profile_after_signup(verified, 'Own Profile', NULL, NULL, NULL);
  IF NOT (result->>'success')::boolean THEN
    RAISE EXCEPTION 'Profile RPC rejected a verified account updating itself';
  END IF;
  IF has_function_privilege('anon', 'public.update_user_profile_after_signup(uuid,text,text,integer,date)', 'execute')
      OR has_function_privilege('authenticated', 'public.expire_unverified_signups()', 'execute') THEN
    RAISE EXCEPTION 'Unexpected public access to profile setup or cleanup';
  END IF;
END;
$$;
ROLLBACK;
SELECT 'Passed: pending/verified profiles, stale expiry, resend grace period, protected accounts, RPC ownership and permissions. All fixtures rolled back.' AS result;
