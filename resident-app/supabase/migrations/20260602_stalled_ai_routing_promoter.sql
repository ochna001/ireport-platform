-- Bug 3 fix (incident-lifecycle-consistency): DB-level stalled ai_routing promotion
--
-- Root cause (design.md, Bug 3): both ireportAI-v1/ai_worker.py and ireport-vps/ai_worker.py
-- already implement an in-process `_fallback_worker()` daemon thread that polls every 120s
-- for incidents with status = 'ai_routing' AND created_at < now() - interval '2 minutes' and
-- promotes them to status = 'pending', agency_type = 'unknown', ai_status = 'failed'. That
-- mechanism works, but it lives INSIDE the same Python process that also runs AI triage — if
-- that process is down, crashed, deadlocked, or simply not deployed, the fallback never runs,
-- because there is no independent (DB-level or separate-process) watchdog.
--
-- This migration adds exactly that independent watchdog at the database level, using pg_cron
-- (available as a Supabase extension). It is:
--   - Additive only: it does not alter any existing table, column, constraint, or function.
--     It only adds a new function and a new cron schedule entry.
--   - Independent of both ireportAI-v1/ai_worker.py and ireport-vps/ai_worker.py — it runs
--     entirely inside Postgres and requires neither Python process to be alive.
--   - Idempotent / cannot double-promote: the UPDATE's WHERE clause requires
--     status = 'ai_routing'. Once a row is promoted, its status becomes 'pending', so it no
--     longer matches the WHERE clause on any subsequent run (whether a later cron tick, or an
--     in-process fallback thread that comes back up and polls the same window). No additional
--     guard column or advisory lock is needed beyond the WHERE clause itself — re-running this
--     function repeatedly, or concurrently with either Python fallback, is safe by construction.
--   - This does not replace the existing in-process fallbacks; defense in depth is fine and
--     intentional (design.md, Fix Implementation → Bug 3, point 1).
--   - Mirrors migration order step (d) in design.md → Migration Ordering and Rollback Safety:
--     applied after (a) idempotency_key/index, (b) status CHECK constraint, (c)
--     assign_station_if_unset, and safe to enable before or after any client/worker
--     redeploys since nothing depends on it yet.
--
-- Promotion semantics deliberately match the ireportAI-v1 variant (agency_type = 'unknown'),
-- not the ireport-vps variant (agency_type = 'mdrrmo'). design.md flags the two workers'
-- fallback logic as inconsistent with each other (a secondary drift, out of scope for this
-- bug's acceptance criteria) and 'unknown' is what this task and Bug 2's canonical
-- agency_type set (pnp | bfp | pdrrmo | mdrrmo | unknown) support as the "AI never
-- completed, agency not yet determined" value.
--
-- Fallback note if pg_cron is unavailable on a given deployment (e.g. plan/self-hosted
-- restrictions): the same promote_stalled_ai_routing_incidents() function below can be invoked
-- from a Supabase Edge Function on a cron trigger (`supabase functions deploy` + a scheduled
-- trigger calling `select public.promote_stalled_ai_routing_incidents();` via the Postgres
-- client) instead of `cron.schedule(...)`. The function itself is deployment-mechanism-agnostic;
-- only the scheduling wrapper below would need to be swapped for the Edge Function trigger.

-- 1. Enable pg_cron (no-op if already enabled)
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- 2. Additive promotion function
CREATE OR REPLACE FUNCTION public.promote_stalled_ai_routing_incidents()
RETURNS INTEGER AS $$
DECLARE
    v_promoted_count INTEGER;
BEGIN
    -- Idempotent by construction: only rows still in 'ai_routing' match the WHERE
    -- clause. Once promoted here (or by either Python worker's in-process fallback),
    -- a row's status becomes 'pending' and it can never be matched or re-promoted by
    -- this same WHERE clause again — no extra guard column needed.
    UPDATE public.incidents
    SET agency_type = 'unknown',
        status = 'pending',
        ai_status = 'failed'
    WHERE status = 'ai_routing'
      AND created_at < now() - interval '2 minutes';

    GET DIAGNOSTICS v_promoted_count = ROW_COUNT;
    RETURN v_promoted_count;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION public.promote_stalled_ai_routing_incidents() IS
    'DB-level watchdog (Bug 3, incident-lifecycle-consistency): promotes incidents stuck in '
    'ai_routing for more than 2 minutes to pending/agency_type=unknown/ai_status=failed, '
    'independent of both ireportAI-v1 and ireport-vps AI worker processes. Idempotent: a row '
    'promoted once no longer matches status = ''ai_routing'' so it cannot be double-promoted.';

-- 3. Schedule it to run every minute, matching the 2-minute stall threshold's granularity.
-- cron.schedule is idempotent on job name: re-running this migration updates the existing
-- schedule (by name) instead of creating a duplicate job.
SELECT cron.schedule(
    'promote-stalled-ai-routing',
    '* * * * *',
    'SELECT public.promote_stalled_ai_routing_incidents();'
);
