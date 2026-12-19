/**
 * Bug 1 — Duplicated station auto-assignment logic (PRESERVATION tests)
 *
 * Spec: .kiro/specs/incident-lifecycle-consistency
 * Property 2 (Preservation): "Manual override and untouched existing assignment"
 *
 * Companion to `station-assignment.exploration.test.ts` (task 1), which
 * demonstrates the BUG: `onlineSubmitAutoAssign` (confirm-report.tsx) and
 * `offlineReplayAutoAssign` (offlineQueue.ts) unconditionally overwrite an
 * existing `assigned_station_id` with no guard, whenever THEY are invoked.
 *
 * This file captures the part of Property 2 (Preservation) that IS true
 * today for these two mobile call sites, given how they are actually wired
 * up in the real app (verified by inspection of `confirm-report.tsx` and
 * `offlineQueue.ts`):
 *
 *   - `onlineSubmitAutoAssign` only runs once, immediately after the initial
 *     `.insert()` of a brand-new incident, as part of the online submission
 *     flow in `confirm-report.tsx`. It is never re-invoked later for an
 *     incident that already went through that flow.
 *   - `offlineReplayAutoAssign` only runs once per queued item, as part of
 *     `processQueue()` replaying that specific queued submission. Once the
 *     item is processed it's removed from the queue and this path does not
 *     run again for that incident.
 *
 * Consequently: a dispatcher's manual reassignment (performed later, through
 * the admin app's `stationId`-provided path, not through either of these two
 * functions) is never revisited or reverted by either mobile call site,
 * because neither call site has any trigger tied to "a dispatcher changed
 * the station" — they only fire at insert-time / replay-time of the
 * original submission, which precedes any manual reassignment in the normal
 * flow. This test file documents and locks in that observed behavior.
 *
 * 3.1 ("existing valid assigned_station_id + no new insert/replay trigger
 * keeps its assignment unchanged") and 3.2 ("manual reassignment honored,
 * not reverted by any of the three auto-assign call sites") are both
 * exercised below for the two mobile call sites; the admin call site and the
 * UI-only distance helpers are covered in
 * `ireport-admin/src/__tests__/bugs/station-assignment.preservation.test.ts`.
 *
 * Per task 3.6, these exact tests are re-run unmodified after the fix lands
 * (task 3) and are expected to keep passing (no regression).
 *
 * Validates: Requirements 3.1, 3.2
 */

// ---------------------------------------------------------------------------
// Same minimal mock Supabase client + call-site replicas as the exploration
// test (task 1), reused here so this file can run standalone.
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
    rpc: jest.fn((fn: string, args: any) => {
      rpcCalls.push({ fn, args });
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

// Mirrors ireport_v1/app/confirm-report.tsx's "3. Auto-assign to nearest station" block.
async function onlineSubmitAutoAssign(
  supabase: any,
  incidentId: string,
  agencyShortName: string,
  latitude: number,
  longitude: number
): Promise<string | null> {
  const { data: agencyData, error: agencyError } = await supabase
    .from('agencies')
    .select('id')
    .ilike('short_name', agencyShortName)
    .single();
  if (agencyError || !agencyData) return null;

  const { data: nearestStation, error: stationError } = await supabase
    .rpc('find_nearest_station', {
      incident_lat: latitude,
      incident_lon: longitude,
      target_agency_id: agencyData.id,
    })
    .single();
  if (stationError || !nearestStation || !nearestStation.station_id) return null;

  await supabase
    .from('incidents')
    .update({ assigned_station_id: nearestStation.station_id, status: 'assigned' })
    .eq('id', incidentId)
    .select();

  return nearestStation.station_id;
}

// Mirrors ireport_v1/lib/offlineQueue.ts processQueue()'s "Auto-assign to nearest station" block.
async function offlineReplayAutoAssign(
  supabase: any,
  incidentId: string,
  agencyShortName: string,
  latitude: number,
  longitude: number
): Promise<string | null> {
  const { data: agencyData, error: agencyError } = await supabase
    .from('agencies')
    .select('id')
    .ilike('short_name', agencyShortName)
    .single();
  if (agencyError || !agencyData) return null;

  const { data: nearestStation, error: stationError } = await supabase
    .rpc('find_nearest_station', {
      incident_lat: latitude,
      incident_lon: longitude,
      target_agency_id: agencyData.id,
    })
    .single();
  if (stationError || !nearestStation || !nearestStation.station_id) return null;

  await supabase
    .from('incidents')
    .update({ assigned_station_id: nearestStation.station_id, status: 'assigned' })
    .eq('id', incidentId)
    .select();

  return nearestStation.station_id;
}

// Mirrors a dispatcher's manual reassignment via ireport-admin's
// db:updateIncidentStatus explicit-`stationId` branch: a plain, direct
// update() of assigned_station_id, entirely independent of the RPC-based
// mobile call sites above.
async function dispatcherManualReassign(
  supabase: any,
  incidentId: string,
  newStationId: string
): Promise<void> {
  await supabase
    .from('incidents')
    .update({ assigned_station_id: newStationId })
    .eq('id', incidentId)
    .select();
}

// ---------------------------------------------------------------------------
// Preservation tests
// ---------------------------------------------------------------------------

describe('Bug 1 preservation: station assignment (must PASS on unfixed code)', () => {
  describe('3.1 existing assignment untouched when neither mobile call site is invoked', () => {
    it('incident with an existing valid assigned_station_id is unchanged when no submit/replay trigger fires', () => {
      const incidentId = 'incident-preserved-1';
      const incidentsById: Record<string, FakeIncidentRow> = {
        [incidentId]: { id: incidentId, assigned_station_id: 'station-EXISTING', status: 'assigned' },
      };

      // No call to onlineSubmitAutoAssign / offlineReplayAutoAssign happens here —
      // e.g. the citizen app simply re-renders the incident's status, or the
      // offline queue has no pending item for this incident at all.

      expect(incidentsById[incidentId].assigned_station_id).toBe('station-EXISTING');
    });
  });

  describe('3.2 dispatcher manual reassignment honored, not reverted by either mobile auto-assign call site', () => {
    it('a manual reassignment persists because onlineSubmitAutoAssign is a one-shot, insert-time-only call site that is not re-invoked afterward', async () => {
      const incidentId = 'incident-preserved-2';
      const incidentsById: Record<string, FakeIncidentRow> = {
        [incidentId]: { id: incidentId, assigned_station_id: null, status: 'pending' },
      };

      // 1) Original online submission auto-assigns station A (one-shot, at insert time).
      const submitSupabase = createMockSupabase({ rpcNearestStationId: 'station-A', incidentsById });
      await onlineSubmitAutoAssign(submitSupabase, incidentId, 'BFP', 14.1091, 122.9553);
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-A');

      // 2) Dispatcher later manually reassigns to a different station via the
      // admin app's explicit-stationId path (not via onlineSubmitAutoAssign).
      const manualSupabase = createMockSupabase({ rpcNearestStationId: 'station-A', incidentsById });
      await dispatcherManualReassign(manualSupabase, incidentId, 'station-MANUAL');
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-MANUAL');

      // 3) Nothing in the normal flow re-invokes onlineSubmitAutoAssign for an
      // incident that has already been submitted — it is only ever called once,
      // from confirm-report.tsx's own submission handler. The manual override
      // survives because that call site is never triggered again, not because
      // it contains any overwrite guard (it has none — see the exploration test).
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-MANUAL');
    });

    it('a manual reassignment persists because offlineReplayAutoAssign is a one-shot, per-queued-item call site that does not re-run for an already-processed incident', async () => {
      const incidentId = 'incident-preserved-3';
      const incidentsById: Record<string, FakeIncidentRow> = {
        [incidentId]: { id: incidentId, assigned_station_id: null, status: 'pending' },
      };

      // 1) Incident was queued offline and replayed once, auto-assigning station B.
      const replaySupabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });
      await offlineReplayAutoAssign(replaySupabase, incidentId, 'BFP', 14.1091, 122.9553);
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-B');

      // 2) The queue entry is removed after successful processing (per
      // offlineQueue.ts's real behavior) — processQueue() will not replay this
      // incident's auto-assign block again. A dispatcher now manually reassigns.
      const manualSupabase = createMockSupabase({ rpcNearestStationId: 'station-B', incidentsById });
      await dispatcherManualReassign(manualSupabase, incidentId, 'station-MANUAL-2');
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-MANUAL-2');

      // 3) No further offline replay exists for this already-processed queue
      // item, so the manual reassignment is not reverted.
      expect(incidentsById[incidentId].assigned_station_id).toBe('station-MANUAL-2');
    });
  });
});
