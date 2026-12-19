import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DispatchReviewQueue from '../../renderer/components/DispatchReviewQueue';
import DispatchReviewSettings from '../../renderer/components/DispatchReviewSettings';
import { dispatchIncident } from '../../main/incidentWorkflow';

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(window.api, {
    getDispatchReviewSettings: vi.fn().mockResolvedValue({ general_station_id: null, acknowledgment_minutes: 5 }),
    saveDispatchReviewSettings: vi.fn().mockImplementation(async value => value),
    getDispatchReviewQueue: vi.fn().mockResolvedValue({ total: 2, overdue: 1, items: [{ id: 'report-1', reference: 'INC-2026-00210', desk: 'BFP Daet', overdue: true }] }),
  });
});
describe('dispatch review', () => {
  it('links overdue reports directly to their dispatch workspace', async () => {
    render(<MemoryRouter><DispatchReviewQueue actorId="dispatcher-1" /></MemoryRouter>);
    fireEvent.click(await screen.findByText(/2 reports awaiting acknowledgment/));
    expect(screen.getByRole('link', { name: /INC-2026-00210/ })).toHaveAttribute('href', '/incidents/report-1?tab=management');
    expect(screen.getByText(/1 overdue — follow-up required/)).toBeInTheDocument();
  });
  it('shows a queue refresh failure rather than implying no reports are waiting', async () => {
    vi.mocked(window.api.getDispatchReviewQueue).mockRejectedValue(new Error('offline'));
    render(<MemoryRouter><DispatchReviewQueue actorId="dispatcher-1" /></MemoryRouter>);
    expect(await screen.findByRole('status')).toHaveTextContent('Review queue could not refresh');
  });
  it('saves the general review desk and deadline together', async () => {
    render(<DispatchReviewSettings actorId="dispatcher-1" stations={[{ id: 12, name: 'General review desk' }]} />);
    fireEvent.change(await screen.findByLabelText('General review desk'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Acknowledgment deadline (minutes)'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save review settings' }));
    await waitFor(() => expect(window.api.saveDispatchReviewSettings).toHaveBeenCalledWith({ actorId: 'dispatcher-1', general_station_id: 12, acknowledgment_minutes: 3 }));
    expect(await screen.findByRole('status')).toHaveTextContent('Review settings saved');
  });
  it('sends acknowledgment and assignment through one atomic RPC with the review revision', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { success: true }, error: null });
    await dispatchIncident({ rpc }, { id: 'report-1', status: 'assigned', expectedUpdatedAt: '2026-10-18T00:00:00Z', stationId: 12, officerIds: ['responder-1'], acceptIntakeRevision: 4 }, 'dispatcher-1');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('review_and_dispatch_incident', expect.objectContaining({ p_intake_revision: 4, p_station_id: 12, p_officer_ids: ['responder-1'] }));
  });
  it('uses the explicit override RPC and carries its reason with a combined assignment', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { success: true }, error: null });
    await dispatchIncident({ rpc }, { id: 'report-1', status: 'assigned', expectedUpdatedAt: '2026-10-18T00:00:00Z', stationId: 12, officerIds: ['responder-1'], acceptIntakeRevision: 4, intakeOverrideReason: 'Radio confirmation.' }, 'dispatcher-1');
    expect(rpc).toHaveBeenCalledWith('override_review_and_dispatch_incident', expect.objectContaining({ p_intake_revision: 4, p_override_reason: 'Radio confirmation.' }));
  });
});
