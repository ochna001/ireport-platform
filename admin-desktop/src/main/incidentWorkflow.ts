import type { BfpEngineSelection } from '../shared/bfpEngines';
import type { PnpPatrolTeamSelection } from '../shared/pnpPatrolTeams';

export interface DispatchIncidentInput {
  id: string; status: string; expectedUpdatedAt?: string; agencyType?: string;
  stationId?: number | null; officerIds?: string[]; primaryOfficerId?: string | null;
  resourceIds?: number[]; notes?: string; casualtiesCategory?: string;
  casualtiesCount?: number; releaseAssignments?: boolean; transferLead?: boolean;
  acceptIntakeRevision?: number;
  intakeOverrideReason?: string;
  bfpEngine?: BfpEngineSelection;
  pnpPatrolTeam?: PnpPatrolTeamSelection;
}

export async function dispatchIncident(
  client: { rpc(name: string, params: Record<string, unknown>): PromiseLike<{ data: any; error: any }> },
  params: DispatchIncidentInput,
  actorId: string,
) {
  if (!params.expectedUpdatedAt) {
    throw new Error('incident_revision_required: Refresh this incident before saving dispatch changes.');
  }
  const common = {
    p_incident_id: params.id, p_status: params.status,
    p_expected_updated_at: params.expectedUpdatedAt, p_actor_id: actorId,
    p_station_id: params.stationId ?? null, p_notes: params.notes ?? null,
  };
  const engine = params.bfpEngine;
  const patrol = params.pnpPatrolTeam;
  const { data, error } = engine
    ? await client.rpc('dispatch_bfp_engine', {
        ...common, p_engine_number: engine.number, p_engine_revision: engine.revision,
      })
    : patrol
    ? await client.rpc('dispatch_pnp_patrol_team', {
        ...common, p_team_number: patrol.number, p_team_revision: patrol.revision,
      })
    : await client.rpc('dispatch_incident_assignment', {
        ...common, p_agency_type: params.agencyType ?? null,
        p_officer_ids: params.officerIds ?? null, p_primary_officer_id: params.primaryOfficerId ?? null,
        p_resource_ids: params.resourceIds ?? null,
        p_casualties_category: params.casualtiesCategory ?? null,
        p_casualties_count: params.casualtiesCount ?? null,
        p_release_assignments: params.releaseAssignments ?? false,
        p_transfer_lead: params.transferLead ?? false,
      });
  if (error) throw new Error(error.message || 'Dispatch update failed');
  if (!data?.success) throw new Error('Dispatch did not confirm a successful transaction');
  return data;
}

// Compose one PostgREST OR parameter so a station filter cannot replace the
// agency filter. Routed requests make incidents discoverable before dispatch.
export function buildIncidentScopeFilter(input: {
  agency?: string; stationId?: number; agencyIncidentIds: string[]; stationIncidentIds: string[];
}): string | null {
  const conditions: string[] = [];
  if (input.agency) {
    const parts = [`agency_type.eq.${input.agency}`];
    if (input.agencyIncidentIds.length) parts.push(`id.in.(${[...new Set(input.agencyIncidentIds)].join(',')})`);
    conditions.push(parts.length > 1 ? `or(${parts.join(',')})` : parts[0]);
  }
  if (input.stationId) {
    const parts = [`assigned_station_id.eq.${input.stationId}`];
    if (input.stationIncidentIds.length) parts.push(`id.in.(${[...new Set(input.stationIncidentIds)].join(',')})`);
    conditions.push(parts.length > 1 ? `or(${parts.join(',')})` : parts[0]);
  }
  return conditions.length > 1 ? `and(${conditions.join(',')})` : conditions[0] ?? null;
}

export function deriveBusyMemberIds(
  assignments: Array<{ assigned_officer_ids?: string[] | null; completed_officer_ids?: string[] | null }>,
  profiles?: Array<{ id: string; status?: string | null }>,
): Set<string> {
  const busy = new Set<string>();
  (assignments || []).forEach(assignment => {
    const assigned = assignment.assigned_officer_ids || [];
    const completed = new Set(assignment.completed_officer_ids || []);
    assigned.forEach(id => {
      if (!completed.has(id)) {
        busy.add(id);
      }
    });
  });
  (profiles || []).forEach(p => {
    if (p.status === 'busy') {
      busy.add(p.id);
    }
  });
  return busy;
}
