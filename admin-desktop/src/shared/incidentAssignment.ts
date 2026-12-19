export interface IncidentAssignment {
  status?: string | null;
  assigned_station_id?: number | null;
  assigned_officer_id?: string | null;
  assigned_officer_ids?: string[] | null;
  assigned_resource_ids?: number[] | null;
}

export type IncidentWorkQueue = 'pending' | 'assigned' | 'awaiting_team';

export function hasNamedResponders(incident: IncidentAssignment): boolean {
  return Boolean(incident.assigned_officer_id || incident.assigned_officer_ids?.length);
}

export function isAwaitingTeam(incident: IncidentAssignment): boolean {
  return incident.status === 'assigned' && !hasNamedResponders(incident);
}

export function isInIncidentWorkQueue(incident: IncidentAssignment, queue: IncidentWorkQueue): boolean {
  if (queue === 'awaiting_team') return isAwaitingTeam(incident);
  if (queue === 'pending') return ['pending', 'received', 'ai_routing'].includes(incident.status || '') || isAwaitingTeam(incident);
  return ['in_progress', 'responding'].includes(incident.status || '') || (incident.status === 'assigned' && hasNamedResponders(incident));
}

// Apply before pagination/counting. Intake ownership alone is not a field team.
export function incidentWorkQueueFilter(queue: IncidentWorkQueue): string {
  const noResponders = 'and(assigned_officer_id.is.null,or(assigned_officer_ids.is.null,assigned_officer_ids.eq.{}))';
  const hasResponders = 'or(assigned_officer_id.not.is.null,and(assigned_officer_ids.not.is.null,assigned_officer_ids.neq.{}))';
  const awaiting = `and(status.eq.assigned,${noResponders})`;
  if (queue === 'awaiting_team') return awaiting;
  if (queue === 'pending') return `or(status.in.(pending,received,ai_routing),${awaiting})`;
  return `or(status.in.(in_progress,responding),and(status.eq.assigned,${hasResponders}))`;
}
