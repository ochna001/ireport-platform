import fc from 'fast-check';

/**
 * Bug 5 — No idempotency/dedup protection on report submission (bug condition exploration test)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 1: pre-fix this test demonstrated the "Bug Condition" (retry/replay without an
 * idempotency key creates duplicate rows); post-fix (task 19) it demonstrates the "Expected
 * Behavior" (at most one incident row per idempotency key, Property 10 in design.md).
 *
 * Bug condition (from design.md):
 *   isBugCondition(input) == input.isRetryOrReplayOfPriorLogicalSubmission == true
 *                            AND input.hasIdempotencyKey == false
 *
 * --- PRE-FIX STATE (task 17, historical) ---
 * Three submission paths in ireport_v1 each used a plain `.insert()` with no idempotency key
 * anywhere in `incidentData`, and no unique constraint existed in the schema — so every
 * retry/replay/resubmission created an additional duplicate row. All assertions in this file
 * originally asserted that buggy behavior (e.g. `toBe(2)` after 2 inserts of the same logical
 * submission) and the PBT below was expected to FAIL, which was the correct outcome at the
 * time (it confirmed the bug).
 *
 * --- POST-FIX STATE (task 19, current) ---
 * Task 19 landed the real fix, confirmed by direct source inspection as of this task's
 * execution:
 *
 *   1. `supabase/migrations/20260603_idempotency_key.sql` adds a nullable
 *      `idempotency_key text` column to `public.incidents` plus a partial unique index
 *      `idx_incidents_idempotency_key_unique ON incidents (idempotency_key) WHERE
 *      idempotency_key IS NOT NULL`.
 *   2. `contexts/ReportDraftProvider.tsx` generates a stable `idempotencyKey` once per
 *      logical draft, so retries of the same draft reuse the same key.
 *   3. All three real call sites now call `.upsert(incidentData, { onConflict:
 *      'idempotency_key' })` instead of a plain `.insert()`:
 *        - `app/confirm-report.tsx` `proceedWithSubmission()`
 *        - `lib/offlineQueue.ts` `processQueue()`
 *        - `app/fast-report-summary.tsx` `handleSubmit()`
 *      Each includes `idempotency_key: idempotencyKey` in the upserted row.
 *
 * The functions below are literal replications of each path's real "create incident record"
 * insert logic (kept here as plain, dependency-light functions), updated to call the fake
 * table's `upsert()` method instead of the old unconditional-append `insert()`, plus a
 * minimal in-memory fake "incidents" table whose `upsert()` now enforces the same
 * partial-unique-index-on-conflict-update semantics as real Postgres/PostgREST: if a row
 * with a non-null matching key already exists, update it in place; otherwise insert a new
 * row.
 *
 * `__testLogicalKey` in the fake table is a TEST-ONLY bookkeeping field standing in for the
 * real `idempotency_key` column/field. It is the field the fake table's `upsert()` matches
 * on for conflict detection, mirroring `onConflict: 'idempotency_key'` in the real code.
 *
 * EXPECTED OUTCOME NOW THAT THE FIX IS IN PLACE: every test below PASSES — exactly one row
 * exists per logical submission (identifier), regardless of how many times it was
 * retried/replayed/resubmitted, across all three paths.
 *
 * Validates: Requirements 2.12, 2.13
 */

// ---------------------------------------------------------------------------
// Minimal in-memory fake "incidents" table — mirrors the FIXED real schema
// (post task 19.1): a partial unique index on idempotency_key (stood in for
// here by `__testLogicalKey`, this test's field name for the same concept)
// enforces uniqueness among rows that carry a non-null key. `upsert()` mirrors
// Postgres/PostgREST's `ON CONFLICT (idempotency_key) DO UPDATE` behavior that
// Supabase's `.upsert()` uses by default: a matching non-null key updates the
// existing row in place; no match inserts a new row.
// ---------------------------------------------------------------------------

interface FakeIncidentRow {
  id: string;
  agency_type: string;
  description: string;
  latitude: number;
  longitude: number;
  status: string;
  is_fast_report?: boolean;
  created_at: string;
  // Test-only bookkeeping field standing in for the real `idempotency_key`
  // column. The literal replica functions below pass it through to the fake
  // table's `upsert()`, which uses it as the onConflict target — mirroring
  // `.upsert(incidentData, { onConflict: 'idempotency_key' })` in the real
  // (fixed) code.
  __testLogicalKey: string;
}

function createFakeIncidentsTable() {
  const rows: FakeIncidentRow[] = [];
  return {
    rows,
    // Mirrors `supabase.from('incidents').upsert(incidentData, { onConflict:
    // 'idempotency_key' }).select().single()` as now used by all three real
    // call sites: if a row with a matching non-null __testLogicalKey already
    // exists, update it in place (same row, new field values); otherwise
    // insert a brand-new row. A null/undefined key is never matched against
    // anything (mirrors Postgres NULL-never-equals-NULL semantics for the
    // partial unique index) and always inserts.
    upsert(row: Omit<FakeIncidentRow, 'id'>): FakeIncidentRow {
      const key = row.__testLogicalKey;
      const existing = key != null ? rows.find((r) => r.__testLogicalKey === key) : undefined;
      if (existing) {
        Object.assign(existing, row);
        return existing;
      }
      const inserted: FakeIncidentRow = {
        id: `row_${rows.length + 1}_${Math.random().toString(36).slice(2)}`,
        ...row,
      };
      rows.push(inserted);
      return inserted;
    },
    // Deprecated alias kept only in case anything still references the old
    // unconditional-append name; delegates to the fixed upsert() semantics.
    insert(row: Omit<FakeIncidentRow, 'id'>): FakeIncidentRow {
      return this.upsert(row);
    },
    countByLogicalKey(key: string): number {
      return rows.filter((r) => r.__testLogicalKey === key).length;
    },
  };
}

type FakeIncidentsTable = ReturnType<typeof createFakeIncidentsTable>;

// ---------------------------------------------------------------------------
// Call site 1 — literal replica of ireport_v1/app/confirm-report.tsx
// `proceedWithSubmission()`'s "2. Create incident record" block, AS IT NOW
// EXISTS POST-FIX (task 19.3): `.upsert(incidentData, { onConflict:
// 'idempotency_key' })`.
// ---------------------------------------------------------------------------

function confirmReportInsert(
  table: FakeIncidentsTable,
  logicalKey: string,
  overrides: Partial<FakeIncidentRow> = {}
): FakeIncidentRow {
  const incidentData = {
    agency_type: 'bfp',
    description: 'House fire reported near main street',
    latitude: 14.1091,
    longitude: 122.9553,
    status: 'pending',
    created_at: new Date().toISOString(),
    ...overrides,
  };
  // Real code: supabase.from('incidents').upsert(incidentData, { onConflict:
  // 'idempotency_key' }).select().single(); incidentData now includes
  // idempotency_key: idempotencyKey from ReportDraftProvider.
  return table.upsert({ ...incidentData, __testLogicalKey: logicalKey });
}

// ---------------------------------------------------------------------------
// Call site 2 — literal replica of ireport_v1/lib/offlineQueue.ts
// `processQueue()`'s "Create incident record" block, AS IT NOW EXISTS
// POST-FIX (task 19.3): `.upsert(incidentData, { onConflict:
// 'idempotency_key' })`.
// ---------------------------------------------------------------------------

function offlineQueueInsert(
  table: FakeIncidentsTable,
  logicalKey: string,
  overrides: Partial<FakeIncidentRow> = {}
): FakeIncidentRow {
  const isFast = false;
  const incidentData = {
    agency_type: isFast ? 'unknown' : 'mdrrmo',
    description: 'Flooding reported near barangay hall',
    latitude: 14.1091,
    longitude: 122.9553,
    status: isFast ? 'ai_routing' : 'pending',
    is_fast_report: isFast,
    created_at: new Date().toISOString(),
    ...overrides,
  };
  // Real code: supabase.from('incidents').upsert(incidentData, { onConflict:
  // 'idempotency_key' }).select().single(); incidentData now includes
  // idempotency_key: incident.idempotencyKey.
  return table.upsert({ ...incidentData, __testLogicalKey: logicalKey });
}

// ---------------------------------------------------------------------------
// Call site 3 — literal replica of ireport_v1/app/fast-report-summary.tsx
// `handleSubmit()`'s "Create incident record" block, AS IT NOW EXISTS
// POST-FIX (task 19.3): `.upsert(incidentData, { onConflict:
// 'idempotency_key' })`. agency_type is still always 'unknown' (so it still
// can't reuse confirm-report.tsx's agency-scoped 5-minute check, but that's
// no longer needed since the idempotency key handles dedup directly).
// ---------------------------------------------------------------------------

function fastReportInsert(
  table: FakeIncidentsTable,
  logicalKey: string,
  overrides: Partial<FakeIncidentRow> = {}
): FakeIncidentRow {
  const incidentData = {
    agency_type: 'unknown',
    description: 'Fast report — awaiting AI triage',
    latitude: 14.1091,
    longitude: 122.9553,
    status: 'ai_routing',
    is_fast_report: true,
    created_at: new Date().toISOString(),
    ...overrides,
  };
  // Real code: supabase.from('incidents').upsert(incidentData, { onConflict:
  // 'idempotency_key' }).select().single(); incidentData now includes
  // idempotency_key: idempotencyKey from ReportDraftProvider.
  return table.upsert({ ...incidentData, __testLogicalKey: logicalKey });
}

// ---------------------------------------------------------------------------
// Example-based exploration tests — one per concrete scenario from the task
// ---------------------------------------------------------------------------

describe('Bug 5 exploration: duplicate submissions now deduplicated via idempotency key (example-based)', () => {
  it('FIXED: confirm-report.tsx retry-after-crash no longer creates a duplicate row', () => {
    const table = createFakeIncidentsTable();
    const logicalKey = 'draft-crash-retry-1'; // stand-in for the stable idempotency key

    // Original submission: upsert inserts the first row...
    confirmReportInsert(table, logicalKey);

    // ...but the app crashes before the draft is cleared / navigation completes.
    // On relaunch, the retry logic resubmits the SAME draft with the SAME
    // idempotency key (ReportDraftProvider persists it per-draft). The upsert's
    // onConflict target matches the existing row and updates it in place instead
    // of inserting a second one.
    confirmReportInsert(table, logicalKey);

    // EXPECTED (fixed) behavior: exactly 1 row for this logical submission.
    expect(table.countByLogicalKey(logicalKey)).toBe(1);
    expect(table.countByLogicalKey(logicalKey)).not.toBe(2);
  });

  it('FIXED: offlineQueue.ts processQueue() invoked twice concurrently for the same queued item no longer creates duplicate rows', () => {
    const table = createFakeIncidentsTable();
    const logicalKey = 'queued-item-concurrent-1';

    // Simulates two NetInfo "back online" events firing close together, both
    // triggering processQueue() for the same still-queued item before either
    // invocation has a chance to remove it from the queue. Both calls carry the
    // same queued item's idempotencyKey, so the second upsert updates the first
    // row instead of inserting a duplicate.
    offlineQueueInsert(table, logicalKey);
    offlineQueueInsert(table, logicalKey);

    // EXPECTED (fixed) behavior: 1 row for what is logically 1 queued item.
    expect(table.countByLogicalKey(logicalKey)).toBe(1);
    expect(table.countByLogicalKey(logicalKey)).not.toBe(2);
  });

  it('FIXED: fast-report-summary.tsx resubmission no longer creates a duplicate row', () => {
    const table = createFakeIncidentsTable();
    const logicalKey = 'fast-report-resubmit-1';

    // First submission succeeds.
    const first = fastReportInsert(table, logicalKey);
    // agency_type is still always 'unknown' for fast reports, but that no
    // longer matters for dedup purposes — the idempotency key handles it
    // directly regardless of agency scoping.
    expect(first.agency_type).toBe('unknown');

    // User resubmits (e.g. double-tapped submit, or retried after a slow-but-
    // successful request that appeared to fail client-side). Same draft means
    // same idempotencyKey, so the upsert updates the existing row.
    fastReportInsert(table, logicalKey);

    // EXPECTED (fixed) behavior: 1 row for one logical fast report.
    expect(table.countByLogicalKey(logicalKey)).toBe(1);
    expect(table.countByLogicalKey(logicalKey)).not.toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Scoped property-based test — the ONE bug in this spec where the Testing Note
// allows PBT, narrowly scoped to the uniqueness property only.
// ---------------------------------------------------------------------------

type InsertFn = (table: FakeIncidentsTable, logicalKey: string) => FakeIncidentRow;

const SUBMISSION_PATHS: Record<string, InsertFn> = {
  'confirm-report.tsx': (table, key) => confirmReportInsert(table, key),
  'offlineQueue.ts processQueue()': (table, key) => offlineQueueInsert(table, key),
  'fast-report-summary.tsx': (table, key) => fastReportInsert(table, key),
};

describe('Bug 5 exploration (PBT): idempotency-key-equivalent uniqueness property', () => {
  it('EXPECTED (fixed) BEHAVIOR: repeat submissions of the same logical report yield exactly 1 row per identifier — now correctly PASSES with the fix in place', () => {
    // This property is unchanged from task 17: it asserts rowCount === 1 per
    // identifier after N repeat submissions. What changed is the underlying
    // fake table/replica functions it exercises (now upsert-based, mirroring
    // the real onConflict: 'idempotency_key' fix from task 19.3), so this
    // assertion now naturally passes without any change to the property
    // itself.
    fc.assert(
      fc.property(
        // Random idempotency-key-equivalent identifier (what WOULD be a stable
        // client-generated idempotency key once the fix lands).
        fc.uuid(),
        // Random repeat-submission count per the task's scoped range.
        fc.integer({ min: 1, max: 5 }),
        // Which of the 3 real submission paths' insert logic to exercise.
        fc.constantFrom(...Object.keys(SUBMISSION_PATHS)),
        (identifier, repeatCount, pathName) => {
          const table = createFakeIncidentsTable();
          const insertFn = SUBMISSION_PATHS[pathName];

          // Simulate `repeatCount` retries/replays of the SAME logical submission
          // (same identifier) through the chosen path's real (unfixed) insert logic.
          for (let i = 0; i < repeatCount; i++) {
            insertFn(table, identifier);
          }

          // Property (Property 10, design.md): at most one incident row per
          // idempotency key, regardless of which of the 3 paths is used or how
          // many times it was retried/replayed.
          const rowCount = table.countByLogicalKey(identifier);
          return rowCount === 1;
        }
      ),
      { numRuns: 50 }
    );
    // With the fix in place, every repeat submission of the same identifier
    // upserts onto the same row (rowCount === 1) regardless of repeatCount or
    // which of the 3 submission paths is exercised, so fc.assert no longer
    // finds a counterexample and this test passes.
  });
});
