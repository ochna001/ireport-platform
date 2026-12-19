import type { SupabaseClient } from '@supabase/supabase-js';

function sameReportDetails(left: unknown, right: unknown): boolean {
  const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

/** Legacy callers may publish only the exact draft already reviewed by the desk. */
export async function publishReviewedFinalReport(
  client: Pick<SupabaseClient, 'from' | 'rpc'>,
  input: { incidentId: string; reportDetails: any; publisherId: string },
  operationId: (incidentId: string, revision: number, publisherId: string) => string,
) {
  const { incidentId, reportDetails, publisherId } = input;
  const { data: incident, error: incidentError } = await client.from('incidents')
    .select('agency_type,status').eq('id', incidentId).single();
  if (incidentError) throw incidentError;
  if (!incident) throw new Error('Incident not found');
  const { data: draft, error: readError } = await client.from('final_report_drafts')
    .select('id,status,revision,draft_details,reviewed_by_user_id,reviewed_revision').eq('incident_id', incidentId).maybeSingle();
  if (readError) throw readError;

  if (incident.status === 'closed') {
    if (draft?.status === 'published') {
      const { data: report, error } = await client.from('final_reports').select('*')
        .eq('incident_id', incidentId).maybeSingle();
      if (error) throw error;
      if (report?.completed_by_user_id === publisherId) return report;
    }
    throw new Error('incident_is_locked: This incident already has a published report.');
  }

  const revision = Number(draft?.revision);
  if (!draft || draft.status !== 'ready_for_review' || !draft.reviewed_by_user_id
      || Number(draft.reviewed_revision) !== revision || !Number.isInteger(revision) || revision < 1) {
    throw new Error('Desk review is required. Open the working report and send it to the Chief after review.');
  }
  if (!sameReportDetails(reportDetails, draft.draft_details)) {
    throw new Error('The report changed after desk review. Save the changes for a new Desk Officer review before Chief approval.');
  }
  const { data: report, error: publishError } = await client.rpc('publish_final_report', {
    p_incident_id: incidentId, p_expected_revision: revision,
    p_operation_id: operationId(incidentId, revision, publisherId),
    p_publisher_id: publisherId, p_override_reason: null,
  });
  if (publishError) throw publishError;
  if (!report?.id) throw new Error('Publication was not confirmed. Your working draft is saved.');
  return report;
}
