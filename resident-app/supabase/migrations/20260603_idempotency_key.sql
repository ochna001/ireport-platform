-- Bug 5 fix (incident-lifecycle-consistency): idempotency key for report submission
--
-- Root cause (design.md, Bug 5): none of the three submission paths in ireport_v1
-- (app/confirm-report.tsx, lib/offlineQueue.ts processQueue(), app/fast-report-summary.tsx)
-- attaches any idempotency key to its insert, and there is no unique constraint on any
-- column that would let the database itself reject a duplicate insert caused by a
-- crash-recovery retry, a concurrent double-invocation of processQueue(), or a
-- resubmission from fast-report-summary.tsx. This migration adds the missing DB-level
-- uniqueness guarantee (isBugCondition: no DB-level uniqueness guarantee).
--
-- This migration is purely additive:
--   - Adds a single new nullable column (idempotency_key) to public.incidents. No default,
--     no NOT NULL, so old app builds that don't yet send idempotency_key continue to insert
--     successfully exactly as before — the column simply stays NULL for those rows.
--   - Adds a new partial unique index, not a plain table-level UNIQUE constraint. A plain
--     UNIQUE constraint on idempotency_key would only allow at most one NULL under most
--     interpretations dispatchers might assume, but Postgres unique indexes (and
--     constraints) already treat NULL as distinct from every other NULL by default — so
--     even a plain UNIQUE constraint would technically tolerate many NULLs. The partial
--     index (WHERE idempotency_key IS NOT NULL) is used anyway, deliberately, for two
--     reasons: (1) it makes the "legacy/keyless rows are completely unaffected" intent
--     explicit and self-documenting rather than relying on incidental NULL-handling
--     semantics, and (2) it keeps the index smaller (it only indexes rows that actually
--     carry a key), which matters given `incidents` already has a large legacy row set
--     with no key. Existing rows are therefore untouched by this migration in every sense:
--     no rewrite, no constraint violation risk, no behavior change until a client starts
--     populating idempotency_key.
--   - This is migration order step (a) in design.md -> Migration Ordering and Rollback
--     Safety: deployed FIRST, before Bug 2's tightened status CHECK constraint (step (b)),
--     Bug 1's assign_station_if_unset function (step (c)), and Bug 3's cron/scheduled
--     ai_routing promoter (step (d)). It has no dependency on any of those and none of them
--     depend on it either -- it is listed first purely because it is the most foundational
--     additive, lowest-risk change (new nullable column + partial index only) and unblocks
--     task 19.3's client-side upsert-on-conflict changes as early as possible.
--
-- Rollback safety: this column and index can both be dropped independently without
-- affecting any other column, constraint, or function in this spec. Dropping the index
-- (or the column) simply removes the dedup guarantee; it does not invalidate any existing
-- data or break any other migration.
--
-- Compatibility note for task 19.3 (Supabase upsert onConflict): task 19.3 calls
-- `.upsert({ ...incidentData, idempotency_key: key }, { onConflict: 'idempotency_key' })`
-- from the ireport_v1 client. Supabase's PostgREST resolves `onConflict` by looking for an
-- existing unique constraint or unique index whose columns exactly match the column name(s)
-- passed in `onConflict` -- a partial unique index on a single column (idempotency_key) is
-- a `UNIQUE INDEX ... WHERE idempotency_key IS NOT NULL`, and PostgREST/Postgres's
-- `ON CONFLICT (idempotency_key)` target resolution matches it correctly, since the ON
-- CONFLICT column list matching only requires the index to be unique and to cover exactly
-- those columns -- Postgres does not require the index to be a full (non-partial) unique
-- constraint for ON CONFLICT inference, and PostgREST simply forwards the column list
-- through to `ON CONFLICT (idempotency_key)`. Caveat to be aware of: if the client's
-- upserted row happens to have idempotency_key IS NULL (e.g. a client bug that omits the
-- key), Postgres's ON CONFLICT can never match a NULL value against the partial index (a
-- NULL never equals another NULL for uniqueness/conflict-detection purposes), so the insert
-- will proceed as a plain insert rather than an update/no-op -- this is the correct and
-- desired behavior here (a missing key should not be deduplicated against anything), but it
-- means callers must ensure idempotency_key is always populated with a real value at the
-- call site (task 19.2) for the dedup guarantee to actually apply on a given insert.

-- 1. Additive nullable column
ALTER TABLE public.incidents
    ADD COLUMN IF NOT EXISTS idempotency_key text;

-- 2. Partial unique index: uniqueness enforced only among rows that carry a key.
-- Legacy/keyless rows (idempotency_key IS NULL) are left completely unaffected, since
-- Postgres allows any number of NULLs in a unique index by default, and this index does
-- not even consider NULL rows in the first place because of the WHERE clause.
CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_idempotency_key_unique
    ON public.incidents (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

COMMENT ON COLUMN public.incidents.idempotency_key IS
    'Client-generated stable key (UUID) attached once per logical report draft (Bug 5, incident-lifecycle-consistency), used as the upsert onConflict target to guarantee at most one incident row per logical submission across retries/replays. NULL for legacy rows and any row inserted by a not-yet-updated client build.';
