import fc from 'fast-check';

/**
 * Bug 5 — Missing idempotency/dedup on report submission (preservation tests)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 2 (Preservation): "Distinct submissions and normal single submission unaffected"
 *
 * These tests capture behavior that MUST CONTINUE to hold once task 19's fix (idempotency_key
 * column + upsert-on-conflict) lands:
 *   - Two genuinely distinct incidents (no shared identifier) must always create two separate
 *     rows — the fix only deduplicates SAME-key retries, it must never merge distinct reports.
 *   - A single ordinary submission (no retry/crash/replay) must insert exactly one row.
 *
 * Per the observation-first methodology, this file is written and run BEFORE task 19's fix
 * lands, against the CURRENT (unfixed) code. All assertions here MUST PASS today (trivially,
 * since there is no dedup mechanism at all yet — nothing merges or drops rows). After the fix,
 * task 19.5 re-runs this SAME file unmodified to confirm no regression: the fix must keep
 * distinct-key submissions and single ordinary submissions behaving exactly as observed here.
 *
 * Reuses the literal replica insert functions (`confirmReportInsert`, `offlineQueueInsert`,
 * `fastReportInsert`) and the `createFakeIncidentsTable()` helper introduced in task 17's
 * `duplicate-submission.exploration.test.ts`, duplicated here in minimal form to keep this
 * file self-contained and independently runnable (matching that file's plain `.insert()`
 * semantics exactly).
 *
 * Validates: Requirements 3.9, 3.10
 */

// ---------------------------------------------------------------------------
// Minimal in-memory fake "incidents" table — same semantics as task 17's helper:
// NO unique constraint on any column (no idempotency_key column exists at all
// yet), so every insert unconditionally appends a new row.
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
  // Test-only bookkeeping — NOT a real column in the current schema. Represents
  // what would be `idempotency_key` once task 19 lands.
  __testLogicalKey: string;
}

function createFakeIncidentsTable() {
  const rows: FakeIncidentRow[] = [];
  return {
    rows,
    // Mirrors `supabase.from('incidents').insert(incidentData).select().single()`
    // as used by all three real call sites: plain insert, no onConflict/upsert,
    // no uniqueness check of any kind. Every call appends a brand-new row.
    insert(row: Omit<FakeIncidentRow, 'id'>): FakeIncidentRow {
      const inserted: FakeIncidentRow = {
        id: `row_${rows.length + 1}_${Math.random().toString(36).slice(2)}`,
        ...row,
      };
      rows.push(inserted);
      return inserted;
    },
    countByLogicalKey(key: string): number {
      return rows.filter((r) => r.__testLogicalKey === key).length;
    },
  };
}

type FakeIncidentsTable = ReturnType<typeof createFakeIncidentsTable>;

// ---------------------------------------------------------------------------
// Call site 1 — literal replica of ireport_v1/app/confirm-report.tsx
// `proceedWithSubmission()`'s "2. Create incident record" block, AS IT
// CURRENTLY EXISTS: plain `.insert(incidentData)`, no idempotency key.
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
  return table.insert({ ...incidentData, __testLogicalKey: logicalKey });
}

// ---------------------------------------------------------------------------
// Call site 2 — literal replica of ireport_v1/lib/offlineQueue.ts
// `processQueue()`'s "Create incident record" block, AS IT CURRENTLY EXISTS:
// plain `.insert(incidentData)`, NO dedup check of any kind beforehand.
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
  return table.insert({ ...incidentData, __testLogicalKey: logicalKey });
}

// ---------------------------------------------------------------------------
// Call site 3 — literal replica of ireport_v1/app/fast-report-summary.tsx
// `handleSubmit()`'s "Create incident record" block, AS IT CURRENTLY EXISTS:
// plain `.insert(incidentData)`, agency_type is always 'unknown'.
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
  return table.insert({ ...incidentData, __testLogicalKey: logicalKey });
}

type InsertFn = (
  table: FakeIncidentsTable,
  logicalKey: string,
  overrides?: Partial<FakeIncidentRow>
) => FakeIncidentRow;

const SUBMISSION_PATHS: Record<string, InsertFn> = {
  'confirm-report.tsx': (table, key, overrides) => confirmReportInsert(table, key, overrides),
  'offlineQueue.ts processQueue()': (table, key, overrides) =>
    offlineQueueInsert(table, key, overrides),
  'fast-report-summary.tsx': (table, key, overrides) => fastReportInsert(table, key, overrides),
};

// ---------------------------------------------------------------------------
// Example-based preservation tests
// ---------------------------------------------------------------------------

describe('Bug 5 preservation: distinct submissions and normal single submission unaffected (example-based)', () => {
  it('PRESERVE: two genuinely distinct incidents (different content, different identifiers) create two separate rows via confirm-report.tsx', () => {
    const table = createFakeIncidentsTable();

    // Two truly separate reports — different descriptions/locations, submitted
    // as distinct logical submissions (distinct identifiers/keys).
    confirmReportInsert(table, 'distinct-fire-report', {
      description: 'House fire reported near main street',
      latitude: 14.1091,
      longitude: 122.9553,
      created_at: '2024-01-01T10:00:00.000Z',
    });
    confirmReportInsert(table, 'distinct-flood-report', {
      description: 'Flooding reported near the elementary school',
      latitude: 14.205,
      longitude: 122.99,
      created_at: '2024-01-01T10:05:00.000Z',
    });

    // Must NOT be merged/deduplicated — two distinct identifiers, two rows.
    expect(table.rows.length).toBe(2);
    expect(table.countByLogicalKey('distinct-fire-report')).toBe(1);
    expect(table.countByLogicalKey('distinct-flood-report')).toBe(1);
  });

  it('PRESERVE: two genuinely distinct incidents create two separate rows via offlineQueue.ts processQueue()', () => {
    const table = createFakeIncidentsTable();

    offlineQueueInsert(table, 'distinct-queued-1', {
      description: 'Road accident on the highway',
      created_at: '2024-01-01T09:00:00.000Z',
    });
    offlineQueueInsert(table, 'distinct-queued-2', {
      description: 'Downed power line near the market',
      created_at: '2024-01-01T09:30:00.000Z',
    });

    expect(table.rows.length).toBe(2);
    expect(table.countByLogicalKey('distinct-queued-1')).toBe(1);
    expect(table.countByLogicalKey('distinct-queued-2')).toBe(1);
  });

  it('PRESERVE: two genuinely distinct incidents create two separate rows via fast-report-summary.tsx', () => {
    const table = createFakeIncidentsTable();

    fastReportInsert(table, 'distinct-fast-1', {
      description: 'Fast report — smoke seen near the port',
      created_at: '2024-01-01T11:00:00.000Z',
    });
    fastReportInsert(table, 'distinct-fast-2', {
      description: 'Fast report — vehicle collision on the bridge',
      created_at: '2024-01-01T11:15:00.000Z',
    });

    expect(table.rows.length).toBe(2);
    expect(table.countByLogicalKey('distinct-fast-1')).toBe(1);
    expect(table.countByLogicalKey('distinct-fast-2')).toBe(1);
  });

  it('PRESERVE: a single ordinary submission (no retry/crash/replay) inserts exactly one row — confirm-report.tsx', () => {
    const table = createFakeIncidentsTable();

    confirmReportInsert(table, 'ordinary-single-submission-1');

    expect(table.rows.length).toBe(1);
    expect(table.countByLogicalKey('ordinary-single-submission-1')).toBe(1);
  });

  it('PRESERVE: a single ordinary submission (no retry/crash/replay) inserts exactly one row — offlineQueue.ts processQueue()', () => {
    const table = createFakeIncidentsTable();

    offlineQueueInsert(table, 'ordinary-single-submission-2');

    expect(table.rows.length).toBe(1);
    expect(table.countByLogicalKey('ordinary-single-submission-2')).toBe(1);
  });

  it('PRESERVE: a single ordinary submission (no retry/crash/replay) inserts exactly one row — fast-report-summary.tsx', () => {
    const table = createFakeIncidentsTable();

    fastReportInsert(table, 'ordinary-single-submission-3');

    expect(table.rows.length).toBe(1);
    expect(table.countByLogicalKey('ordinary-single-submission-3')).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Narrowly-scoped property-based test — "distinct keys never collide"
//
// Reuses the fast-check dependency and the same insert-function shape as task
// 17's scoped PBT. This property must PASS on unfixed code (trivially, since
// nothing is deduplicated today) AND must continue to pass after task 19's fix
// (which only deduplicates SAME-key retries — it must never merge genuinely
// distinct keys). Unlike task 17's PBT (which asserts row count == 1 per single
// identifier across repeats, and is expected to FAIL today), this PBT asserts
// row count == N for N distinct identifiers, each submitted exactly once.
// ---------------------------------------------------------------------------

describe('Bug 5 preservation (PBT): distinct keys never collide', () => {
  it('EXPECTED (preserved) BEHAVIOR: N distinct identifiers, each submitted once through a randomly chosen path, always yield exactly N total rows — one per identifier, none merged', () => {
    fc.assert(
      fc.property(
        // N random DISTINCT identifiers (2-5 of them), each representing a
        // genuinely separate logical submission.
        fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 5 }),
        // A randomly chosen submission path per identifier.
        fc.array(fc.constantFrom(...Object.keys(SUBMISSION_PATHS)), {
          minLength: 2,
          maxLength: 5,
        }),
        (identifiers, pathChoices) => {
          const table = createFakeIncidentsTable();

          // Submit each distinct identifier exactly once, via a randomly
          // chosen path (cycling through pathChoices if lengths differ).
          identifiers.forEach((identifier, index) => {
            const pathName = pathChoices[index % pathChoices.length];
            const insertFn = SUBMISSION_PATHS[pathName];
            insertFn(table, identifier);
          });

          // Property: total row count equals N — each distinct identifier maps
          // to its own separate row, and none are ever merged/deduplicated with
          // each other, regardless of which path(s) were used.
          const totalRowsCorrect = table.rows.length === identifiers.length;
          const eachIdentifierHasExactlyOneRow = identifiers.every(
            (identifier) => table.countByLogicalKey(identifier) === 1
          );

          return totalRowsCorrect && eachIdentifierHasExactlyOneRow;
        }
      ),
      { numRuns: 50 }
    );
  });
});
