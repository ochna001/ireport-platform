import '@testing-library/jest-dom';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ReportStudio from '../../renderer/components/ReportStudio';
import { REPORT_FIELDS } from '../../shared/reportStudio';
vi.mock('../../renderer/utils/sessionScope', () => ({ getSessionScope: () => ({ role: 'Admin', userId: 'test' }) }));
const previewData = { scope: 'All stations', fromDate: '2026-10-01', toDate: '2026-10-26', generatedAt: '2026-10-26', records: [Object.fromEntries(REPORT_FIELDS.map(f => [f[0], f[0] === 'reference' ? 'INC-1' : f[0] === 'category' ? 'Fire Incident' : null]))] };
beforeEach(() => {
  localStorage.clear();
  Object.assign(window.api, {
    previewReportStudio: vi.fn().mockResolvedValue(previewData), exportReportStudio: vi.fn().mockResolvedValue({ path: 'C:/report.xlsx' }),
    getAgencies: vi.fn().mockResolvedValue([{ id: 1, short_name: 'MDRRMO' }, { id: 2, short_name: 'BFP' }]),
    getAgencyStations: vi.fn().mockResolvedValue([{ id: 10, name: 'MDRRMO Daet', agency_id: 1 }, { id: 20, name: 'BFP Daet', agency_id: 2 }]),
    getMdrrmoTally: vi.fn().mockImplementation(async request => ({ ...request, scopeLabel: 'MDRRMO Daet', records: [], excludedNonEmergency: 0, generatedAt: '2026-10-26' })),
    exportMdrrmoTally: vi.fn().mockResolvedValue({ success: true, path: 'C:/tally.xlsx' }),
  });
});
describe('Report maker', () => {
  it('opens one dialog, hides optional controls, and retains dates when reopened', () => {
    const close = vi.fn();
    const { rerender } = render(<ReportStudio onClose={close} />);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByText(/Add or remove columns/).closest('details')).not.toHaveAttribute('open');
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-06-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' })); expect(close).toHaveBeenCalledOnce();
    rerender(<ReportStudio isOpen={false} onClose={close} />); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<ReportStudio isOpen onClose={close} />); expect(screen.getByLabelText('Start date')).toHaveValue('2026-06-01');
  });
  it('takes the current analytics scope on first opening',()=>{
    const {rerender}=render(<ReportStudio isOpen={false} initialFromDate="2026-01-01"/>);
    rerender(<ReportStudio isOpen initialAgency="BFP" initialFromDate="2026-02-01" initialToDate="2026-02-28"/>);
    expect(screen.getByLabelText('Report type')).toHaveValue('BFP operations report');
    expect(screen.getByLabelText('Start date')).toHaveValue('2026-02-01');
  });
  it('makes a custom copy before editing fixed-template columns and filters fields by agency', () => {
    render(<ReportStudio initialAgency="MDRRMO" />);
    fireEvent.click(screen.getByText(/Add or remove columns/)); fireEvent.click(screen.getByText('Create editable copy'));
    fireEvent.change(screen.getByLabelText('Search columns'), { target: { value: 'families' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Families affected' }));
    expect(screen.getByLabelText('Column heading: Families affected')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search columns'), { target: { value: 'fire category' } });
    expect(screen.queryByRole('checkbox', { name: 'Fire category' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: "Show columns from other agencies" }));
    expect(screen.getByRole('checkbox', { name: 'Fire category' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Report type'), { target: { value: 'MDRRMO incident type tally' } });
    expect(screen.getByLabelText('File contents')).toHaveValue('tally');
  });
  it('uses one range and category for the original MDRRMO preview and export and invalidates old previews', async () => {
    render(<ReportStudio initialAgency="MDRRMO" initialFromDate="2026-10-10" initialToDate="2026-10-20" />);
    fireEvent.click(screen.getByText('Filter reports'));
    fireEvent.change(screen.getByLabelText('Incident type'), { target: { value: 'fire_incident' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeEnabled());
    expect(window.api.getMdrrmoTally).toHaveBeenLastCalledWith({ fromDate: '2026-10-10', toDate: '2026-10-20', stationId: undefined, category: 'fire_incident' });
    expect(screen.queryByText('Outside selected dates')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Table to preview'), { target: { value: 'Quarterly tally' } });
    expect(screen.getByRole('region', { name: /Quarterly totals, scroll/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Monthly totals, scroll/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel file' }));
    await waitFor(() => expect(window.api.exportMdrrmoTally).toHaveBeenCalledWith({ fromDate: '2026-10-10', toDate: '2026-10-20', stationId: undefined, category: 'fire_incident', format: 'xlsx', variant: 'tally' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-10-11' } });
    expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeDisabled();
    expect(screen.getByText('Dates or settings changed. Refresh the preview before saving.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh preview' })).toBeEnabled();
  });
  it('uses Philippine calendar dates and ends current-period shortcuts today', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-03-31T18:30:00Z'));
    try {
      render(<ReportStudio />); expect(screen.getByLabelText('Start date')).toHaveValue('2026-04-01');
      fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'quarter' } });
      expect(screen.getByLabelText('Start date')).toHaveValue('2026-04-01');
      expect(screen.getByLabelText('End date')).toHaveValue('2026-04-01');
    } finally { vi.useRealTimers(); }
  });
  it('reuses filtered scope for native exports and saved templates', async () => {
    render(<ReportStudio />);
    const station = await screen.findByRole('option', { name: 'MDRRMO Daet' });
    fireEvent.change(station.closest('select')!, { target: { value: '10' } });
    fireEvent.click(screen.getByText('Save report settings'));
    fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'My monthly report' } });
    fireEvent.click(screen.getByText('Save these settings'));
    expect(JSON.parse(localStorage.getItem('ireport-report-templates-v1:test:all')!)[0].name).toBe('My monthly report');
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel file' }));
    await waitFor(() => expect(window.api.exportReportStudio).toHaveBeenCalledWith(expect.objectContaining({ stationId: 10, format: 'xlsx', template: expect.objectContaining({ name: 'My monthly report' }) })));
  });
  it('reorders the preview immediately and sends the selected sort with the download', async () => {
    const [first] = previewData.records;
    vi.mocked(window.api.previewReportStudio).mockResolvedValue({
      ...previewData,
      records: [
        { ...first, reference: 'INC-10' },
        { ...first, reference: 'INC-2' },
      ],
    } as any);
    render(<ReportStudio />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Sort incident list by'), { target: { value: 'reference' } });
    const table = within(screen.getByLabelText('Incident list preview')).getByRole('table');
    expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0].textContent))
      .toEqual(['INC-2', 'INC-10']);
    fireEvent.change(screen.getByLabelText('Sort order'), { target: { value: 'desc' } });
    expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0].textContent))
      .toEqual(['INC-10', 'INC-2']);
    expect(window.api.previewReportStudio).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Save Excel file' }));
    await waitFor(() => expect(window.api.exportReportStudio).toHaveBeenCalledWith(expect.objectContaining({
      template: expect.objectContaining({ sort: { field: 'reference', direction: 'desc' } }),
    })));
  });
  it('does not accept a stale response after dates change', async () => {
    let finish: any;
    vi.mocked(window.api.previewReportStudio).mockImplementation(() => new Promise(resolve => finish = resolve));
    render(<ReportStudio />); fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2025-01-01' } }); finish(previewData);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate preview' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeDisabled(); expect(screen.queryByText('1 incident')).not.toBeInTheDocument();
  });
  it('previews a single BFP worksheet and exports that worksheet for CSV', async () => {
    vi.mocked(window.api.previewReportStudio).mockResolvedValue({ ...previewData, records: previewData.records.map(r => ({ ...r, agency: 'BFP', operation: 'Fire', civilianInjured: 2 })) } as any);
    render(<ReportStudio initialAgency="BFP" />); fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Excel file' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Table to preview'), { target: { value: 'Losses and casualties' } });
    const table = within(screen.getByLabelText('Report preview')).getByRole('table'); expect(within(table).getByText('Civilians injured')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Choose tables to save/));
    fireEvent.click(screen.getByRole('button',{name:'Save only this table'}));
    fireEvent.change(screen.getByLabelText('File type'), { target: { value: 'csv' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save CSV file' }));
    await waitFor(() => expect(window.api.exportReportStudio).toHaveBeenCalledWith(expect.objectContaining({ format: 'csv', sheets: ['Losses and casualties'] })));
  });
  it('previews and downloads all or selected tables in one report',async()=>{
    render(<ReportStudio initialAgency="BFP"/>);fireEvent.click(screen.getByRole('button',{name:'Generate preview'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'Save Excel file'})).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Table to preview'),{target:{value:'__all'}});
    expect(screen.getByLabelText('Response overview preview')).toBeInTheDocument();expect(screen.getByLabelText('Types of fire preview')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Choose tables to save/));
    fireEvent.click(screen.getByRole('checkbox',{name:'Incident list'}));
    expect(screen.queryByLabelText('Incident list preview')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Save Excel file'}));
    await waitFor(()=>expect(window.api.exportReportStudio).toHaveBeenCalledWith(expect.objectContaining({worksheetLayout:'combined',sheets:expect.arrayContaining(['Operations','Fire categories'])})));
    expect(vi.mocked(window.api.exportReportStudio).mock.calls[0][0].sheets).not.toContain('Incident register');
  });

  it('supports Fire + This week + Grand total only with a single count, zero breakdown, and PDF export', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T03:00:00Z')); // Friday Nov 27, 2026 PHT -> Mon Nov 23
    try {
      vi.mocked(window.api.previewReportStudio).mockResolvedValue({
        ...previewData,
        fromDate: '2026-11-23',
        toDate: '2026-11-27',
        records: [{ ...previewData.records[0], agency: 'BFP', operation: 'Fire' }],
      } as any);
      render(<ReportStudio initialAgency="BFP" />);
      fireEvent.change(screen.getByLabelText('Report contents'), { target: { value: 'grand_total' } });
      fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'week' } });
      expect(screen.getByLabelText('Start date')).toHaveValue('2026-11-23');
      expect(screen.getByLabelText('End date')).toHaveValue('2026-11-27');
      fireEvent.click(screen.getByText('Filter reports'));
      fireEvent.change(screen.getByLabelText('Incident type'), { target: { value: 'Fire' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
      await waitFor(() => expect(screen.getByLabelText('Grand total preview')).toBeInTheDocument());
      expect(screen.queryByLabelText('Types of fire preview')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Incident list preview')).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('File type'), { target: { value: 'pdf' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save PDF file' }));
      await waitFor(() => expect(window.api.exportReportStudio).toHaveBeenCalledWith(expect.objectContaining({
        format: 'pdf',
        category: 'Fire',
        fromDate: '2026-11-23',
        toDate: '2026-11-27',
        sheets: ['Grand total'],
        template: expect.objectContaining({ contentMode: 'grand_total' }),
      })));
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides overall total in breakdown tables unless explicitly selected and supports unpublished toggle', async () => {
    vi.mocked(window.api.previewReportStudio).mockResolvedValue({
      ...previewData,
      includeUnpublished: true,
      records: [{ ...previewData.records[0], received: '2026-10-15 08:00:00', category: 'Medical Attention' }],
    } as any);
    render(<ReportStudio initialAgency="MDRRMO" initialFromDate="2026-10-01" initialToDate="2026-10-31" />);
    fireEvent.change(screen.getByLabelText('Report type'), { target: { value: 'MDRRMO monthly activity' } });
    fireEvent.change(screen.getByLabelText('Records to include'), { target: { value: 'all_non_rejected' } });
    expect(screen.getByLabelText('Count dates by')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    await waitFor(() => expect(screen.getByLabelText('Incident totals preview')).toBeInTheDocument());
    expect(window.api.previewReportStudio).toHaveBeenCalledWith(expect.objectContaining({ includeUnpublished: true }));
    const breakdownTable = within(screen.getByLabelText('Incident totals preview')).getByRole('table');
    expect(within(breakdownTable).queryByText('Total')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(/Choose tables to save/));
    fireEvent.click(screen.getByRole('checkbox', { name: /Include overall total/ }));
    expect(within(breakdownTable).getByRole('columnheader', { name: 'Total' })).toBeInTheDocument();
  });

});
