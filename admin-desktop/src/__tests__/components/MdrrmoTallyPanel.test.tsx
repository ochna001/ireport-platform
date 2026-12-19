import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MdrrmoTallyPanel from '../../renderer/components/MdrrmoTallyPanel';
import { MDRRMO_TALLY_CATEGORIES, type MdrrmoTallyData, type MdrrmoTallyRequest } from '../../shared/mdrrmoTally';

const getTally = vi.fn();
const exportTally = vi.fn();
const data = (request: MdrrmoTallyRequest): MdrrmoTallyData => ({ ...request,
  scopeLabel: 'MDRRMO Daet', generatedAt: '2026-04-01T02:00:00Z', records: [], excludedNonEmergency: 0,
});
const setUser = (role: string) => localStorage.setItem('ireport_admin_current_user', JSON.stringify({
  id: 'actor-1', role, station_id: role === 'Admin' ? undefined : 10,
}));
beforeEach(() => {
  localStorage.clear(); setUser('Desk Officer');
  vi.useFakeTimers({ toFake: ['Date'] });
  // April 1 in Philippine time, while the UTC date is still March 31.
  vi.setSystemTime(new Date('2026-03-31T18:30:00Z'));
  getTally.mockReset().mockImplementation(async (request: MdrrmoTallyRequest) => data(request));
  exportTally.mockReset().mockResolvedValue({ success: true, path: 'C:\\Reports\\tally.xlsx' });
  Object.assign(window.api, { getMdrrmoTally: getTally, exportMdrrmoTally: exportTally,
    getAgencies: vi.fn().mockResolvedValue([]), getAgencyStations: vi.fn().mockResolvedValue([]),
  });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('MDRRMO tally panel', () => {
  it('shows an actionable sign-in failure instead of incorrectly blaming the connection', async () => {
    getTally.mockRejectedValueOnce(new Error("Error invoking remote method 'reports:mdrrmo-tally': Error: Sign in with your station account to export the tally."));
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in with your station account to export the tally.');
    expect(screen.queryByText(/Check your connection/)).not.toBeInTheDocument();
  });
  it('defaults to the current Philippine calendar month and allows a zero-activity Excel tally', async () => {
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    expect(screen.getByLabelText('Month')).toHaveValue('4');
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    expect(await screen.findByText(/No published emergency incidents/)).toBeInTheDocument();
    expect(getTally).toHaveBeenCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined });
    expect(screen.getByText('MDRRMO Daet')).toBeInTheDocument();
    const monthly = screen.getByRole('region', { name: /Monthly tally, scroll/ });
    const quarterly = screen.getByRole('region', { name: /Quarterly tally, scroll/ });
    for (const category of MDRRMO_TALLY_CATEGORIES) {
      expect(within(monthly).getByText(category.label)).toBeInTheDocument();
      expect(within(quarterly).getByText(category.label)).toBeInTheDocument();
    }
    expect(within(monthly).getAllByRole('columnheader', { name: 'Incidents' })).toHaveLength(9);
    expect(within(monthly).getAllByRole('columnheader', { name: 'Patients' })).toHaveLength(9);
    expect(within(monthly).getAllByRole('columnheader', { name: 'Rank' })).toHaveLength(16);
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel' }));
    await screen.findByRole('status');
    expect(exportTally).toHaveBeenCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined, format: 'xlsx' });
    expect(screen.getByRole('status')).toHaveTextContent('Excel saved to C:\\Reports\\tally.xlsx.');
  });

  it('uses correct leap-year monthly, quarterly, and yearly calendar bounds and clears old previews', async () => {
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '2024' } });
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    expect(getTally).toHaveBeenLastCalledWith({ fromDate: '2024-02-01', toDate: '2024-02-29', stationId: undefined });
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'quarterly' } });
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeDisabled();
    expect(screen.queryByText('MDRRMO Daet')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Quarter'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    expect(getTally).toHaveBeenLastCalledWith({ fromDate: '2024-01-01', toDate: '2024-03-31', stationId: undefined });
    const quarterRegion = screen.getByRole('region', { name: /Quarterly tally, scroll/ });
    expect(within(quarterRegion).getByRole('rowheader', { name: '1st Quarter' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'yearly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    expect(getTally).toHaveBeenLastCalledWith({ fromDate: '2024-01-01', toDate: '2024-12-31', stationId: undefined });
    expect(within(screen.getByRole('region', { name: /Monthly tally, scroll/ })).getAllByRole('rowheader')).toHaveLength(12);
    expect(within(screen.getByRole('region', { name: /Quarterly tally, scroll/ })).getAllByRole('rowheader')).toHaveLength(4);
  });

  it('shows partial patient counts and uncategorized references without inventing zero patients', async () => {
    getTally.mockImplementation(async (request: MdrrmoTallyRequest) => ({ ...data(request), excludedNonEmergency: 2,
      records: [
        { id: '1', reference: 'INC-2026-00001', reportedAt: '2026-02-10T03:00:00Z', publishedAt: '2026-02-11T03:00:00Z', stationName: 'MDRRMO Daet', category: 'medical_attention', patients: 3, issues: [] },
        { id: '2', reference: 'INC-2026-00002', reportedAt: '2026-02-10T03:00:00Z', publishedAt: '2026-02-11T03:00:00Z', stationName: 'MDRRMO Daet', category: 'medical_attention', patients: null, issues: [] },
        { id: '3', reference: 'INC-2026-00003', reportedAt: '2026-02-10T03:00:00Z', publishedAt: '2026-02-11T03:00:00Z', stationName: 'MDRRMO Daet', category: null, patients: null, issues: ['Check the reporting category.'] },
        { id: '4', reference: 'INC-2026-00004', reportedAt: '2026-02-10T03:00:00Z', publishedAt: '2026-02-11T03:00:00Z', stationName: 'MDRRMO Daet', category: 'drowning_incident', patients: null, issues: [] },
      ],
    }));
    render(<MdrrmoTallyPanel onClose={vi.fn()} initialFromDate="2026-02-01" initialToDate="2026-02-28" />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    const monthly = await screen.findByRole('region', { name: /Monthly tally, scroll/ });
    const cells = within(within(monthly).getByRole('rowheader', { name: 'FEBRUARY' }).closest('tr')!).getAllByRole('cell');
    expect(cells[6]).toHaveTextContent('3 known');
    expect(cells[6]).toHaveTextContent('1 report missing a count');
    expect(cells[7]).toHaveTextContent('—');
    expect(cells[18]).toHaveTextContent('Not recorded');
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('1 incident needs a reporting category');
    expect(note).toHaveTextContent('INC-2026-00003');
    expect(note).toHaveTextContent('Patient counts are also missing for 1');
    const review = screen.getByText('Records needing details (3)').closest('details')!;
    fireEvent.click(within(review).getByText('Records needing details (3)'));
    expect(within(review).getByText('Check the reporting category.')).toBeInTheDocument();
    expect(within(review).getAllByText(/Patient count not recorded/)).toHaveLength(3);
    expect(screen.getByText(/2 non-emergency records were excluded/)).toBeInTheDocument();
  });

  it('keeps Admin station selection restricted to registered MDRRMO agencies', async () => {
    setUser('Admin');
    vi.mocked(window.api.getAgencies).mockResolvedValue([{ id: 3, short_name: 'MDRRMO' }, { id: 2, short_name: 'BFP' }]);
    vi.mocked(window.api.getAgencyStations).mockResolvedValue([{ id: 10, name: 'MDRRMO Daet', agency_id: 3 }, { id: 20, name: 'BFP Daet', agency_id: 2 }]);
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    const station = await screen.findByLabelText('MDRRMO station');
    expect(within(station).queryByRole('option', { name: 'BFP Daet' })).not.toBeInTheDocument();
    fireEvent.change(station, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await waitFor(() => expect(getTally).toHaveBeenCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: 10 }));
  });

  it('distinguishes a recorded zero subtotal from an entirely missing patient count', async () => {
    getTally.mockImplementation(async (request: MdrrmoTallyRequest) => ({ ...data(request), records: [
      { id: '1', reference: 'INC-1', reportedAt: '2026-04-10T03:00:00Z', publishedAt: '2026-04-11T03:00:00Z', stationName: 'MDRRMO Daet', category: 'fire_incident', patients: 0, issues: [] },
      { id: '2', reference: 'INC-2', reportedAt: '2026-04-10T03:00:00Z', publishedAt: '2026-04-11T03:00:00Z', stationName: 'MDRRMO Daet', category: 'fire_incident', patients: null, issues: [] },
    ] }));
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    const monthly = await screen.findByRole('region', { name: /Monthly tally, scroll/ });
    const cells = within(within(monthly).getByRole('rowheader', { name: 'APRIL' }).closest('tr')!).getAllByRole('cell');
    expect(cells[26]).toHaveTextContent('0 known');
    expect(cells[26]).toHaveTextContent('1 report missing a count');
    expect(within(cells[26]).queryByText('Not recorded')).not.toBeInTheDocument();
  });

  it('hides station scope controls for station accounts and rejects reversed custom dates before IPC', async () => {
    render(<MdrrmoTallyPanel onClose={vi.fn()} initialFromDate="2026-05-02" initialToDate="2026-05-01" />);
    expect(screen.queryByLabelText('MDRRMO station')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The end date must be on or after the start date.');
    expect(getTally).not.toHaveBeenCalled();
    expect(exportTally).not.toHaveBeenCalled();
  });

  it('does not restore a stale preview when the filters change during loading', async () => {
    let finish!: (value: MdrrmoTallyData) => void;
    getTally.mockImplementation(() => new Promise<MdrrmoTallyData>(resolve => { finish = resolve; }));
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '5' } });
    finish(data({ fromDate: '2026-04-01', toDate: '2026-04-30' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Preview tally' })).toBeEnabled());
    expect(screen.queryByText('MDRRMO Daet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeDisabled();
  });

  it('uses friendly retry errors and keeps a canceled save available', async () => {
    getTally.mockRejectedValueOnce(new Error("Error invoking remote method 'mdrrmo:tally': private details"));
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this tally. Please try again.');
    expect(screen.queryByText(/private details/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    exportTally.mockResolvedValueOnce({ success: false, canceled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Save canceled. Your preview is still available.');
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeEnabled();
    exportTally.mockRejectedValueOnce(new Error('EACCES C:\\private'));
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save Excel. Please try again.');
  });

  it('shows only the selected month while exporting through the verified native path', async () => {
    exportTally.mockResolvedValueOnce({ success: true, path: 'C:\\Reports\\tally.csv' });
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Save CSV' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    const monthly = screen.getByRole('region', { name: /Monthly tally, scroll/ });
    expect(within(monthly).queryByRole('rowheader', { name: /JANUARY/ })).not.toBeInTheDocument();
    expect(within(monthly).getAllByRole('rowheader')).toHaveLength(1);
    expect(within(monthly).getByRole('rowheader', { name: 'APRIL' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save CSV' }));
    expect(await screen.findByRole('status')).toHaveTextContent('CSV saved to C:\\Reports\\tally.csv.');
    expect(exportTally).toHaveBeenCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined, format: 'csv' });
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '5' } });
    expect(screen.getByRole('button', { name: 'Save CSV' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeDisabled();
  });

  it('offers detailed statistics as a separate file without replacing the incident-count preview', async () => {
    render(<MdrrmoTallyPanel onClose={vi.fn()} />);
    const content = screen.getByRole('combobox', { name: 'Export content' });
    expect(content).toHaveValue('tally');
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    fireEvent.change(content, { target: { value: 'details' } });
    expect(screen.getByRole('region', { name: /Monthly tally, scroll/ })).toBeInTheDocument();
    expect(screen.getByText(/Excel preserves the provided MDRRMO template, including all original sheets and columns/)).toHaveTextContent('CSV exports all original cell values as plain rows with Sheet, Row, and the original columns.');
    expect(screen.getByText(/Excel preserves the provided MDRRMO template/)).toHaveTextContent('Available published-report values are filled.');
    expect(screen.getByText(/Blank cells mean missing or unsupported data/)).toHaveTextContent('0 means a confirmed zero; ≥ marks a partial known total.');
    expect(screen.getByText(/Original template formatting and merged cells are retained/)).toHaveTextContent('Some merged count cells and zeroed individual-age labels cannot display separate statistics.');
    expect(screen.queryByText(/Time, Places, Transport, and Patients/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Excel' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel' }));
    await screen.findByRole('status');
    expect(exportTally).toHaveBeenLastCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined, format: 'xlsx', variant: 'details' });
    fireEvent.click(screen.getByRole('button', { name: 'Save CSV' }));
    await screen.findByRole('status');
    expect(exportTally).toHaveBeenLastCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined, format: 'csv', variant: 'details' });
    fireEvent.change(content, { target: { value: 'tally' } });
    expect(screen.queryByText(/Original template formatting and merged cells are retained/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save CSV' }));
    await screen.findByRole('status');
    expect(exportTally).toHaveBeenLastCalledWith({ fromDate: '2026-04-01', toDate: '2026-04-30', stationId: undefined, format: 'csv' });
    expect(getTally).toHaveBeenCalledTimes(1);
  });

  it('asks for a single year for detailed statistics while allowing the same multi-year tally preview and export', async () => {
    render(<MdrrmoTallyPanel onClose={vi.fn()} initialFromDate="2025-12-01" initialToDate="2026-01-31" />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview tally' }));
    await screen.findByText(/No published emergency incidents/);
    const content = screen.getByRole('combobox', { name: 'Export content' });
    fireEvent.change(content, { target: { value: 'details' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Detailed statistics uses one annual workbook with four quarters. Choose dates within a single year.');
    expect(exportTally).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /Monthly tally, scroll/ })).toBeInTheDocument();
    fireEvent.change(content, { target: { value: 'tally' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel' }));
    await screen.findByRole('status');
    expect(exportTally).toHaveBeenCalledWith({ fromDate: '2025-12-01', toDate: '2026-01-31', stationId: undefined, format: 'xlsx' });
  });
});
