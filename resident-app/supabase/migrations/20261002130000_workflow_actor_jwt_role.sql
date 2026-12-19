-- PostgREST supplies consolidated request.jwt.claims. auth.role() supports
-- that representation as well as the older per-claim settings.
CREATE OR REPLACE FUNCTION public.workflow_require_actor_identity(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'A verified actor is required' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND auth.uid() IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Actor identity does not match the authenticated user' USING ERRCODE = '42501';
  END IF;
END;
$$;
