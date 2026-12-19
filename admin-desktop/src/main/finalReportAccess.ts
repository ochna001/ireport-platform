import type { SupabaseClient } from '@supabase/supabase-js';
import { getFinalReportPermissions } from '../shared/finalReportPermissions';

type ReportClient = Pick<SupabaseClient, 'auth' | 'from'>;

/** Caller-supplied profile IDs and renderer role selections are not authority. */
export async function requireFinalReportActor(client: ReportClient, incidentId: string,
  operation: 'prepare' | 'review' | 'publish') {
  const { data: identity, error: authError } = await client.auth.getUser();
  if (authError || !identity.user?.id) throw new Error('Sign in with your station account to manage the final report.');
  const actorId = identity.user.id;
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('id,role,station_id').eq('id', actorId).single();
  if (profileError || !profile || profile.id !== actorId) throw new Error('Your station account could not be verified.');
  const { data: incident, error: incidentError } = await client.from('incidents')
    .select('assigned_station_id').eq('id', incidentId).single();
  if (incidentError || !incident) throw new Error('The responsible station could not be verified.');
  const permissions = getFinalReportPermissions({ role: profile.role, stationId: profile.station_id }, incident.assigned_station_id);
  const allowed = operation === 'publish' ? permissions.canApprovePublish
    : operation === 'review' ? permissions.canSubmitForChiefReview
    : (permissions.canPrepareDraft || permissions.canReturnToDesk);
  if (!allowed) throw new Error(operation === 'publish'
    ? 'Only the responsible station’s Chief can approve and publish the final report.'
    : operation === 'review' ? 'Only the responsible station’s Desk Officer can send the reviewed draft to the Chief.'
    : 'Only the responsible station’s Desk Officer or Chief can edit the final report draft.');
  return actorId;
}

/** Published names come from the immutable publication snapshot, not current roles. */
export function withFinalReportAttribution<T extends Record<string, any>>(report: T): T {
  const snapshot = report.publication_attribution;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return report;
  return { ...report,
    prepared_by_name: typeof snapshot.prepared_by_name === 'string' ? snapshot.prepared_by_name : null,
    reviewed_by_name: typeof snapshot.reviewed_by_name === 'string' ? snapshot.reviewed_by_name : null,
    approved_by_name: typeof snapshot.approved_by_name === 'string' ? snapshot.approved_by_name : null,
  };
}
