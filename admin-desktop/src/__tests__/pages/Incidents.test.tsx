import '@testing-library/jest-dom';
import { isInIncidentWorkQueue } from '../../shared/incidentAssignment';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Incidents from '../../renderer/pages/Incidents';
import { mockApi } from '../setup';
import { getSessionScope, isStationScoped } from '../../renderer/utils/sessionScope';

vi.mock('../../renderer/utils/sessionScope', () => ({
  getSessionScope: vi.fn(() => ({ role: 'Admin' })),
  isStationScoped: vi.fn(() => false),
}));

describe('Incidents operations register', () => {
  it('keeps station-only reports in Pending, separate from named responders', async () => {
    const records = [
      {id:'awaiting',status:'assigned',assigned_station_id:7,assigned_officer_ids:[],description:'Waiting for a team',agency_type:'mdrrmo',reporter_name:'Resident',location_address:'Daet',created_at:'2026-10-23T00:00:00Z'},
      {id:'staffed',status:'assigned',assigned_station_id:7,assigned_officer_ids:['officer-1'],description:'Team selected',agency_type:'mdrrmo',reporter_name:'Resident',location_address:'Daet',created_at:'2026-10-23T00:00:00Z'},
    ];
    mockApi.getIncidents.mockImplementation(async filters => {
      const data = records.filter(item => filters.workQueue ? isInIncidentWorkQueue(item, filters.workQueue) : filters.statuses?.includes(item.status));
      return {data,total:data.length,totalPages:1};
    });
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    const pending = screen.getByRole('region',{name:'Pending reports'});
    const assigned = screen.getByRole('region',{name:'Responder assigned reports'});
    expect(await within(pending).findByText('Waiting for a team')).toBeTruthy();
    expect(within(pending).getByText('Station assigned · Awaiting team')).toBeTruthy();
    expect(within(assigned).queryByText('Waiting for a team')).toBeNull();
    expect(within(assigned).getByText('Team selected')).toBeTruthy();
    expect(screen.getByLabelText('Pending count').textContent).toBe('1');
    expect(screen.getByLabelText('Responder assigned count').textContent).toBe('1');
  });
  beforeEach(() => {
    mockApi.getAgencies.mockResolvedValue([{id:1,name:'Police',short_name:'PNP'},{id:2,name:'Fire',short_name:'BFP'}]);
    vi.mocked(getSessionScope).mockReturnValue({ role: 'Admin' });
    vi.mocked(isStationScoped).mockReturnValue(false);
    const response = {
      data: [
        {
          id: 'incident-1',
          short_code: 'AB12',
          agency_type: 'pnp',
          reporter_name: 'Marin',
          description: 'Road obstruction',
          status: 'pending',
          location_address: 'Barangay Bagasbas, Daet',
          created_at: '2026-07-20T00:00:00.000Z',
          is_multi_agency: false,
          assigned_station_id: undefined,
        },
      ],
      total: 1,
      totalPages: 1,
    };
    mockApi.getIncidents.mockImplementation(async (filters) => {
      const data = response.data.filter(item => !filters.statuses || filters.statuses.includes(item.status));
      return { ...response, data, total: data.length };
    });
    mockApi.onIncidentUpdated.mockReturnValue(() => undefined);
  });

  it('uses direct operations language and accessible filter labels', async () => {
    render(<MemoryRouter><Incidents /></MemoryRouter>);

    expect(await screen.findByText('Operations register')).toBeTruthy();
    expect(screen.getByText('Search, filter, and review all incident reports in your current scope.')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Filter incidents by agency' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Filter incidents by status' })).toBeTruthy();
    const statusOptions = within(screen.getByRole('combobox', { name: 'Filter incidents by status' }))
      .getAllByRole('option')
      .map(option => option.textContent);
    expect(statusOptions).toEqual([
      'All Statuses',
      'Pending',
      'Awaiting team',
      'Responder assigned',
      'In progress',
      'Resolved',
      'Rejected / Cancelled',
    ]);
    expect(screen.getByRole('combobox', { name: 'Filter incidents by municipality' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Filter incidents by barangay' })).toBeTruthy();
  });

  it('uses native PDF saving for the register and displays a safe write failure', async () => {
    const savePdfBytes = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'report:save-pdf-bytes': Error: The PDF could not be saved to that folder. Choose a writable folder and try again."));
    Object.assign(window.api, { savePdfBytes });
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    await screen.findByText('Road obstruction');
    fireEvent.click(screen.getByRole('button', { name: 'All incidents' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export PDF' }));
    await waitFor(() => expect(savePdfBytes).toHaveBeenCalledOnce());
    const request = savePdfBytes.mock.calls[0][0];
    expect(request.bytes).toBeInstanceOf(Uint8Array);
    expect(String.fromCharCode(...request.bytes.subarray(0, 5))).toBe('%PDF-');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a writable folder and try again.');
    expect(screen.queryByText(/Error invoking remote method/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
  });

  it('offers a clear filters action when a filter is active', async () => {
    render(<MemoryRouter><Incidents /></MemoryRouter>);

    await screen.findByText('Road obstruction');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter incidents by status' }), { target: { value: 'pending' } });

    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('uses one In progress filter in both views and opens legacy responding links with it selected', async () => {
    render(<MemoryRouter initialEntries={['/incidents?status=responding']}><Incidents /></MemoryRouter>);

    const statusFilter = screen.getByRole('combobox', { name: 'Filter incidents by status' });
    expect(within(statusFilter).getAllByRole('option', { name: 'In progress', exact: true })).toHaveLength(1);
    expect(statusFilter).toHaveValue('in_progress');
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledWith(expect.objectContaining({
      status: 'in_progress', workQueue: 'assigned',
    })));

    mockApi.getIncidents.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'All incidents' }));
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledWith(expect.objectContaining({
      status: 'in_progress', workQueue: undefined,
    })));
  });

  it('separates the pending agency decision from AI advice', async () => {
    mockApi.getIncidents.mockResolvedValue({
      data: [{
        id: 'incident-2',
        short_code: 'FIRE',
        agency_type: 'unknown',
        reporter_name: 'Marin',
        description: 'Visible structure fire',
        status: 'pending',
        location_address: 'Daet',
        created_at: '2026-07-22T00:00:00.000Z',
        recommended_agency_type: 'BFP',
        triage_severity: 4,
        triage_urgency: 'U2',
      }],
      total: 1,
      totalPages: 1,
    });

    render(<MemoryRouter><Incidents /></MemoryRouter>);

    expect((await screen.findAllByText('Agency not assigned')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Agent K: BFP').length).toBeGreaterThan(0);
    expect(screen.getAllByText('P1 · Review now').length).toBeGreaterThan(0);
    expect(screen.queryByText('P1 · Review now · High · 4/5')).toBeNull();
  });

  it('has separate scrollable 40/40/20 sections with reports in their status groups', async () => {
    const records = ['pending', 'received', 'ai_routing', 'assigned', 'responding', 'in_progress', 'resolved', 'closed'].map(status => ({
      id: status, short_code: status, status, agency_type: 'pnp', reporter_name: 'Marin',
      assigned_station_id: status === 'assigned' ? 7 : undefined, assigned_officer_ids: status === 'assigned' ? ['officer-1'] : [], description: `${status} incident`, location_address: 'Daet', created_at: '2026-10-09T00:00:00Z',
    }));
    mockApi.getIncidents.mockImplementation(async filters => {
      const data = records.filter(item => filters.workQueue ? isInIncidentWorkQueue(item, filters.workQueue) : !filters.statuses || filters.statuses.includes(item.status));
      return { data, total: data.length, totalPages: 1 };
    });
    render(<MemoryRouter><Incidents /></MemoryRouter>);

    const pending = screen.getByRole('region', { name: 'Pending reports' });
    const assigned = screen.getByRole('region', { name: 'Responder assigned reports' });
    const resolved = screen.getByRole('region', { name: 'Resolved reports' });
    expect(await within(pending).findByText('pending incident')).toBeTruthy();
    expect(within(pending).getByText('received incident')).toBeTruthy();
    expect(within(pending).getByText('ai_routing incident')).toBeTruthy();
    expect(within(assigned).getByText('responding incident')).toBeTruthy();
    expect(within(assigned).getByText('in_progress incident')).toBeTruthy();
    expect(within(resolved).getByText('closed incident')).toBeTruthy();
    expect(within(resolved).queryByText('pending incident')).toBeNull();
    for (const region of [pending, assigned, resolved]) {
      expect(region.className).toContain('overflow-y-auto');
      expect(region.getAttribute('tabindex')).toBe('0');
    }
    expect(pending.parentElement?.parentElement?.className).toContain('2fr)_minmax(0,2fr)_minmax(0,1fr)');
    expect(screen.getByLabelText('Pending count').textContent).toBe('3');
    expect(screen.getByLabelText('Responder assigned count').textContent).toBe('3');
    expect(screen.getByLabelText('Resolved count').textContent).toBe('2');
  });

  it('counts beyond a displayed page and paginates only the selected section', async () => {
    mockApi.getIncidents.mockImplementation(async filters => ({
      data: [{ id: `${filters.statuses[0]}-${filters.page}`, short_code: 'AB12', status: filters.statuses[0], agency_type: 'pnp', description: `${filters.statuses[0]} page ${filters.page}`, location_address: 'Daet', created_at: '2026-10-09T00:00:00Z' }],
      total: filters.statuses[0] === 'pending' ? 41 : 1,
      totalPages: filters.statuses[0] === 'pending' ? 3 : 1,
    }));
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    await screen.findByText('pending page 1');
    expect(screen.getByLabelText('Pending count').textContent).toBe('41');
    mockApi.getIncidents.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Next pending page' }));
    expect(await screen.findByText('pending page 2')).toBeTruthy();
    expect(screen.getByText('assigned page 1')).toBeTruthy();
    expect(screen.getByText('resolved page 1')).toBeTruthy();
    expect(mockApi.getIncidents).toHaveBeenCalledTimes(1);
    expect(mockApi.getIncidents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 20, statuses: ['pending', 'received', 'ai_routing', 'assigned'], workQueue: 'pending' }));
  });

  it('applies shared filters to all sections and resets their pagination', async () => {
    mockApi.getIncidents.mockImplementation(async filters => ({ data: [], total: 41, totalPages: 3 }));
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Next pending page' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Next pending page' }));
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    mockApi.getIncidents.mockClear();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter incidents by agency' }), { target: { value: 'bfp' } });
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledTimes(3));
    expect(mockApi.getIncidents.mock.calls.every(([filters]) => filters.agency === 'bfp' && filters.page === 1)).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledWith(expect.objectContaining({ agency: 'bfp', multiAgency: true })));
  });

  it('keeps a failed section distinct from a successful empty section', async () => {
    mockApi.getIncidents.mockImplementation(async filters => {
      if (filters.statuses[0] === 'pending') throw new Error('Offline');
      return { data: [], total: 0, totalPages: 1 };
    });
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    expect(await within(screen.getByRole('region', { name: 'Pending reports' })).findByRole('alert')).toBeTruthy();
    expect(screen.getByLabelText('Pending count').textContent).toBe('—');
    expect(within(screen.getByRole('region', { name: 'Responder assigned reports' })).getByText('No responder assigned reports')).toBeTruthy();
  });

  it('retains the all-incidents register and automatically exposes rejected reports', async () => {
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    await screen.findByText('Road obstruction');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter incidents by status' }), { target: { value: 'rejected' } });
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected', pageSize: 20 })));
    expect(screen.getByRole('button', { name: 'All incidents' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Pending reports' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeTruthy();
  });

  it('keeps every status section within a station user’s agency and station scope', async () => {
    vi.mocked(getSessionScope).mockReturnValue({ role: 'Chief', agencyShortName: 'BFP', stationId: 12 });
    vi.mocked(isStationScoped).mockReturnValue(true);
    render(<MemoryRouter><Incidents /></MemoryRouter>);
    await waitFor(() => expect(mockApi.getIncidents).toHaveBeenCalledTimes(3));
    expect(mockApi.getIncidents.mock.calls.every(([filters]) => filters.agency === 'bfp' && filters.stationId === 12)).toBe(true);
    expect((screen.getByRole('combobox', { name: 'Filter incidents by agency' }) as HTMLSelectElement).disabled).toBe(true);
  });

  it.each([
    ['received', 'pending', 'sections'],
    ['ai_routing', 'pending', 'sections'],
    ['closed', 'resolved', 'sections'],
    ['cancelled', 'rejected', 'table'],
  ])('normalizes legacy %s URL status filter to %s', async (urlStatus, normalizedStatus, expectedView) => {
    render(<MemoryRouter initialEntries={[`/incidents?status=${urlStatus}`]}><Incidents /></MemoryRouter>);

    const statusFilter = screen.getByRole('combobox', { name: 'Filter incidents by status' });
    await waitFor(() => expect(statusFilter).toHaveValue(normalizedStatus));
    expect(screen.getByRole('button', { name: expectedView === 'table' ? 'All incidents' : 'Status sections' }).getAttribute('aria-pressed')).toBe('true');
  });
});
