-- Availability reset is an explicit Admin operation. It preserves assignments.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS availability_revision bigint NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION public.track_officer_availability_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  NEW.availability_revision := OLD.availability_revision + 1;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS officer_availability_revision ON public.profiles;
CREATE TRIGGER officer_availability_revision BEFORE UPDATE OF status ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.track_officer_availability_revision();

CREATE TABLE IF NOT EXISTS public.officer_availability_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  previous_states jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reverted_at timestamptz,
  reverted_by uuid REFERENCES public.profiles(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_officer_availability_reset
  ON public.officer_availability_resets ((true)) WHERE reverted_at IS NULL;
ALTER TABLE public.officer_availability_resets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.officer_availability_resets FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.require_settings_admin(p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=p_actor_id
    AND (role='Admin' OR email='pin-admin@system.ireport.local')) THEN
    RAISE EXCEPTION 'Only System Admin can manage availability and delete accounts' USING ERRCODE='42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_officer_availability_reset(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_result jsonb;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  SELECT jsonb_build_object('id',id,'created_at',created_at,
    'count',jsonb_array_length(previous_states)) INTO v_result
  FROM public.officer_availability_resets WHERE reverted_at IS NULL;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_officer_availability(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_states jsonb; v_id uuid;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  PERFORM pg_advisory_xact_lock(20261002,1200);
  IF EXISTS(SELECT 1 FROM public.officer_availability_resets WHERE reverted_at IS NULL) THEN
    RETURN public.get_officer_availability_reset(p_actor_id);
  END IF;
  PERFORM 1 FROM public.profiles WHERE role IN ('Chief','Desk Officer','Field Officer')
    AND email IS DISTINCT FROM 'pin-admin@system.ireport.local' ORDER BY id FOR UPDATE;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'status',p.status,
    'reset_revision',p.availability_revision+1)), '[]'::jsonb) INTO v_states
  FROM public.profiles p JOIN auth.users u ON u.id=p.id
  WHERE p.role IN ('Chief','Desk Officer','Field Officer')
    AND p.email IS DISTINCT FROM 'pin-admin@system.ireport.local'
    AND p.status IS DISTINCT FROM 'available' AND (u.banned_until IS NULL OR u.banned_until<=now());
  IF jsonb_array_length(v_states)=0 THEN RETURN jsonb_build_object('id',NULL,'count',0); END IF;
  INSERT INTO public.officer_availability_resets(actor_id,previous_states)
    VALUES(p_actor_id,v_states) RETURNING id INTO v_id;
  UPDATE public.profiles SET status='available'
    WHERE id IN (SELECT (s->>'id')::uuid FROM jsonb_array_elements(v_states) s);
  RETURN public.get_officer_availability_reset(p_actor_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.revert_officer_availability(p_actor_id uuid,p_reset_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_reset public.officer_availability_resets%ROWTYPE; v_restored integer;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  PERFORM pg_advisory_xact_lock(20261002,1200);
  SELECT * INTO v_reset FROM public.officer_availability_resets WHERE id=p_reset_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Availability reset not found'; END IF;
  IF v_reset.reverted_at IS NOT NULL THEN RETURN jsonb_build_object('restored',0,'skipped',0,'already_reverted',true); END IF;
  PERFORM 1 FROM public.profiles WHERE id IN (
    SELECT (s->>'id')::uuid FROM jsonb_array_elements(v_reset.previous_states) s) ORDER BY id FOR UPDATE;
  UPDATE public.profiles p SET status=s->>'status'
    FROM jsonb_array_elements(v_reset.previous_states) s
    WHERE p.id=(s->>'id')::uuid AND p.status='available'
      AND p.availability_revision=(s->>'reset_revision')::bigint;
  GET DIAGNOSTICS v_restored=ROW_COUNT;
  UPDATE public.officer_availability_resets SET reverted_at=now(),reverted_by=p_actor_id WHERE id=p_reset_id;
  RETURN jsonb_build_object('restored',v_restored,'skipped',jsonb_array_length(v_reset.previous_states)-v_restored);
END;
$$;

CREATE OR REPLACE FUNCTION public.check_account_deletion(p_actor_id uuid,p_user_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  IF p_user_id=p_actor_id OR EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id
    AND email='pin-admin@system.ireport.local') THEN RAISE EXCEPTION 'The current or System Admin account cannot be deleted'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id) THEN RAISE EXCEPTION 'Account not found'; END IF;
  IF EXISTS(SELECT 1 FROM public.incident_station_assignments WHERE status IN ('pending','accepted','assigned','in_progress')
    AND p_user_id=ANY(assigned_officer_ids)) THEN RAISE EXCEPTION 'This officer has an active assignment. Complete or reassign it before deletion.'; END IF;
  IF EXISTS(SELECT 1 FROM public.final_reports WHERE completed_by_user_id=p_user_id)
    OR EXISTS(SELECT 1 FROM public.unit_reports WHERE responder_id=p_user_id)
    OR EXISTS(SELECT 1 FROM public.incidents WHERE reporter_id=p_user_id OR assigned_officer_id=p_user_id
      OR p_user_id=ANY(assigned_officer_ids)) THEN
    RAISE EXCEPTION 'This account has incident or report history and cannot be permanently deleted.';
  END IF;
END;
$$;

-- Prevent Auth's cascading profile deletion from removing published reports.
CREATE OR REPLACE FUNCTION public.protect_account_report_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF OLD.email='pin-admin@system.ireport.local' THEN RAISE EXCEPTION 'System Admin account cannot be deleted'; END IF;
  IF EXISTS(SELECT 1 FROM public.final_reports WHERE completed_by_user_id=OLD.id)
    OR EXISTS(SELECT 1 FROM public.unit_reports WHERE responder_id=OLD.id)
    OR EXISTS(SELECT 1 FROM public.incidents WHERE reporter_id=OLD.id OR assigned_officer_id=OLD.id
      OR OLD.id=ANY(assigned_officer_ids))
    OR EXISTS(SELECT 1 FROM public.incident_station_assignments WHERE status IN ('pending','accepted','assigned','in_progress')
      AND OLD.id=ANY(assigned_officer_ids)) THEN
    RAISE EXCEPTION 'Account deletion blocked by incident assignments or report history';
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS protect_account_report_history ON public.profiles;
CREATE TRIGGER protect_account_report_history BEFORE DELETE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.protect_account_report_history();

REVOKE ALL ON FUNCTION public.require_settings_admin(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_officer_availability_reset(uuid),public.reset_officer_availability(uuid),
  public.revert_officer_availability(uuid,uuid),public.check_account_deletion(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_officer_availability_reset(uuid),public.reset_officer_availability(uuid),
  public.revert_officer_availability(uuid,uuid),public.check_account_deletion(uuid,uuid) TO service_role;
