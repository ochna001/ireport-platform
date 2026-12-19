BEGIN;

ALTER TABLE ireport_demo_control.switch_requests
  ADD COLUMN operation text NOT NULL DEFAULT 'switch';

ALTER TABLE ireport_demo_control.switch_requests
  DROP CONSTRAINT switch_requests_check,
  ADD CONSTRAINT demo_dataset_request_operation_check CHECK (
    (operation = 'switch' AND target IN ('demo', 'old') AND target <> expected)
    OR (operation = 'reset_demo' AND expected = 'demo' AND target = 'demo')
  );

CREATE OR REPLACE FUNCTION public.demo_dataset_api(
  p_key text,
  p_action text,
  p_id uuid DEFAULT NULL,
  p_expected text DEFAULT NULL,
  p_target text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  worker ireport_demo_control.switch_worker%ROWTYPE;
  request ireport_demo_control.switch_requests%ROWTYPE;
BEGIN
  SELECT * INTO worker FROM ireport_demo_control.switch_worker WHERE singleton;
  IF p_key IS NULL OR p_key !~ '^[A-Za-z0-9_-]{43}$' OR worker.key_hash IS NULL
      OR worker.key_hash <> pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')) THEN
    RAISE EXCEPTION 'This Admin build does not have shared dataset access.' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'status' THEN
    IF worker.heartbeat_at < now() - interval '30 seconds' THEN
      RAISE EXCEPTION 'The dataset service is offline. Wait for the demo host to reconnect.';
    END IF;
    RETURN worker.snapshot;
  END IF;

  IF p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('switch', 'reset_demo', 'request') THEN
    RAISE EXCEPTION 'Invalid dataset request.';
  END IF;

  IF p_action IN ('switch', 'reset_demo') THEN
    IF p_action = 'reset_demo' THEN
      p_expected := 'demo';
      p_target := 'demo';
    ELSIF p_expected IS NULL OR p_target IS NULL OR p_expected NOT IN ('demo', 'old')
        OR p_target NOT IN ('demo', 'old') OR p_expected = p_target THEN
      RAISE EXCEPTION 'Choose the other dataset.';
    END IF;
    -- Serialize submissions and keep a retry of the same request idempotent.
    PERFORM pg_catalog.pg_advisory_xact_lock(190466911, 3);
    SELECT * INTO request FROM ireport_demo_control.switch_requests WHERE id = p_id;
    IF FOUND THEN
      IF request.operation <> p_action OR request.expected <> p_expected OR request.target <> p_target THEN
        RAISE EXCEPTION 'This request ID belongs to a different switch.';
      END IF;
    ELSE
      IF EXISTS (SELECT 1 FROM ireport_demo_control.switch_requests WHERE state IN ('queued', 'running')) THEN
        RAISE EXCEPTION 'A dataset switch is already in progress.';
      END IF;
      SELECT * INTO worker FROM ireport_demo_control.switch_worker WHERE singleton;
      IF worker.heartbeat_at < now() - interval '30 seconds' THEN
        RAISE EXCEPTION 'The dataset service is offline. Wait for the demo host to reconnect.';
      END IF;
      IF p_action = 'reset_demo' AND worker.snapshot->>'canResetDemo' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'The demo host is updating. Refresh Settings and try again.';
      END IF;
      IF worker.snapshot->>'active' IS DISTINCT FROM p_expected THEN
        IF p_action = 'reset_demo' THEN RAISE EXCEPTION 'Switch to Demo dataset before resetting it.'; END IF;
        RAISE EXCEPTION 'The active dataset changed. Refresh Settings and try again.';
      END IF;
      INSERT INTO ireport_demo_control.switch_requests (id, operation, expected, target)
      VALUES (p_id, p_action, p_expected, p_target) RETURNING * INTO request;
    END IF;
  ELSE
    SELECT * INTO request FROM ireport_demo_control.switch_requests WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Dataset request was not found.'; END IF;
  END IF;

  RETURN jsonb_build_object('state', request.state, 'stage', request.stage, 'result', request.result, 'error', request.error);
END $$;

REVOKE ALL ON FUNCTION public.demo_dataset_api(text, text, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.demo_dataset_api(text, text, uuid, text, text) TO anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
