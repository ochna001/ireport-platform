import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Layout from '../../renderer/components/Layout';
import MainDispatcherOnly from '../../renderer/components/MainDispatcherOnly';
import Settings from '../../renderer/pages/Settings';
import Users from '../../renderer/pages/Users';
import SyncIndicator from '../../renderer/components/SyncIndicator';

vi.mock('../../renderer/components/CallRinger',()=>({default:()=>null}));
vi.mock('../../renderer/components/AccountMaintenanceSettings',()=>({default:()=> <section aria-label="Exceptional account tools">Bulk account tools</section>}));
const user=(role='Admin')=>localStorage.setItem('ireport_admin_current_user',JSON.stringify({id:'actor-1',role,station_id:role==='Admin'?undefined:10}));
const status=vi.fn();const sync=vi.fn();
beforeEach(()=>{
  localStorage.clear();user();
  status.mockResolvedValue({connected:true,realtime:'connected',lastSync:null,pending:0,syncing:false});sync.mockResolvedValue({success:true});
  Object.assign(window.api,{getSyncStatus:status,syncNow:sync,onSyncStatus:vi.fn(()=>()=>{}),getUnreadNotificationCount:vi.fn().mockResolvedValue(3),onNewNotification:vi.fn(()=>()=>{}),listCallSessions:vi.fn().mockResolvedValue([]),getAgencies:vi.fn().mockResolvedValue([]),getAgencyStations:vi.fn().mockResolvedValue([])});
});
afterEach(()=>{cleanup();localStorage.clear();vi.clearAllMocks();});
describe('dispatch workspace',()=>{
  it('counts the pending queue for the signed-in station and refreshes the sidebar badge', async () => {
    localStorage.setItem('ireport_admin_current_user', JSON.stringify({ id: 'actor-1', role: 'Desk Officer', station_id: 10, agencyShortName: 'PNP' }));
    const getIncidents = vi.fn().mockResolvedValue({ total: 7, data: [] });
    Object.assign(window.api, { getIncidents, getNotificationsPage: vi.fn().mockResolvedValue({ unreadCount: 2, data: [] }) });
    render(<MemoryRouter><Layout onLogout={vi.fn()} /></MemoryRouter>);

    const initial = await screen.findByRole('link', { name: 'Incidents 7 pending incidents' });
    expect(within(initial).getByText('7')).toBeVisible();
    expect(getIncidents).toHaveBeenCalledWith(expect.objectContaining({
      stationId: 10, agency: 'pnp', pageSize: 1,
      workQueue: 'pending',
    }));
    getIncidents.mockResolvedValue({ total: 1, data: [] });
    fireEvent(window, new Event('focus'));
    expect(await screen.findByRole('link', { name: 'Incidents 1 pending incident' })).toBeVisible();
  });

  it('keeps daily navigation short and places technical review inside Maintenance',async()=>{
    render(<MemoryRouter><Layout onLogout={vi.fn()}/></MemoryRouter>);
    const nav=screen.getByLabelText('Dispatch navigation');
    expect(within(nav).getByText('Stations & Resources').closest('a')).toHaveAttribute('href','/agencies');
    const maintenance=within(nav).getByText('Maintenance').closest('details')!;
    expect(maintenance).not.toHaveAttribute('open');
    fireEvent.click(within(nav).getByText('Maintenance'));
    expect(within(maintenance).getByText('AI Review').closest('a')).toHaveAttribute('href','/ai-analysis');
    const notifications=within(nav).getByText('Notifications').closest('a')!;
    expect(notifications).toHaveAttribute('href','/notifications');
    await waitFor(()=>expect(within(notifications).getByText('3')).toBeInTheDocument());
    expect(document.querySelector('header a[href="/notifications"]')).toHaveAttribute('aria-label','Notifications, 3 unread');
    expect(nav.querySelector('a[href="/settings"]')).toBeNull();
  }, 20000);
  it('does not expose Maintenance navigation to a station desk',()=>{
    user('Desk Officer');
    render(<MemoryRouter><Layout onLogout={vi.fn()}/></MemoryRouter>);
    expect(screen.queryByText('Maintenance')).not.toBeInTheDocument();
  });
  it.each(['Desk Officer', 'Chief'])('highlights routed backup in the %s workspace until handled', async (role) => {
    localStorage.setItem('ireport_admin_current_user', JSON.stringify({ id: 'actor-1', role, station_id: 10, stationName: 'Daet Police' }));
    const getIncomingStationBackupRequests = vi.fn().mockResolvedValue({
      total: 1, items: [{ id: 7, incidentId: 'incident-7', reference: 'INC-2026-00007', requestingStation: 'MDRRMO Daet' }],
    });
    Object.assign(window.api, {
      getIncomingStationBackupRequests,
      getNotificationsPage: vi.fn().mockResolvedValue({ unreadCount: 0, data: [] }),
    });
    render(<MemoryRouter><Layout onLogout={vi.fn()} /></MemoryRouter>);

    const notice = await screen.findByRole('complementary', { name: 'Incoming backup requests' });
    expect(within(notice).getByText('Backup requested for Daet Police')).toBeVisible();
    expect(within(notice).getByRole('link', { name: /INC-2026-00007.*MDRRMO Daet/ }))
      .toHaveAttribute('href', '/incidents/incident-7?tab=backups');

    getIncomingStationBackupRequests.mockResolvedValue({ total: 0, items: [] });
    fireEvent(window, new Event('backup-requests-changed'));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Incoming backup requests' })).toBeNull());
  });
  it('surfaces newly registered responders in Admin and opens their station assignment', async () => {
    const existing = { id: 'assigned', display_name: 'Existing responder', email: 'existing@example.test', role: 'Field Officer', agency_id: 1, station_id: 2, created_at: '2024-01-01T00:00:00Z' };
    const recent = { id: 'recent', display_name: 'New responder', email: 'recent@example.test', role: 'Field Officer', agency_id: null, station_id: null, created_at: new Date().toISOString() };
    const getUsers = vi.fn().mockResolvedValue([existing]);
    const getPendingResponderCount = vi.fn().mockResolvedValue(0);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    Object.assign(window.api, { getUsers, getPendingResponderCount, getNotificationsPage: vi.fn().mockResolvedValue({ unreadCount: 0, data: [] }) });
    try {
      render(<MemoryRouter initialEntries={['/users']}><Routes>
        <Route element={<Layout onLogout={vi.fn()}/>}><Route path="/users" element={<Users/>}/></Route>
      </Routes></MemoryRouter>);
      await screen.findByRole('heading', { name: existing.display_name });

      getUsers.mockImplementation(async ({ needsAssignment }) => needsAssignment ? [recent] : [existing, recent]);
      getPendingResponderCount.mockResolvedValue(1);
      fireEvent(window, new Event('focus'));
      expect(await screen.findByRole('link', { name: /Accounts & Personnel.*1 responder needs assignment/ })).toBeVisible();
      const cards = screen.getByRole('region', { name: 'Field Responders accounts' });
      const firstCard = within(cards).getAllByRole('listitem')[0];
      expect(within(firstCard).getByText(recent.display_name)).toBeVisible();
      expect(within(firstCard).getByText('New', { exact: true })).toBeVisible();

      fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'created_at:asc' } });
      expect(within(within(cards).getAllByRole('listitem')[0]).getByText(existing.display_name)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'List view' }));
      const recentRow = screen.getByRole('row', { name: /New responder/ });
      expect(within(recentRow).getByText('Needs assignment')).toBeVisible();

      fireEvent.click(screen.getByRole('button', { name: 'Needs assignment 1' }));
      await waitFor(() => expect(getUsers).toHaveBeenLastCalledWith(expect.objectContaining({ needsAssignment: true })));
      expect(screen.queryByText(existing.display_name)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Assign station for New responder' }));
      expect(screen.getByRole('dialog', { name: 'Edit User' })).toBeVisible();
    } finally {
      vi.restoreAllMocks();
    }
  }, 20000);
  it('guards a direct Maintenance route for station accounts',async()=>{
    user('Desk Officer');
    render(<MemoryRouter initialEntries={['/maintenance']}><Routes><Route path="/maintenance" element={<MainDispatcherOnly><p>Restricted tools</p></MainDispatcherOnly>}/><Route path="/dashboard" element={<p>Dispatch dashboard</p>}/></Routes></MemoryRouter>);
    expect(await screen.findByText('Dispatch dashboard')).toBeInTheDocument();
    expect(screen.queryByText('Restricted tools')).not.toBeInTheDocument();
  });
  it('keeps routine preferences free of bulk account and sync configuration tools',async()=>{
    render(<MemoryRouter><Settings/></MemoryRouter>);
    expect(await screen.findByRole('heading',{name:'Notifications'})).toBeVisible();
    expect(screen.queryByLabelText('Exceptional account tools')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading',{name:'Data Sync'})).not.toBeInTheDocument();
    expect(screen.queryByText('Debug Mode')).not.toBeInTheDocument();
  });
  it('makes exceptional tools and AI review reachable through Maintenance',async()=>{
    render(<MemoryRouter><Settings mode="maintenance"/></MemoryRouter>);
    expect(await screen.findByLabelText('Exceptional account tools')).toBeVisible();
    expect(screen.getByRole('link',{name:'Open AI review'})).toHaveAttribute('href','/ai-analysis');
    expect(screen.getByRole('heading',{name:'Data Sync'})).toBeVisible();
    expect(screen.queryByRole('heading',{name:'Notifications'})).not.toBeInTheDocument();
  });
  it('keeps queued changes visible and reports an unsuccessful sync retry',async()=>{
    status.mockResolvedValue({connected:false,realtime:'connected',lastSync:null,pending:2,syncing:false});sync.mockResolvedValue({success:false});
    render(<SyncIndicator/>);
    fireEvent.click(await screen.findByRole('button',{name:'Sync issue · 2 queued. Retry sync'}));
    await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Sync was not confirmed'));
  });
  it('shows a successful sync even while live updates are unavailable', async () => {
    status.mockResolvedValue({ connected: true, realtime: 'unavailable', lastSync: '2026-12-01T03:00:00Z', pending: 0, syncing: false });
    render(<SyncIndicator />);
    const name = 'Synced · live updates unavailable. Retry sync';
    fireEvent.click(await screen.findByRole('button', { name }));
    expect(await screen.findByRole('button', { name })).toHaveAttribute('title', expect.stringContaining('Last sync:'));
    expect(screen.queryByText('Offline')).not.toBeInTheDocument();
  });
});
