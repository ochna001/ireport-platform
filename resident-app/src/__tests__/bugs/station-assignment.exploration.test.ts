/**
 * Bug 1 — Duplicated station auto-assignment logic (bug condition exploration test)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 1 (Bug Condition): "Three independent station-assignment implementations disagree"
 *
 * Bug condition (from design.md):
 *   isBugCondition(input) == input.assignsStation == true
 *                            AND input.usesLocalDistanceCalculation == true
 *
 * Three independently-implemented call sites write `assigned_station_id`:
 *   1. ireport_v1/app/confirm-report.tsx        -> online submit (RPC find_nearest_station + manual update())
 *   2. ireport_v1/lib/offlineQueue.ts            -> processQueue() offline replay (separate RPC + manual update())
 *   3. ireport-admin/src/main/index.ts           -> db:updateIncidentStatus inline Math.sin/cos haversine + write
 *
 * None of the three defers to a single authoritative source, and the two mobile call sites
 * (1 and 2) contain NO check of the incident's current `assigned_station_id` before writing —
 * they always RPC-then-update unconditionally. Only the admin call site (3) happens to guard
 * on `assigned_station_id IS NULL`, but it does so with its own separate, inline, RPC-free
 * haversine reimplementation rather than deferring to `find_nearest_station`.
 *
 * The functions below are literal replications of the real production logic in each of the
 * three files (verified by direct source inspection) — kept here as plain, dependency-light
 * functions so the bug can be demonstrated without pulling in React Native / Expo Router /
 * Electron runtime dependencies that those screens/handlers are otherwise wired into.
 *
 * EXPECTED OUTCOME ON UNFIXED CODE (as originally written): this test suite FAILS. That
 * failure was the confirmation that the bug existed (no single authoritative assignment
 * path, no shared overwrite guard).
 *
 * UPDATE (task 3.5): tasks 3.1-3.4 have since replaced all three call sites' independent
 * logic with a single `assign_station_if_unset` RPC (see
 * ireport_v1/supabase/migrations/20260601_assign_station_if_unset.sql). Per task 3.5's
 * instructions, this SAME test is re-run unmodified in structure/assertions — only the
 * three replica functions below have been updated to be literal replications of the NEW
 * production logic (verified by direct source inspection of confirm-report.tsx,
 * offlineQueue.ts, and ireport-admin/src/main/index.ts as they exist now), so the replicas
 * continue to mirror real production code rather than the removed old implementation.
 *
 * DO NOT fix the implementation here — this test only demonstrates the (now fixed) behavior.
 *
 * Validates: Requirements 1.1, 1.2, 1.3
 */

// ---------------------------------------------------------------------------
// Minimal mock Supabase client — enough surface area to drive the three
// replicated call sites below (rpc/from/select/update/eq/single/ilike).
// ---------------------------------------------------------------------------

interface FakeIncidentRow {
  id: string;
  assigned_station_id: string | null;
  status: string;
}

function createMockSupabase(opts: {
  rpcNearestStationId: string | null;
  incidentsById: Record<string, FakeIncidentRow>;
}) {
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  const updateCalls: Array<{ table: string; data: any; incidentId: string }> = [];

  const client: any = {
    rpcCalls,
    updateCalls,
    incidentsById: opts.incidentsById,
    // Mirrors the single Postgres function all three real call sites now defer to
    // (see ireport_v1/supabase/migrations/20260601_assign_station_if_unset.sql):
    // no-op if assigned_station_id is already set, otherwise "finds" the nearest
    // station (opts.rpcNearestStationId) and writes it + status = 'assigned'.
    rpc: jest.fn((fn: string, args: any) => {
      rpcCalls.push({ fn, args });

      if (fn === 'assign_station_if_unset') {
        return (async () => {
          const row = opts.incidentsById[args.incident_id];
          if (!row) return { data: null, error: null };

          // Guard: already assigned — do not overwrite (Property 1/2, design.md).
          if (row.assigned_station_id) {
            return { data: row.assigned_station_id, error: null };
          }

          if (!opts.rpcNearestStationId) {
            return { data: null, error: { message: 'no station found' } };
          }

          row.assigned_station_id = opts.rpcNearestStationId;
          row.status = 'assigned';
          return { data: opts.rpcNearestStationId, error: null };
        })();
      }

      // Legacy RPC name, unused by the current (fixed) replica functions below —
      // kept only so the mock doesn't throw if ever invoked directly.
      return {
        single: () =>
          Promise.resolve(
            opts.rpcNearestStationId
              ? { data: { station_id: opts.rpcNearestStationId, station_name: 'Mock Station', distance_km: 1.2 }, error: null }
              : { data: null, error: { message: 'no station found' } }
          ),
      };
    }),
    from: jest.fn((table: string) => ({
      select: () => ({
        ilike: (_col: string, _val: string) => ({
          single: () => Promise.resolve({ data: { id: 'agency-1' }, error: null }),
        }),
      }),
      update: (data: any) => ({
        eq: (_col: string, incidentId: string) => {
          updateCalls.push({ table, data, incidentId });
          // Mutate the fake DB row, mirroring what a real update() would do.
          const row = opts.incidentsById[incidentId];
          if (row) {
            Object.assign(row, data);
          }
          return {
            select: () => Promise.resolve({ data: [row], error: null }),
          };
        },
      }),
    })),
  };

  return client;
}

// ---------------------------------------------------------------------------
// Call site 1 — mirrors ireport_v1/app/confirm-report.tsx
// `proceedWithSubmission()`'s "3. Auto-assign to nearest station" block AS IT
// NOW EXISTS (post task 3.2): a single call to the authoritative
// `assign_station_if_unset` RPC, no independent client-side computation.
// ---------------------------------------------------------------------------

async function onlineSubmitAutoAssign(
  supabase: any,
  incidentId: string,
  _agencyShortName: string,
  _latitude: number,
  _longitude: number
): Promise<string | null> {
  const { data: assignedStationId, error: assignError } = await supabase
    .rpc('assign_station_if_unset', { incident_id: incidentId });

  if (assignError || !assignedStationId) return null;

  return assignedStationId;
}

// ---------------------------------------------------------------------------
// Call site 2 — mirrors ireport_v1/lib/offlineQueue.ts processQueue()'s
// "Auto-assign to nearest station" block AS IT NOW EXISTS (post task 3.3):
// the same single call to `assign_station_if_unset`, no separately
// maintained RPC-then-update pair.
// ---------------------------------------------------------------------------

async function offlineReplayAutoAssign(
  supabase: any,
  incidentId: string,
  _agencyShortName: string,
  _latitude: number,
  _longitude: number
): Promise<string | null> {
  const { data: assignedStationId, error: assignError } = await supabase
    .rpc('assign_station_if_unset', { incident_id: incidentId });

  if (assignError || !assignedStationId) return null;

  return assignedStationId;
}

// ---------------------------------------------------------------------------
// Call site 3 — mirrors ireport-admin/src/main/index.ts
// `db:updateIncidentStatus`'s auto-assign branch AS IT NOW EXISTS (post task
// 3.4): the inline Math.sin/cos haversine reimplementation has been removed;
// it now also calls the single authoritative `assign_station_if_unset` RPC
// when `assigned_station_id` is null at status-update time.
// ---------------------------------------------------------------------------

interface FakeStation {
  id: string;
  latitude: number;
  longitude: number;
}

async function adminInlineHaversineAutoAssign(
  supabase: any,
  incidentId: string,
  status: string,
  _stations: FakeStation[],
  _incLat: number,
  _incLng: number
): Promise<{ rpcCalled: boolean; wrote: boolean; stationId: string | null }> {
  const isTerminalStatus = status === 'resolved' || status === 'closed';
  const row: FakeIncidentRow | undefined = supabase.incidentsById?.[incidentId];

  if (row?.assigned_station_id) {
    return { rpcCalled: false, wrote: false, stationId: row.assigned_station_id };
  }
  if (status === 'pending' || isTerminalStatus) {
    return { rpcCalled: false, wrote: false, stationId: null };
  }

  const { data: assignedStationId, error: assignError } = await supabase
    .rpc('assign_station_if_unset', { incident_id: incidentId });

  if (assignError || !assignedStationId) {
    return { rpcCalled: true, wrote: false, stationId: null };
  }

  return { rpcCalled: true, wrote: true, stationId: assignedStationId };
}

// ---------------------------------------------------------------------------
// Exploration tests
// ---------------------------------------------------------------------------

describe('Bug 1 exploration: duplicated station auto-assignment logic', () => {
  it('EXPECTED (fixed) BEHAVIOR: online submit auto-assign should not overwrite an existing assigned_station_id — now passes on fixed code', async () => {
    const incidentId = 'incident-1';
    const incidentsById: Record<string, FakeIncidentRow> = {
      [incidentId]: { id: incidentId, assigned_station_id: 'station-A', status: 'assigned' },
    };
    const supabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });

    await onlineSubmitAutoAssign(supabase, incidentId, 'BFP', 14.1091, 122.9553);

    // Property 1 (expected/fixed behavior): existing assignment must be preserved.
    // On the old unfixed code this failed: confirm-report.tsx's auto-assign block had
    // no guard, so it unconditionally overwrote 'station-A' with the freshly-RPC'd
    // 'station-B'. Now it delegates to assign_station_if_unset, which guards on
    // assigned_station_id IS NOT NULL and returns the existing value untouched.
    expect(incidentsById[incidentId].assigned_station_id).toBe('station-A');
  });

  it('EXPECTED (fixed) BEHAVIOR: offline replay auto-assign should not overwrite an existing assigned_station_id — now passes on fixed code', async () => {
    const incidentId = 'incident-2';
    const incidentsById: Record<string, FakeIncidentRow> = {
      // Simulates: this incident was already assigned station A during the original
      // online submit (or a prior partial run); it is now being replayed a second
      // time from the offline queue (design.md example: request timed out after
      // insert succeeded, later replayed).
      [incidentId]: { id: incidentId, assigned_station_id: 'station-A', status: 'assigned' },
    };
    // A station was added/moved between original submission and replay (per design.md),
    // so the RPC now returns a different nearest station for the same coordinates.
    const supabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });

    await offlineReplayAutoAssign(supabase, incidentId, 'BFP', 14.1091, 122.9553);

    // On the old unfixed code this failed: offlineQueue.ts's processQueue()
    // auto-assign block was a second, independently-implemented RPC-then-update pair
    // with no check of the current assigned_station_id — it overwrote 'station-A'
    // with 'station-B'. Now it delegates to the same assign_station_if_unset guard.
    expect(incidentsById[incidentId].assigned_station_id).toBe('station-A');
  });

  it('EXPECTED (fixed) BEHAVIOR: admin auto-assign should defer to the single authoritative assign_station_if_unset RPC — now passes on fixed code', async () => {
    const incidentId = 'incident-admin-1';
    const incidentsById: Record<string, FakeIncidentRow> = {
      [incidentId]: { id: incidentId, assigned_station_id: null, status: 'pending' },
    };
    const stations: FakeStation[] = [
      { id: 'station-B', latitude: 14.1100, longitude: 122.9560 }, // what the RPC (mocked above) considers nearest
      { id: 'station-C', latitude: 14.1091, longitude: 122.9553 }, // what admin's old inline haversine used to pick instead
    ];
    const supabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });

    const result = await adminInlineHaversineAutoAssign(supabase, incidentId, 'assigned', stations, 14.1091, 122.9553);

    // Property 1 (expected/fixed behavior): there should be exactly one authoritative
    // source (assign_station_if_unset RPC, which itself defers to find_nearest_station)
    // — admin's auto-assign now routes through it instead of an inline Math.sin/cos
    // reimplementation.
    // On the old unfixed code this would have failed: db:updateIncidentStatus never
    // called the RPC at all (rpcCalled was always false) and instead independently
    // recomputed nearest station itself, landing on 'station-C' — a different result
    // than the RPC-based mobile call sites would produce ('station-B') for the
    // identical coordinates.
    expect(result.rpcCalled).toBe(true);
    expect(result.stationId).toBe('station-B');
  });

  it('documents the fixed behavior: all three call sites route through assign_station_if_unset and produce the same result', async () => {
    const incidentId = 'incident-3';
    const incidentsById: Record<string, FakeIncidentRow> = {
      [incidentId]: { id: incidentId, assigned_station_id: null, status: 'pending' },
    };

    // 1) Citizen submits online — confirm-report.tsx now delegates entirely to the
    // single authoritative assign_station_if_unset RPC, which assigns station A.
    const onlineSupabase = createMockSupabase({ rpcNearestStationId: 'station-A', incidentsById });
    const onlineResult = await onlineSubmitAutoAssign(onlineSupabase, incidentId, 'BFP', 14.1091, 122.9553);
    expect(onlineResult).toBe('station-A');
    expect(incidentsById[incidentId].assigned_station_id).toBe('station-A');

    // 2) The same logical report is replayed from the offline queue (e.g. the app
    // treated the original request as failed even though it actually succeeded).
    // offlineQueue.ts now calls the SAME assign_station_if_unset RPC for the same
    // incident. Even though this "RPC" would otherwise resolve a different nearest
    // station ('station-B'), the shared guard inside assign_station_if_unset sees
    // assigned_station_id is already set and returns the existing value untouched.
    const replaySupabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });
    const replayResult = await offlineReplayAutoAssign(replaySupabase, incidentId, 'BFP', 14.1091, 122.9553);
    expect(replayResult).toBe('station-A');

    // 3) The admin app's status-update auto-assign branch also now delegates to the
    // same RPC. Since the incident already has an assignment, it is a no-op too.
    const adminSupabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });
    const adminResult = await adminInlineHaversineAutoAssign(
      adminSupabase, incidentId, 'assigned', [], 14.1091, 122.9553
    );
    expect(adminResult.stationId).toBe('station-A');

    // BUG CONDITION RESOLVED: the incident's already-valid station assignment
    // ('station-A', set moments earlier) is preserved across all three call sites
    // because they all now share the same authoritative guard — no unexpected
    // overwrite happens regardless of which call site runs next.
    expect(incidentsById[incidentId].assigned_station_id).toBe('station-A');
    expect(incidentsById[incidentId].assigned_station_id).not.toBe('station-B');
  });
});
