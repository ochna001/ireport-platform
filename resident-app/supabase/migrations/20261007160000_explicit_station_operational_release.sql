BEGIN;

ALTER TABLE public.incident_station_assignments
  ADD COLUMN IF NOT EXISTS operational_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS operational_released_by uuid REFERENCES public.profiles(id);

-- Preserve previously released/available legacy teams. This is compatibility
-- bookkeeping, not a claim that a station confirmed their return to service.
UPDATE public.incident_station_assignments a
SET operational_released_at = COALESCE(a.completed_at, a.updated_at, now())
WHERE a.operational_released_at IS NULL AND (
  a.status = 'released' OR (a.status = 'completed'
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ANY(a.assigned_officer_ids) AND p.status = 'busy')
    AND NOT EXISTS (SELECT 1 FROM public.agency_resources r WHERE r.id = ANY(a.assigned_resource_ids) AND r.status = 'deployed'))
);

COMMENT ON COLUMN public.incident_station_assignments.operational_released_at IS
  'Null means officers/resources remain operationally held, independent of report completion. Historical compatibility releases have no operational_released_by.';

CREATE OR REPLACE FUNCTION public.workflow_guard_operational_team()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.status = 'released' THEN
    NEW.operational_released_at := COALESCE(NEW.operational_released_at, now());
    NEW.operational_released_by := COALESCE(NEW.operational_released_by, NEW.updated_by);
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.operational_released_at := NULL;
    NEW.operational_released_by := NULL;
  ELSIF (OLD.status = 'released' AND NEW.status IN ('accepted','assigned','in_progress'))
    OR NEW.assigned_officer_ids IS DISTINCT FROM OLD.assigned_officer_ids
    OR NEW.assigned_resource_ids IS DISTINCT FROM OLD.assigned_resource_ids
    OR (OLD.operational_released_at IS NOT NULL AND NEW.status IN ('accepted','assigned','in_progress')) THEN
    NEW.operational_released_at := NULL;
    NEW.operational_released_by := NULL;
  END IF;
  IF NEW.operational_released_at IS NULL AND (TG_OP = 'INSERT'
    OR NEW.assigned_officer_ids IS DISTINCT FROM OLD.assigned_officer_ids
    OR NEW.assigned_resource_ids IS DISTINCT FROM OLD.assigned_resource_ids
    OR OLD.operational_released_at IS NOT NULL) THEN
    PERFORM 1 FROM public.profiles WHERE id = ANY(NEW.assigned_officer_ids) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.agency_resources WHERE id = ANY(NEW.assigned_resource_ids) ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.id IS DISTINCT FROM NEW.id AND a.status <> 'released' AND a.operational_released_at IS NULL
        AND (a.assigned_officer_ids && NEW.assigned_officer_ids OR a.assigned_resource_ids && NEW.assigned_resource_ids)) THEN
      RAISE EXCEPTION 'assignment_conflict: A station must release its team before these officers or resources can be assigned again' USING ERRCODE='40001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER station_team_operational_hold BEFORE INSERT OR UPDATE
ON public.incident_station_assignments FOR EACH ROW EXECUTE FUNCTION public.workflow_guard_operational_team();

-- Existing submission/publication functions can complete documentation, but
-- their automatic availability writes must not release an operational hold.
CREATE OR REPLACE FUNCTION public.workflow_guard_held_availability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.status = 'available' THEN
    IF TG_TABLE_NAME = 'profiles' THEN
      IF EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.status <> 'released' AND a.operational_released_at IS NULL AND NEW.id = ANY(a.assigned_officer_ids)) THEN
        NEW.status := CASE WHEN OLD.status = 'available' THEN 'busy' ELSE OLD.status END;
      END IF;
    ELSIF EXISTS (SELECT 1 FROM public.incident_station_assignments a
      WHERE a.status <> 'released' AND a.operational_released_at IS NULL AND NEW.id = ANY(a.assigned_resource_ids)) THEN
      NEW.status := CASE WHEN OLD.status = 'available' THEN 'deployed' ELSE OLD.status END;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER officer_operational_availability BEFORE UPDATE OF status
ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.workflow_guard_held_availability();
CREATE TRIGGER resource_operational_availability BEFORE UPDATE OF status
ON public.agency_resources FOR EACH ROW EXECUTE FUNCTION public.workflow_guard_held_availability();

CREATE OR REPLACE FUNCTION public.release_station_operational_team(
 p_assignment_id bigint, p_expected_revision integer, p_actor_id uuid,
 p_notes text DEFAULT 'Station confirmed team released and ready for another incident'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a public.incident_station_assignments%ROWTYPE; v_before jsonb;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO a FROM public.incident_station_assignments WHERE id=p_assignment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Station team not found'; END IF;
  PERFORM 1 FROM public.incidents WHERE id=a.incident_id FOR UPDATE;
  IF NOT public.workflow_actor_is_station_dispatcher(a.station_id,p_actor_id) THEN
    RAISE EXCEPTION 'Only this station dispatcher or a system administrator can release its team' USING ERRCODE='42501';
  END IF;
  SELECT * INTO a FROM public.incident_station_assignments WHERE id=p_assignment_id FOR UPDATE;
  IF a.operational_released_at IS NOT NULL THEN RETURN to_jsonb(a); END IF;
  IF p_expected_revision IS NULL OR a.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'assignment_conflict: Team changed. Refresh before releasing it' USING ERRCODE='40001';
  END IF;
  v_before := to_jsonb(a);
  PERFORM 1 FROM public.profiles WHERE id=ANY(a.assigned_officer_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.agency_resources WHERE id=ANY(a.assigned_resource_ids) ORDER BY id FOR UPDATE;
  -- Retain the roster and actual report completion for publication and history.
  UPDATE public.incident_station_assignments SET status='released', operational_released_at=now(),
    operational_released_by=p_actor_id, revision=revision+1, updated_by=p_actor_id, updated_at=now() WHERE id=a.id;
  UPDATE public.profiles p SET status='available' WHERE p.id=ANY(a.assigned_officer_ids) AND p.status='busy'
    AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments x WHERE x.operational_released_at IS NULL
      AND x.status <> 'released' AND p.id=ANY(x.assigned_officer_ids));
  UPDATE public.agency_resources r SET status='available', updated_at=now()
    WHERE r.id=ANY(a.assigned_resource_ids) AND r.status='deployed'
    AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments x WHERE x.operational_released_at IS NULL
      AND x.status <> 'released' AND r.id=ANY(x.assigned_resource_ids));
  INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,before_state,after_state,actor_id,notes)
    SELECT incident_id,id,'station_operational_team_released',v_before,to_jsonb(x),p_actor_id,p_notes
    FROM public.incident_station_assignments x WHERE id=a.id;
  IF NOT EXISTS (SELECT 1 FROM public.incident_station_assignments x
      WHERE x.incident_id=a.incident_id AND x.operational_released_at IS NULL AND x.status <> 'released')
    AND NOT EXISTS (SELECT 1 FROM public.backup_requests b WHERE b.incident_id=a.incident_id AND b.status IN ('pending','acknowledged')) THEN
    UPDATE public.incidents SET status='resolved', resolved_at=COALESCE(resolved_at,now()),updated_at=now(),updated_by=p_actor_id::text
      WHERE id=a.incident_id AND status IN ('assigned','in_progress','responding');
    IF FOUND THEN PERFORM public.workflow_record_status_history(a.incident_id,'resolved','All stations explicitly released their teams',p_actor_id,now()); END IF;
  END IF;
  RETURN (SELECT to_jsonb(x) FROM public.incident_station_assignments x WHERE id=a.id);
END $$;

-- Released officers may still finish their documentation while the incident
-- remains open. A report retry must not reactivate their operational hold.
DO $$
DECLARE v_definition text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='submit_responder_contribution';
  IF position('status = CASE WHEN v_done THEN' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Submission function changed; review report completion before migrating';
  END IF;
  v_definition := replace(v_definition, '''accepted'', ''assigned'', ''in_progress'', ''completed''',
    '''accepted'', ''assigned'', ''in_progress'', ''completed'', ''released''');
  v_definition := replace(v_definition, 'status = CASE WHEN v_done THEN',
    'status = CASE WHEN operational_released_at IS NOT NULL THEN status WHEN v_done THEN');
  v_definition := replace(v_definition, 'IF v_unfinished = 0 THEN',
    'IF v_unfinished = 0 AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments x WHERE x.incident_id=p_incident_id AND x.status <> ''released'' AND x.operational_released_at IS NULL) THEN');
  EXECUTE v_definition;
END $$;

CREATE POLICY "Dispatchers read explicitly released incidents" ON public.incidents FOR SELECT TO authenticated
USING (EXISTS (SELECT 1 FROM public.incident_station_assignments a
  WHERE a.incident_id=incidents.id AND a.operational_released_by IS NOT NULL
    AND public.workflow_actor_is_station_dispatcher(a.station_id,auth.uid())));

REVOKE ALL ON FUNCTION public.release_station_operational_team(bigint,integer,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.release_station_operational_team(bigint,integer,uuid,text) TO authenticated,service_role;

-- A lead may submit, be explicitly released, and have the final report
-- published later. Release retains the lead roster and submitted evidence.
DO $$
DECLARE v_definition text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='publish_final_report';
  IF position('AND a.status <> ''released''' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'Publication function changed; review the lead-report validation before migrating';
  END IF;
  v_definition := replace(v_definition, 'AND a.status <> ''released''', 'AND a.station_id = v_incident.assigned_station_id');
  EXECUTE v_definition;
END $$;

COMMIT;
