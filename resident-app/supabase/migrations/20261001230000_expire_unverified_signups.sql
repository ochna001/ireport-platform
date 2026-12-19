-- Expire unused email signups 24 hours after their most recent confirmation email.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION public.expire_unverified_signups()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  pending record;
  reference record;
  has_activity boolean;
  deleted_count integer := 0;
BEGIN
  FOR pending IN
    SELECT u.id
    FROM auth.users u
    WHERE NULLIF(u.email, '') IS NOT NULL
      AND u.email_confirmed_at IS NULL
      AND u.phone_confirmed_at IS NULL
      AND NOT COALESCE(u.is_anonymous, false)
      AND u.last_sign_in_at IS NULL
      AND u.invited_at IS NULL
      AND GREATEST(u.created_at, u.confirmation_sent_at) < now() - interval '24 hours'
      AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = u.id)
      AND NOT EXISTS (
        SELECT 1 FROM auth.identities i WHERE i.user_id = u.id AND i.provider <> 'email'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.profiles p WHERE p.id = u.id AND p.role <> 'Resident'
      )
      AND NOT EXISTS (
        SELECT 1 FROM storage.objects o WHERE o.owner_id = u.id::text OR o.owner = u.id
      )
    ORDER BY u.created_at
    LIMIT 250
    FOR UPDATE OF u SKIP LOCKED
  LOOP
    has_activity := false;
    -- Preserve accounts referenced by any application table except their profile.
    FOR reference IN
      SELECT n.nspname AS schema_name, t.relname AS table_name, a.attname AS column_name
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = 'auth.users'::regclass
        AND n.nspname = 'public' AND t.relname <> 'profiles'
    LOOP
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I = $1)',
        reference.schema_name, reference.table_name, reference.column_name)
      INTO has_activity USING pending.id;
      EXIT WHEN has_activity;
    END LOOP;
    IF has_activity THEN CONTINUE; END IF;

    BEGIN
      DELETE FROM auth.users WHERE id = pending.id;
      deleted_count := deleted_count + 1;
    EXCEPTION WHEN foreign_key_violation THEN
      -- A concurrent/new reference must preserve the account, not abort the batch.
      CONTINUE;
    END;
  END LOOP;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_unverified_signups() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule(
  'expire-unverified-resident-signups',
  '*/15 * * * *',
  'SELECT public.expire_unverified_signups();'
);
COMMIT;
