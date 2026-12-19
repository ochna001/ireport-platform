import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FinalReportModal } from '../../renderer/components/FinalReportModal';
import { mockApi } from '../setup';

const original = { id: 1, publish_operation_id: 'original-op', completed_at: '2026-10-17T12:00:00Z', report_details: { summary: 'Original official summary' } };
const current = { id: 1, publish_operation_id: 'revised-op', completed_at: '2026-10-18T12:00:00Z', report_details: { summary: 'Revised official summary' } };
const history = [
  { publication_version: 2, published_at: current.completed_at, report: current },
  { publication_version: 1, published_at: original.completed_at, report: original },
];
const saveDraft = vi.fn();
beforeEach(() => {
  mockApi.getFinalReportDraft.mockResolvedValue(null);
  saveDraft.mockClear();
  Object.assign(window.api, { saveFinalReportDraft: saveDraft });
});
function openReport(report: any) {
  render(<MemoryRouter><FinalReportModal isOpen onClose={vi.fn()} incident={{ id: 'incident-1', agency_type: 'bfp', status: 'closed' }}
    existingFinalReport={report} onReportPublished={vi.fn()} readOnly /></MemoryRouter>);
}
describe('published report versions', () => {
  it('keeps earlier official contents accessible without editing the current report', async () => {
    openReport({ ...current, publication_versions: history });
    fireEvent.click(await screen.findByRole('tab', { name: /Published/ }));
    expect(await screen.findByText('Revised official summary')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Published version'), { target: { value: '1' } });
    expect(screen.getByText('Original official summary')).toBeVisible();
    expect(screen.queryByText('Revised official summary')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Published version'), { target: { value: '2' } });
    expect(screen.getByText('Revised official summary')).toBeVisible();
    expect(saveDraft).not.toHaveBeenCalled();
  });
  it('keeps the current official report visible when historical versions cannot load', async () => {
    openReport({ ...current, publication_history_available: false });
    fireEvent.click(await screen.findByRole('tab', { name: /Published/ }));
    expect(await screen.findByText('Revised official summary')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Previous report versions could not load');
  });
});
