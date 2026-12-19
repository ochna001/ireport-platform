ALTER TABLE public.officer_availability_resets
  ADD COLUMN IF NOT EXISTS releases_assignments boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS previous_assignments jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS previous_incidents jsonb NOT NULL DEFAULT '[]';

CREATE OR REPLACE FUNCTION public.get_officer_availability_reset(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_result jsonb;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  SELECT jsonb_build_object('id',id,'created_at',created_at,'count',jsonb_array_length(previous_states),
    'releases_assignments',releases_assignments,'assignments',jsonb_array_length(previous_assignments))
    INTO v_result FROM public.officer_availability_resets WHERE reverted_at IS NULL;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_officer_assignments(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_reset public.officer_availability_resets%ROWTYPE;
  v_officers uuid[]; v_states jsonb; v_assignments jsonb := '[]'; v_incidents jsonb := '[]';
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE; v_after public.incidents%ROWTYPE;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  PERFORM pg_advisory_xact_lock(20261002,1200);
  SELECT * INTO v_reset FROM public.officer_availability_resets WHERE reverted_at IS NULL FOR UPDATE;
  IF FOUND AND v_reset.releases_assignments THEN RETURN public.get_officer_availability_reset(p_actor_id); END IF;
  -- Same lock ordering as dispatch: incidents, station assignments, profiles.
  PERFORM 1 FROM public.incidents WHERE status IN ('pending','assigned','in_progress') ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.incident_station_assignments WHERE status IN ('pending','accepted','assigned','in_progress') ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE role IN ('Chief','Desk Officer','Field Officer')
    AND email IS DISTINCT FROM 'pin-admin@system.ireport.local' ORDER BY id FOR UPDATE;
  SELECT COALESCE(array_agg(p.id),'{}'::uuid[]) INTO v_officers FROM public.profiles p JOIN auth.users u ON u.id=p.id
    WHERE p.role IN ('Chief','Desk Officer','Field Officer') AND p.email IS DISTINCT FROM 'pin-admin@system.ireport.local'
      AND (u.banned_until IS NULL OR u.banned_until<=now());
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,
    'status',CASE WHEN old.s IS NOT NULL AND p.availability_revision=(old.s->>'reset_revision')::bigint
      THEN old.s->>'status' ELSE p.status END,'reset_revision',p.availability_revision+1)),'[]'::jsonb)
    INTO v_states FROM public.profiles p
    LEFT JOIN LATERAL (SELECT s FROM jsonb_array_elements(COALESCE(v_reset.previous_states,'[]')) s
      WHERE (s->>'id')::uuid=p.id) old ON true WHERE p.id=ANY(v_officers);
  FOR v_assignment IN SELECT * FROM public.incident_station_assignments
    WHERE status IN ('pending','accepted','assigned','in_progress') AND assigned_officer_ids && v_officers ORDER BY id
  LOOP
    v_assignments := v_assignments || jsonb_build_array(to_jsonb(v_assignment) ||
      jsonb_build_object('reset_revision',v_assignment.revision+1));
    UPDATE public.incident_station_assignments SET
      assigned_officer_ids=ARRAY(SELECT x FROM unnest(v_assignment.assigned_officer_ids) x WHERE NOT x=ANY(v_officers)),
      completed_officer_ids=ARRAY(SELECT x FROM unnest(v_assignment.completed_officer_ids) x WHERE NOT x=ANY(v_officers)),
      revision=revision+1,updated_at=now(),updated_by=p_actor_id WHERE id=v_assignment.id;
    INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,before_state,after_state,actor_id)
      SELECT incident_id,id,'officers_released_by_settings_reset',to_jsonb(v_assignment),to_jsonb(a),p_actor_id
      FROM public.incident_station_assignments a WHERE id=v_assignment.id;
  END LOOP;
  FOR v_incident IN SELECT * FROM public.incidents WHERE status IN ('pending','assigned','in_progress')
    AND (assigned_officer_id=ANY(v_officers) OR assigned_officer_ids && v_officers) ORDER BY id
  LOOP
    UPDATE public.incidents SET
      assigned_officer_ids=ARRAY(SELECT x FROM unnest(COALESCE(v_incident.assigned_officer_ids,'{}')) x WHERE NOT x=ANY(v_officers)),
      assigned_officer_id=CASE WHEN v_incident.assigned_officer_id=ANY(v_officers) THEN
        (SELECT x FROM unnest(COALESCE(v_incident.assigned_officer_ids,'{}')) x WHERE NOT x=ANY(v_officers) LIMIT 1)
        ELSE v_incident.assigned_officer_id END,
      updated_at=now(),updated_by=p_actor_id::text WHERE id=v_incident.id RETURNING * INTO v_after;
    v_incidents := v_incidents || jsonb_build_array(to_jsonb(v_incident) || jsonb_build_object('reset_updated_at',v_after.updated_at));
  END LOOP;
  UPDATE public.profiles SET status='available' WHERE id=ANY(v_officers);
  IF v_reset.id IS NULL THEN
    INSERT INTO public.officer_availability_resets(actor_id,previous_states,releases_assignments,previous_assignments,previous_incidents)
      VALUES(p_actor_id,v_states,true,v_assignments,v_incidents);
  ELSE
    UPDATE public.officer_availability_resets SET previous_states=v_states,releases_assignments=true,
      previous_assignments=v_assignments,previous_incidents=v_incidents WHERE id=v_reset.id;
  END IF;
  RETURN public.get_officer_availability_reset(p_actor_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.revert_officer_availability(p_actor_id uuid,p_reset_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_reset public.officer_availability_resets%ROWTYPE; v_restored integer; v_saved jsonb;
BEGIN
  PERFORM public.require_settings_admin(p_actor_id);
  PERFORM pg_advisory_xact_lock(20261002,1200);
  SELECT * INTO v_reset FROM public.officer_availability_resets WHERE id=p_reset_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Availability reset not found'; END IF;
  IF v_reset.reverted_at IS NOT NULL THEN RETURN jsonb_build_object('restored',0,'skipped',0,'already_reverted',true); END IF;
  IF v_reset.releases_assignments THEN
    PERFORM 1 FROM public.incidents WHERE id IN (SELECT (s->>'id')::uuid FROM jsonb_array_elements(v_reset.previous_incidents) s) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.incident_station_assignments WHERE id IN (SELECT (s->>'id')::bigint FROM jsonb_array_elements(v_reset.previous_assignments) s) ORDER BY id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.profiles WHERE id IN (SELECT (s->>'id')::uuid FROM jsonb_array_elements(v_reset.previous_states) s) ORDER BY id FOR UPDATE;
  IF v_reset.releases_assignments THEN
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_reset.previous_states) s LEFT JOIN public.profiles p ON p.id=(s->>'id')::uuid
      WHERE p.id IS NULL OR p.status IS DISTINCT FROM 'available' OR p.availability_revision<>(s->>'reset_revision')::bigint)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_reset.previous_assignments) s LEFT JOIN public.incident_station_assignments a ON a.id=(s->>'id')::bigint
        WHERE a.id IS NULL OR a.revision<>(s->>'reset_revision')::integer)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_reset.previous_incidents) s LEFT JOIN public.incidents i ON i.id=(s->>'id')::uuid
        WHERE i.id IS NULL OR i.updated_at IS DISTINCT FROM (s->>'reset_updated_at')::timestamptz)
      OR EXISTS(SELECT 1 FROM public.incident_station_assignments a WHERE a.status IN ('pending','accepted','assigned','in_progress')
        AND a.assigned_officer_ids && ARRAY(SELECT (s->>'id')::uuid FROM jsonb_array_elements(v_reset.previous_states) s)) THEN
      RAISE EXCEPTION 'revert_conflict: Officers or incident teams changed after reset. Revert cannot overwrite newer assignments.' USING ERRCODE='40001';
    END IF;
    FOR v_saved IN SELECT s FROM jsonb_array_elements(v_reset.previous_assignments) s LOOP
      UPDATE public.incident_station_assignments SET
        assigned_officer_ids=ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_saved->'assigned_officer_ids') x),
        completed_officer_ids=ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_saved->'completed_officer_ids') x),
        revision=revision+1,updated_at=now(),updated_by=p_actor_id WHERE id=(v_saved->>'id')::bigint;
      INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,after_state,actor_id)
        SELECT incident_id,id,'officers_restored_by_settings_revert',to_jsonb(a),p_actor_id
        FROM public.incident_station_assignments a WHERE id=(v_saved->>'id')::bigint;
    END LOOP;
    FOR v_saved IN SELECT s FROM jsonb_array_elements(v_reset.previous_incidents) s LOOP
      UPDATE public.incidents SET assigned_officer_id=(v_saved->>'assigned_officer_id')::uuid,
        assigned_officer_ids=CASE WHEN jsonb_typeof(v_saved->'assigned_officer_ids')='array'
          THEN ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_saved->'assigned_officer_ids') x) ELSE NULL END,
        updated_at=now(),updated_by=p_actor_id::text WHERE id=(v_saved->>'id')::uuid;
    END LOOP;
  END IF;
  UPDATE public.profiles p SET status=s->>'status' FROM jsonb_array_elements(v_reset.previous_states) s
    WHERE p.id=(s->>'id')::uuid AND p.status='available' AND p.availability_revision=(s->>'reset_revision')::bigint;
  GET DIAGNOSTICS v_restored=ROW_COUNT;
  UPDATE public.officer_availability_resets SET reverted_at=now(),reverted_by=p_actor_id WHERE id=p_reset_id;
  RETURN jsonb_build_object('restored',v_restored,'skipped',jsonb_array_length(v_reset.previous_states)-v_restored,
    'assignments_restored',jsonb_array_length(v_reset.previous_assignments));
END;
$$;
REVOKE ALL ON FUNCTION public.reset_officer_assignments(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reset_officer_assignments(uuid) TO service_role;
