import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Reports from '../../renderer/pages/Reports';
import { mockApi } from '../setup';

vi.mock('../../renderer/utils/sessionScope', () => ({
  getSessionScope: () => ({ role: 'Admin' }),
  isStationScoped: () => false,
}));

describe('Reports analytics workspace', () => {
  beforeEach(() => {
    mockApi.getAgencies.mockResolvedValue([{ id: 1, short_name: 'PNP' }, { id: 2, short_name: 'BFP' }]);
    mockApi.getStats.mockResolvedValue({
      total: 5,
      pending: 2,
      responding: 1,
      resolved: 2,
      active: 3,
      unassigned: 1,
      overdue: 1,
      awaitingDispatchDecision: 1,
      byAgency: [
        { agency_type: 'pnp', count: 3 },
        { agency_type: 'bfp', count: 2 },
      ],
      byStatus: [
        { status: 'pending', count: 2 },
        { status: 'assigned', count: 1 },
        { status: 'resolved', count: 2 },
      ],
      dailyTrend: [{ date: '2026-07-24', count: 5 }],
      trendGranularity: 'day',
      avgResponseTime: 14,
      responseSampleSize: 3,
      avgResolutionTime: 60,
      resolutionSampleSize: 2,
      mostActiveArea: null,
      recentActivity: [],
    });
  });

  it('shows operational KPIs and makes them actionable', async () => {
    render(<MemoryRouter><Reports /></MemoryRouter>);

    expect(await screen.findByText('Incidents in scope')).toBeInTheDocument();
    expect(screen.getByText('Awaiting assignment')).toBeInTheDocument();
    expect(screen.getByText('Overdue first response')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /PNP 3/i })).toBeInTheDocument();
  });

  it('opens the export builder from the current analytics scope', async () => {
    render(<MemoryRouter><Reports /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Create report' }));
    expect(screen.getByRole('dialog',{name:'Create report'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Generate preview'})).toBeInTheDocument();
  });

  it('opens the MDRRMO template from the unified report workspace', async () => {
    render(<MemoryRouter><Reports /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create report' }));
    expect(screen.queryByRole('button', { name: 'MDRRMO tally sheet' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Report type'), {target:{value:'MDRRMO incident type tally'}});
    expect(screen.getByLabelText('File contents')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate preview' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeDisabled();
  });

  it('sends printable report HTML to native PDF export and treats cancellation normally', async () => {
    const previewPdf = vi.fn().mockResolvedValue({ success: false, canceled: true });
    Object.assign(window.api, { previewPdf });
    mockApi.getIncidents.mockResolvedValue({ data: [{ id: 'report-1', agency_type: 'pnp', status: 'pending', created_at: new Date().toISOString(), description: 'Reported incident', location_address: 'Daet' }], total: 1, totalPages: 1 });
    render(<MemoryRouter><Reports /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create report' }));
    fireEvent.click(screen.getByText('Save report settings'));
    fireEvent.click(screen.getByRole('button',{name:'Advanced: export original submissions'}));
    fireEvent.click(screen.getByRole('button', { name: 'Print/PDF' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate & Download' }));
    await vi.waitFor(() => expect(previewPdf).toHaveBeenCalledOnce());
    expect(previewPdf.mock.calls[0][0]).toEqual(expect.objectContaining({ html: expect.stringContaining('Reported incident'), filename: expect.stringMatching(/\.pdf$/) }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Generate & Download' })).toBeEnabled());
    expect(screen.queryByText(/could not be exported/)).not.toBeInTheDocument();
  });
});
