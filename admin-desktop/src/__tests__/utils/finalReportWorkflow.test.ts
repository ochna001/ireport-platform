import { describe, expect, it, vi } from 'vitest';
import { publishReviewedFinalReport } from '../../main/finalReportWorkflow';

const details = { summary: 'Reviewed official account', actionsTaken: 'Response recorded' };
const input = { incidentId: 'incident-1', publisherId: 'chief-1', reportDetails: details };
const operationId = () => 'operation-for-revision-3';

function clientFor(status = 'resolved', overrides = {}) {
  const oldReport = { id: 1, completed_by_user_id: 'chief-1', report_details: details };
  const rpc = vi.fn().mockResolvedValue({ data: oldReport, error: null });
  const client = { rpc, from: vi.fn((table: string) => {
    const data = table === 'incidents' ? { status, agency_type: 'bfp' }
      : table === 'final_report_drafts' ? { status: status === 'closed' ? 'published' : 'ready_for_review',
        revision: 3, reviewed_revision: 3, reviewed_by_user_id: 'desk-1', draft_details: details, ...overrides } : oldReport;
    const chain: any = { select: () => chain, eq: () => chain,
      single: async () => ({ data, error: null }), maybeSingle: async () => ({ data, error: null }) };
    return chain;
  }) };
  return { client: client as any, rpc, oldReport };
}

describe('publication of the exact desk-reviewed revision', () => {
  it('publishes without silently saving or self-reviewing changed content', async () => {
    const { client, rpc, oldReport } = clientFor();
    expect(await publishReviewedFinalReport(client, input, operationId)).toBe(oldReport);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('publish_final_report', expect.objectContaining({
      p_expected_revision: 3, p_operation_id: 'operation-for-revision-3', p_publisher_id: 'chief-1', p_override_reason: null,
    }));
  });
  it.each([
    { status: 'draft' }, { reviewed_by_user_id: null }, { reviewed_revision: 2 },
  ])('requires current recorded desk review: %j', async draft => {
    const { client, rpc } = clientFor('resolved', draft);
    await expect(publishReviewedFinalReport(client, input, operationId)).rejects.toThrow('Desk review is required');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects content changed after review instead of auto-promoting it', async () => {
    const { client, rpc } = clientFor();
    await expect(publishReviewedFinalReport(client, { ...input, reportDetails: { summary: 'Unreviewed change' } }, operationId))
      .rejects.toThrow('changed after desk review');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('allows receipt retries for the same closed publication without a new write', async () => {
    const { client, rpc, oldReport } = clientFor('closed');
    expect(await publishReviewedFinalReport(client, input, operationId)).toBe(oldReport);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('surfaces database publication guards', async () => {
    const { client, rpc } = clientFor();
    rpc.mockResolvedValueOnce({ data: null, error: new Error('lead_report_required') });
    await expect(publishReviewedFinalReport(client, input, operationId)).rejects.toThrow('lead_report_required');
  });
  it('does not treat an empty receipt as a successful publication', async () => {
    const { client, rpc } = clientFor();
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(publishReviewedFinalReport(client, input, operationId)).rejects.toThrow('Publication was not confirmed');
  });
});
