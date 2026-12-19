BEGIN;

-- Apply the same station ownership rule to older removal/reset/dispatch RPCs.
-- A primary station must not silently release a supporting station's team.
DO $$
DECLARE v_definition text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='workflow_guard_operational_team';
  IF position('IF NEW.status = ''released'' THEN' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Operational guard changed; review release ownership before migrating';
  END IF;
  v_definition := replace(v_definition, 'IF NEW.status = ''released'' THEN',
    'IF NEW.status = ''released'' THEN
      IF TG_OP = ''UPDATE'' AND OLD.status <> ''released'' AND OLD.operational_released_at IS NULL
        AND NOT public.workflow_actor_is_station_dispatcher(OLD.station_id, NEW.updated_by) THEN
        RAISE EXCEPTION ''Only the owning station dispatcher or a system administrator can release this team'' USING ERRCODE=''42501'';
      END IF;');
  EXECUTE v_definition;
END $$;

COMMIT;
