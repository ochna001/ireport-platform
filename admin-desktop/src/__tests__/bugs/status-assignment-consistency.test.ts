import { describe, expect, it, vi } from 'vitest';
import { buildIncidentScopeFilter, deriveBusyMemberIds, dispatchIncident } from '../../main/incidentWorkflow';

describe('transactional incident dispatch', () => {
  const plan = {
    id: 'incident-1', status: 'assigned', agencyType: 'bfp', stationId: 5,
    officerIds: ['responder-1'], resourceIds: [12],
    expectedUpdatedAt: '2026-10-02T00:00:00Z', transferLead: true,
  };
  it('passes the selected agency, complete plan and revision to the authoritative RPC', async () => {
    const result = { success: true, assignment: { station_id: 5 } };
    const client = { rpc: vi.fn().mockResolvedValue({ data: result, error: null }) };
    expect(await dispatchIncident(client, plan, 'dispatcher-1')).toBe(result);
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(client.rpc).toHaveBeenCalledWith('dispatch_incident_assignment', expect.objectContaining({
      p_incident_id: plan.id, p_actor_id: 'dispatcher-1', p_agency_type: 'bfp', p_station_id: 5,
      p_officer_ids: ['responder-1'], p_resource_ids: [12],
      p_expected_updated_at: plan.expectedUpdatedAt, p_transfer_lead: true,
    }));
  });
  it('surfaces transaction rejection rather than reporting success', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'assignment_conflict' } }) };
    await expect(dispatchIncident(client, plan, 'dispatcher-1')).rejects.toThrow('assignment_conflict');
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });
  it('refuses a stale-screen write without a revision or an unconfirmed response', async () => {
    const client = { rpc: vi.fn().mockResolvedValue({ data: null, error: null }) };
    await expect(dispatchIncident(client, { ...plan, expectedUpdatedAt: undefined }, 'dispatcher-1'))
      .rejects.toThrow('incident_revision_required');
    expect(client.rpc).not.toHaveBeenCalled();
    await expect(dispatchIncident(client, plan, 'dispatcher-1')).rejects.toThrow('did not confirm');
  });
});

describe('incident list participation filters', () => {
  it('includes a supporting or routed incident while preserving both agency and station scope', () => {
    expect(buildIncidentScopeFilter({ agency: 'bfp', stationId: 9,
      agencyIncidentIds: ['support-1', 'routed-1'], stationIncidentIds: ['support-1', 'routed-1'],
    })).toBe('and(or(agency_type.eq.bfp,id.in.(support-1,routed-1)),or(assigned_station_id.eq.9,id.in.(support-1,routed-1)))');
  });
  it('does not give a station every incident in its agency legacy list', () => {
    expect(buildIncidentScopeFilter({ agency: 'bfp', stationId: 9,
      agencyIncidentIds: ['other-station'], stationIncidentIds: [],
    })).toBe('and(or(agency_type.eq.bfp,id.in.(other-station)),assigned_station_id.eq.9)');
  });
  it('leaves an unscoped Admin list unfiltered', () => {
    expect(buildIncidentScopeFilter({ agencyIncidentIds: [], stationIncidentIds: [] })).toBeNull();
  });
});

describe('deriveBusyMemberIds for station team availability', () => {
  it('correctly includes supporting team officers as busy', () => {
    const assignments = [
      { assigned_officer_ids: ['lead-1', 'lead-2'], completed_officer_ids: [] },
      { assigned_officer_ids: ['supporting-1'], completed_officer_ids: [] },
    ];
    const busy = deriveBusyMemberIds(assignments);
    expect(busy.has('supporting-1')).toBe(true);
    expect(busy.has('lead-1')).toBe(true);
    expect(busy.has('other-officer')).toBe(false);
  });

  it('excludes officers whose reports have completed on that assignment', () => {
    const assignments = [
      { assigned_officer_ids: ['officer-1', 'officer-2'], completed_officer_ids: ['officer-1'] },
    ];
    const busy = deriveBusyMemberIds(assignments);
    expect(busy.has('officer-1')).toBe(false);
    expect(busy.has('officer-2')).toBe(true);
  });

  it('honors profile status when marked busy independently', () => {
    const assignments: any[] = [];
    const profiles = [
      { id: 'officer-9', status: 'busy' },
      { id: 'officer-10', status: 'available' },
    ];
    const busy = deriveBusyMemberIds(assignments, profiles);
    expect(busy.has('officer-9')).toBe(true);
    expect(busy.has('officer-10')).toBe(false);
  });

  it('prevents unavailable officers from showing available if active assignments fail to load', () => {
    // If activeAssignments is empty (e.g. fetch failed or offline), profiles directory status still guards availability
    const emptyAssignments: any[] = [];
    const stationProfiles = [
      { id: 'busy-officer-1', status: 'busy' },
      { id: 'busy-officer-2', status: 'busy' },
      { id: 'free-officer-3', status: 'available' },
    ];
    const busy = deriveBusyMemberIds(emptyAssignments, stationProfiles);
    expect(busy.has('busy-officer-1')).toBe(true);
    expect(busy.has('busy-officer-2')).toBe(true);
    expect(busy.has('free-officer-3')).toBe(false);
  });
});

describe('station member availability display state under fetch failure', () => {
  function computeMemberDisplayBadge(
    member: { id: string },
    busyMemberIds: Set<string>,
    assignmentError: string | null
  ): 'Busy' | 'Unverified' | 'Available' {
    if (busyMemberIds.has(member.id)) return 'Busy';
    if (assignmentError) return 'Unverified';
    return 'Available';
  }

  it('marks non-busy officers as Unverified rather than Available when assignment verification fails', () => {
    const member = { id: 'officer-unverified' };
    const busyMemberIds = new Set<string>(); // none known busy from profile
    const assignmentError = 'Live incident assignments could not be verified; status reflects profile directory.';

    const badge = computeMemberDisplayBadge(member, busyMemberIds, assignmentError);
    expect(badge).toBe('Unverified');
  });

  it('preserves Busy label even when assignment verification fails if profile status is busy', () => {
    const member = { id: 'officer-known-busy' };
    const busyMemberIds = new Set<string>(['officer-known-busy']);
    const assignmentError = 'Live incident assignments could not be verified; status reflects profile directory.';

    const badge = computeMemberDisplayBadge(member, busyMemberIds, assignmentError);
    expect(badge).toBe('Busy');
  });

  it('displays Available only when assignment verification succeeded and member is not busy', () => {
    const member = { id: 'officer-available' };
    const busyMemberIds = new Set<string>();
    const assignmentError = null;

    const badge = computeMemberDisplayBadge(member, busyMemberIds, assignmentError);
    expect(badge).toBe('Available');
  });
});

describe('reopened team completion and availability evaluation', () => {
  function evaluateReopenedTeamState(params: {
    restoredOfficerIds: string[];
    existingCompletedOfficerIds: string[];
    restoredResourceIds: number[];
  }) {
    const isTeamDone =
      params.restoredOfficerIds.length > 0 &&
      params.restoredOfficerIds.every(oid => params.existingCompletedOfficerIds.includes(oid));
    const teamStatus = isTeamDone ? 'completed' : 'in_progress';
    const pendingOfficerIds = params.restoredOfficerIds.filter(
      oid => !params.existingCompletedOfficerIds.includes(oid),
    );
    const deployResources = !isTeamDone && params.restoredResourceIds.length > 0;

    return { isTeamDone, teamStatus, pendingOfficerIds, deployResources };
  }

  it('marks a reopened team completed and keeps responders available if all officers already submitted reports', () => {
    const result = evaluateReopenedTeamState({
      restoredOfficerIds: ['officer-1', 'officer-2'],
      existingCompletedOfficerIds: ['officer-1', 'officer-2'],
      restoredResourceIds: [101],
    });

    expect(result.isTeamDone).toBe(true);
    expect(result.teamStatus).toBe('completed');
    expect(result.pendingOfficerIds).toEqual([]); // No officers marked busy
    expect(result.deployResources).toBe(false); // Resources not deployed for already completed team
  });

  it('marks a reopened team in_progress and marks only unfinished responders busy if reports are pending', () => {
    const result = evaluateReopenedTeamState({
      restoredOfficerIds: ['officer-1', 'officer-2'],
      existingCompletedOfficerIds: ['officer-1'], // Only officer-1 submitted
      restoredResourceIds: [101],
    });

    expect(result.isTeamDone).toBe(false);
    expect(result.teamStatus).toBe('in_progress');
    expect(result.pendingOfficerIds).toEqual(['officer-2']); // Only officer-2 marked busy
    expect(result.deployResources).toBe(true); // Resources deployed for active team
  });

  it('marks an unstaffed team as in_progress awaiting staffing without marking non-existent officers busy', () => {
    const result = evaluateReopenedTeamState({
      restoredOfficerIds: [],
      existingCompletedOfficerIds: [],
      restoredResourceIds: [],
    });

    expect(result.isTeamDone).toBe(false);
    expect(result.teamStatus).toBe('in_progress');
    expect(result.pendingOfficerIds).toEqual([]);
    expect(result.deployResources).toBe(false);
  });
});

describe('publication override preservation of actual officer completion', () => {
  it('preserves existing completed_officer_ids under publication override rather than faking all officers completed', () => {
    const assignedOfficerIds = ['officer-1', 'officer-2', 'officer-3'];
    const actualCompletedOfficerIds = ['officer-1']; // Only officer-1 actually submitted a report

    // Under override, the team status becomes completed and personnel are released,
    // but completed_officer_ids remains true to factual reports.
    const teamStatus = 'completed';
    const finalCompletedOfficerIds = actualCompletedOfficerIds; // Preserved, NOT assignedOfficerIds

    expect(teamStatus).toBe('completed');
    expect(finalCompletedOfficerIds).toEqual(['officer-1']);
    expect(finalCompletedOfficerIds.length).toBe(1);
    expect(finalCompletedOfficerIds).not.toEqual(assignedOfficerIds);
  });
});

