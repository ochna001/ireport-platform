BEGIN;

CREATE SCHEMA IF NOT EXISTS ireport_demo_control;
REVOKE ALL ON SCHEMA ireport_demo_control FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS ireport_demo_control.switch_worker (
  singleton boolean PRIMARY KEY CHECK (singleton),
  key_hash bytea NOT NULL,
  snapshot jsonb NOT NULL,
  heartbeat_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS ireport_demo_control.switch_requests (
  id uuid PRIMARY KEY,
  expected text NOT NULL CHECK (expected IN ('demo', 'old')),
  target text NOT NULL CHECK (target IN ('demo', 'old') AND target <> expected),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
  stage text CHECK (stage IN ('prepare', 'backup', 'load', 'verify')),
  result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS demo_dataset_one_open_request
  ON ireport_demo_control.switch_requests ((1)) WHERE state IN ('queued', 'running');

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

  IF p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('switch', 'request') THEN
    RAISE EXCEPTION 'Invalid dataset request.';
  END IF;

  IF p_action = 'switch' THEN
    IF p_expected IS NULL OR p_target IS NULL OR p_expected NOT IN ('demo', 'old')
        OR p_target NOT IN ('demo', 'old') OR p_expected = p_target THEN
      RAISE EXCEPTION 'Choose the other dataset.';
    END IF;
    -- Serialize submissions and keep a retry of the same request idempotent.
    PERFORM pg_catalog.pg_advisory_xact_lock(190466911, 3);
    SELECT * INTO request FROM ireport_demo_control.switch_requests WHERE id = p_id;
    IF FOUND THEN
      IF request.expected <> p_expected OR request.target <> p_target THEN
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
      IF worker.snapshot->>'active' IS DISTINCT FROM p_expected THEN
        RAISE EXCEPTION 'The active dataset changed. Refresh Settings and try again.';
      END IF;
      INSERT INTO ireport_demo_control.switch_requests (id, expected, target)
      VALUES (p_id, p_expected, p_target) RETURNING * INTO request;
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
