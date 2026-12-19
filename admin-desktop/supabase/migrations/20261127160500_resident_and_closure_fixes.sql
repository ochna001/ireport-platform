BEGIN;

-- =============================================================================
-- 1. SECURITY DEFINER push token registration (prevents shared-device 42501 RLS collisions)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.register_push_token(
  p_token text,
  p_device_id text DEFAULT NULL,
  p_platform text DEFAULT 'android',
  p_app_type text DEFAULT 'resident'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_token text := btrim(coalesce(p_token, ''));
  v_device text := nullif(btrim(coalesce(p_device_id, '')), '');
  v_platform text := coalesce(nullif(lower(btrim(coalesce(p_platform, ''))), ''), 'android');
  v_app_type text := coalesce(nullif(lower(btrim(coalesce(p_app_type, ''))), ''), 'resident');
BEGIN
  IF v_uid IS NULL OR coalesce(auth.role(), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Authentication required to register push token' USING ERRCODE = '42501';
  END IF;
  IF length(v_token) = 0 THEN
    RAISE EXCEPTION 'Push token cannot be empty' USING ERRCODE = '22023';
  END IF;

  -- Reclaim token from any prior account on this device and deduplicate same device+app_type.
  DELETE FROM public.push_tokens
  WHERE token = v_token
     OR (v_device IS NOT NULL AND device_id = v_device AND coalesce(lower(app_type), 'resident') = v_app_type);

  INSERT INTO public.push_tokens (user_id, token, device_id, platform, app_type, updated_at)
  VALUES (v_uid, v_token, v_device, v_platform, v_app_type, now())
  ON CONFLICT (token) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    device_id = EXCLUDED.device_id,
    platform = EXCLUDED.platform,
    app_type = EXCLUDED.app_type,
    updated_at = EXCLUDED.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.register_push_token(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_token(text, text, text, text) TO authenticated;

-- =============================================================================
-- 2. SECURITY DEFINER guest-to-registered incident transfer (fixes RLS-blocked OTP upgrade)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.claim_guest_incidents(p_guest_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_moved integer := 0;
  v_is_guest boolean := false;
BEGIN
  IF v_uid IS NULL OR coalesce(auth.role(), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_guest_user_id IS NULL OR p_guest_user_id = v_uid THEN
    RETURN 0;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_guest_user_id
      AND (coalesce(u.is_anonymous, false) = true OR u.email IS NULL OR btrim(u.email) = '')
  ) INTO v_is_guest;

  IF NOT v_is_guest THEN
    RETURN 0;
  END IF;

  UPDATE public.incidents
  SET reporter_id = v_uid
  WHERE reporter_id = p_guest_user_id;

  GET DIAGNOSTICS v_moved = ROW_COUNT;
  RETURN v_moved;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_guest_incidents(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_guest_incidents(uuid) TO authenticated;

-- =============================================================================
-- 3. Block new resident conversation messages on closed / rejected / cancelled incidents
-- =============================================================================
DO $migration$
DECLARE
  v_def text;
  v_marker text := ' IF NOT incident_chat_can_access(p_incident_id,u) THEN';
  v_guard text := $sql$ IF EXISTS (SELECT 1 FROM public.incidents WHERE id=p_incident_id AND status IN ('closed','rejected','cancelled')) THEN
   RAISE EXCEPTION 'This conversation is closed.' USING ERRCODE='42501';
 END IF;
$sql$;
BEGIN
  SELECT replace(pg_get_functiondef(oid), chr(13), '') INTO STRICT v_def
  FROM pg_proc WHERE oid = 'public.send_incident_message(uuid,uuid,text,text[],uuid)'::regprocedure;
  IF strpos(v_def, 'This conversation is closed.') = 0 AND strpos(v_def, v_marker) > 0 THEN
    v_def := replace(v_def, v_marker, v_guard || v_marker);
    EXECUTE v_def;
  END IF;
END $migration$;

-- =============================================================================
-- 4. Keep early-released status when a released lead submits documentation later
-- =============================================================================
DO $migration$
DECLARE
  v_def text;
  v_old text := 'status=''completed''';
  v_new text := 'status=CASE WHEN operational_released_at IS NOT NULL THEN ''released'' ELSE ''completed'' END';
BEGIN
  SELECT replace(pg_get_functiondef(oid), chr(13), '') INTO STRICT v_def
  FROM pg_proc WHERE oid = 'public.submit_responder_contribution(uuid,text,text,jsonb)'::regprocedure;
  IF strpos(v_def, 'operational_released_at IS NOT NULL THEN') = 0 AND strpos(v_def, v_old) > 0 THEN
    v_def := replace(v_def, v_old, v_new);
    EXECUTE v_def;
  END IF;
END $migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
