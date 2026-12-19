import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinalReportModal } from '../../renderer/components/FinalReportModal';

const details = { narrative: 'The lead responder documented the response at the scene.', actionsTaken: 'Scene checked', outcome: 'Handover recorded', report_type: 'GENERAL', media_urls: [], timestamp: 'old-save-time' };
const draft = { revision: 5, status: 'ready_for_review', reviewed_by_user_id: 'desk-1', reviewed_at: '2026-10-24T12:00:00Z', reviewed_revision: 5, draft_details: details };
const save = vi.fn();
const promote = vi.fn();
const remove = vi.fn();
const getDraft = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  getDraft.mockResolvedValue(draft);
  save.mockResolvedValue({ draft });
  promote.mockResolvedValue({ success: true });
  Object.assign(window.api, { getFinalReportDraft: getDraft, saveFinalReportDraft: save, promoteFinalReportDraft: promote, deleteFinalReportDraft: remove });
});
afterEach(cleanup);
const open = (permissions: Record<string, boolean> = {}, incident: any = {}) => render(<MemoryRouter><FinalReportModal isOpen
  onClose={vi.fn()} incident={{ id: 'incident-1', agency_type: 'unknown', status: 'resolved', media_urls: [], ...incident }}
  existingFinalReport={null} onReportPublished={vi.fn()} {...permissions} /></MemoryRouter>);

describe('final report review and approval controls', () => {
  it('defaults to view-only and does not offer publication for an unspecified role', async () => {
    open();
    expect(await screen.findByRole('textbox', { name: /Incident narrative/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Approve and publish' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Chief for approval' })).not.toBeInTheDocument();
  });
  it('lets the Desk Officer send review to the Chief without offering approval', async () => {
    open({ canPrepareDraft: true, canSubmitForChiefReview: true });
    await waitFor(() => expect(screen.getByRole('textbox', { name: /Incident narrative/ })).toHaveValue(details.narrative));
    expect(screen.getByText('Awaiting Chief approval')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Send to Chief for approval' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: 'ready_for_review', expectedRevision: 5 })));
    expect(screen.queryByRole('button', { name: 'Approve and publish' })).not.toBeInTheDocument();
    expect(promote).not.toHaveBeenCalled();
  });
  it('requires the PNP case number and final incident types at desk review', async () => {
    getDraft.mockResolvedValue({ ...draft, draft_details: { narrative: details.narrative } });
    open({ canPrepareDraft: true, canSubmitForChiefReview: true }, { agency_type: 'pnp' });
    await screen.findByText('Awaiting Chief approval');
    const review = await screen.findByRole('button', { name: 'Send to Chief for approval' });
    fireEvent.click(review);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /Case number/ })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('textbox', { name: /Final incident types/ })).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByRole('textbox', { name: /Case number/ }), { target: { value: 'PNP-2026-123' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Final incident types/ }), { target: { value: 'Theft, Trespassing' } });
    fireEvent.click(review);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      status: 'ready_for_review',
      draftDetails: expect.objectContaining({ caseNumber: 'PNP-2026-123', incident_type: 'Theft, Trespassing' }),
    })));
  });
  it('lets the Chief approve the existing reviewed revision without saving or replacing review first', async () => {
    open({ canPrepareDraft: true, canApprovePublish: true });
    expect(await screen.findByText('Ready to approve')).toBeVisible();
    expect(screen.queryByText('Awaiting Chief approval')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and publish' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }));
    await waitFor(() => expect(promote).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5 })));
    expect(save).not.toHaveBeenCalled();
  });
  it('tells the Chief to wait for desk review when the reviewed revision is older', async () => {
    getDraft.mockResolvedValue({ ...draft, revision: 6 });
    open({ canApprovePublish: true });
    expect(await screen.findByText(/The Desk Officer needs to review this version before you can approve it\./)).toBeVisible();
    expect(screen.getByRole('textbox', { name: /Incident narrative/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Approve and publish' })).not.toBeInTheDocument();
  });
  it('lets a view-only Chief approve or return a desk-reviewed draft to the Desk Officer', async () => {
    open({ canApprovePublish: true });
    expect(await screen.findByText('Ready to approve')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /Incident narrative/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Return to Desk Officer' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft', expectedRevision: 5 })));
  });
  it('preserves responder field report media_urls alongside citizen media on save', async () => {
    getDraft.mockResolvedValue(null);
    render(<MemoryRouter><FinalReportModal isOpen onClose={vi.fn()}
      incident={{ id: 'incident-1', agency_type: 'bfp', status: 'resolved', assigned_officer_id: 'lead-1', media_urls: ['https://example.com/citizen.jpg'] }}
      existingFinalReport={null} onReportPublished={vi.fn()}
      unitReports={[{ id: 'u1', agency: 'BFP', responder_id: 'lead-1', created_at: '2026-10-24T12:00:00Z', details: { narrative: 'Fire out.', fireLocation: 'Daet', media_urls: JSON.stringify(['https://example.com/responder-scene.jpg']) } }]}
      canPrepareDraft canSubmitForChiefReview /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      draftDetails: expect.objectContaining({
        media_urls: ['https://example.com/citizen.jpg', 'https://example.com/responder-scene.jpg'],
      }),
    })));
  });
  it('requires Desk Officer review again when the Chief changes reviewed content', async () => {
    open({ canPrepareDraft: true, canApprovePublish: true });
    fireEvent.change(await screen.findByRole('textbox', { name: /Incident narrative/ }), { target: { value: 'The Chief corrected the recorded response findings.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve and publish' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Approve and publish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed since Desk Officer review');
    expect(save).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
  });
  it('keeps an unentered affected-person count unknown and retains an explicit zero', async () => {
    getDraft.mockResolvedValue(null);
    const { container } = open({ canPrepareDraft: true, canSubmitForChiefReview: true }, { agency_type: 'bfp' });
    await screen.findByRole('button', { name: 'Save draft' });
    const count = container.querySelector('input[type="number"]')!;
    expect(count).toHaveValue(null);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ draftDetails: expect.objectContaining({ victims_count: null }) })));
    cleanup();
    open({ canPrepareDraft: true, canSubmitForChiefReview: true }, { agency_type: 'bfp' });
    const explicitCount = await screen.findByRole('spinbutton', { name: 'Reported persons affected' });
    fireEvent.change(explicitCount, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ draftDetails: expect.objectContaining({ victims_count: '0' }) })));
  });
  it('saves BFP reporting details without replacing unknown counts with zero', async () => {
    getDraft.mockResolvedValue(null);
    open({ canPrepareDraft: true }, { agency_type: 'bfp' });
    fireEvent.change(await screen.findByLabelText('Operation performed'), { target: { value: 'Fire' } });
    fireEvent.change(screen.getByLabelText('Fire category'), { target: { value: 'Structural' } });
    fireEvent.change(screen.getByLabelText('Civilians injured'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Call received (Philippine time)'), { target: { value: '2026-10-24T08:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ draftDetails: expect.objectContaining({
      bfp_statistics: { operation: 'Fire', fireGroup: 'Structural', civilianInjured: 0, callReceivedAt: '2026-10-24T08:00:00+08:00' },
    }) })));
    expect(save.mock.calls[0][0].draftDetails).not.toHaveProperty('bfp_operations');
  });
  it('preserves saved after-fire data when a legacy BFP draft is edited', async () => {
    const operations = { version: 1, callerName: 'Recorded caller' };
    getDraft.mockResolvedValue({ ...draft, status: 'draft', draft_details: {
      fireLocation: 'Recorded fire location', classOfFire: 'Class A', bfp_operations: operations,
    } });
    open({ canPrepareDraft: true }, { agency_type: 'bfp' });
    expect(await screen.findByDisplayValue('Recorded fire location')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'After-fire operations record' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save.mock.calls[0]?.[0].draftDetails.bfp_operations).toEqual(operations));
  });
  it('passes the displayed draft revision when deleting it', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    open({ canPrepareDraft: true, canSubmitForChiefReview: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Draft' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('incident-1', 5));
  });

  it.each([
    { report_type: 'EMERGENCY', natureOfCall: 'Emergency', emergencyType: 'Rescue' },
    { report_type: 'DISASTER', disaster_type: 'Flood', affected_area: 'Daet' },
  ])('preserves and saves the reviewed tally category for $report_type reports', async reportDetails => {
    getDraft.mockResolvedValue({ ...draft, status: 'draft', draft_details: { ...reportDetails, tally_category: 'open_water_incident' } });
    open({ canPrepareDraft: true, canSubmitForChiefReview: true }, { agency_type: 'mdrrmo' });
    const category = await screen.findByRole('combobox', { name: 'MDRRMO tally category' });
    expect(category).toHaveValue('open_water_incident');
    expect(within(category).getAllByRole('option')).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5, draftDetails: expect.objectContaining({ tally_category: 'open_water_incident' }) })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled());
    fireEvent.change(screen.getByRole('combobox', { name: 'MDRRMO tally category' }), { target: { value: 'maritime_incident' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ draftDetails: expect.objectContaining({ tally_category: 'maritime_incident' }) })));
  });

  it('does not guess a tally category for a legacy report and disables editing without draft permission', async () => {
    getDraft.mockResolvedValue({ ...draft, draft_details: { natureOfCall: 'Emergency', emergencyType: 'Drowning', narrative: 'Rescue findings' } });
    open({}, { agency_type: 'mdrrmo', description: 'Possible drowning from AI' });
    const category = await screen.findByRole('combobox', { name: 'MDRRMO tally category' });
    expect(category).toHaveValue('');
    expect(category).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps the tally category when switching report forms and allows an explicit unrecorded value', async () => {
    getDraft.mockResolvedValue({ ...draft, status: 'draft', draft_details: { tally_category: 'special_cases', natureOfCall: 'Emergency' } });
    open({ canPrepareDraft: true }, { agency_type: 'mdrrmo' });
    const category = await screen.findByRole('combobox', { name: 'MDRRMO tally category' });
    fireEvent.click(screen.getByRole('button', { name: 'Disaster Report' }));
    expect(category).toHaveValue('special_cases');
    fireEvent.change(category, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].draftDetails).not.toHaveProperty('tally_category');
  });
});
