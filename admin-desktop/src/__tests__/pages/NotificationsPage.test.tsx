import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NotificationsPage from '../../renderer/pages/NotificationsPage';

vi.mock('../../renderer/utils/sessionScope', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../renderer/utils/sessionScope')>(),
  getSessionScope: () => ({ role: 'Admin', userId: 'dispatcher-1' }),
  isStationScoped: () => false,
}));
afterEach(cleanup);
function OpenedIncident() {
  const { pathname, search } = useLocation();
  return <p>Opened {pathname}{search}</p>;
}

describe('opening a notification thread', () => {
  it.each([false, true])('opens the incident or conversation and clears the whole thread (conversation %s)', async conversation => {
    const notifications = [3, 2, 1, 4].map(id => ({ id,
      incident_id: id === 4 ? 'other-incident' : 'incident-181',
      title: id === 3 && conversation ? 'Resident message' : 'Response team activity', body: 'Lead response assignment updated.', is_read: id === 1,
      created_at: `2026-10-18T09:0${id === 4 ? 0 : id}:00Z`,
      incidents: { id: id === 4 ? 'other-incident' : 'incident-181', status: 'assigned', agency_type: 'pnp', description: 'Report' },
    }));
    const markRead = vi.fn().mockImplementation(async (id: number) => {
      notifications.find(item => item.id === id)!.is_read = true;
      return { success: true };
    });
    const markThreadRead = vi.fn(async (incidentId: string) => {
      for (const item of notifications) if (item.incident_id === incidentId && !item.is_read) await markRead(item.id);
    });
    Object.assign(window.api, {
      getNotificationsPage: vi.fn().mockImplementation(async () => ({ data: notifications.filter(item => item.id !== 2).map(item => ({ ...item })), hasMore: false })),
      getUnreadNotificationCount: vi.fn().mockImplementation(async () => notifications.filter(item => !item.is_read).length),
      markIncidentNotificationsAsRead: markThreadRead,
      getIncidents: vi.fn().mockResolvedValue({ data: [], total: 0 }),
      onNewNotification: vi.fn(() => () => undefined),
      onIncidentUpdated: vi.fn(() => () => undefined),
    });
    const badgeRefresh = vi.fn(); window.addEventListener('notifications-read', badgeRefresh);
    try {
      render(<MemoryRouter initialEntries={['/notifications']}><Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/incidents/:id" element={<OpenedIncident />} />
      </Routes></MemoryRouter>);
      const open = await screen.findAllByRole('button', { name: conversation ? 'Open conversation' : 'Open incident' });
      badgeRefresh.mockClear();
      fireEvent.click(open[0]);
      expect(await screen.findByText('Opened /incidents/incident-181' + (conversation ? '?tab=conversation' : ''))).toBeInTheDocument();
      expect(markThreadRead).toHaveBeenCalledWith('incident-181', 'dispatcher-1');
      expect(markRead).toHaveBeenCalledTimes(2);
      expect(markRead).toHaveBeenCalledWith(3);
      expect(markRead).toHaveBeenCalledWith(2);
      expect(notifications.find(item => item.id === 4)!.is_read).toBe(false);
      await waitFor(() => expect(badgeRefresh).toHaveBeenCalled());
    } finally { window.removeEventListener('notifications-read', badgeRefresh); }
  });
});

it('keeps an unassigned report in Needs action after its notification is marked read', async () => {
  let isRead = false;
  const incident = { id: 'incident-200', incident_reference: 'IR-2026-00200', created_at: '2026-11-11T06:00:00Z' };
  Object.assign(window.api, {
    getNotificationsPage: vi.fn(async () => ({ hasMore: false, data: [{
      id: 10, title: 'New report received', body: 'A resident reported an incident.',
      incident_id: incident.id, incidents: incident, created_at: incident.created_at, is_read: isRead,
    }, {
      id: 9, title: 'Earlier incident update', body: 'Earlier details.',
      incident_id: incident.id, incidents: incident, created_at: '2026-11-11T05:58:00Z', is_read: true,
    }] })),
    getUnreadNotificationCount: vi.fn(async () => isRead ? 0 : 1),
    markIncidentNotificationsAsRead: vi.fn(async () => { isRead = true; }),
    getIncidents: vi.fn(async () => ({ data: [incident], total: 1 })),
    onNewNotification: vi.fn(() => () => undefined),
    onIncidentUpdated: vi.fn(() => () => undefined),
  });

  render(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  expect(await screen.findByText('Awaiting assignment')).toBeVisible();
  expect(screen.getByText('Earlier incident update')).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Earlier updates' }));
  expect(screen.getByText('Earlier incident update')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Needs action' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mark as read', exact: true }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark as read', exact: true })).not.toBeInTheDocument());
  expect(screen.getByText('Awaiting assignment')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /^Unread/ }));
  expect(screen.getByText('You’re all caught up.')).toBeVisible();
});

it('shows a routed report receipt as history even while the pending queue projection is stale', async () => {
  const incident = {
    id: 'fire-13', incident_reference: 'INC-2026-00013', status: 'assigned',
    assigned_station_id: 5, assigned_officer_id: 'lead', agency_type: 'bfp', description: 'Smoke report',
  };
  const created_at = '2026-11-22T09:00:00Z';
  Object.assign(window.api, {
    getNotificationsPage: vi.fn(async () => ({ hasMore: false, data: [{
      id: 13, title: 'New report received', body: 'Awaiting agency and station assignment.',
      incident_id: incident.id, incidents: incident, created_at, is_read: false,
    }] })),
    getUnreadNotificationCount: vi.fn(async () => 1),
    getIncidents: vi.fn(async () => ({ data: [{ ...incident, assigned_station_id: null, created_at }], total: 1 })),
    onNewNotification: vi.fn(() => () => undefined),
    onIncidentUpdated: vi.fn(() => () => undefined),
  });
  render(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  expect(await screen.findByText('A resident submitted a report.')).toBeVisible();
  expect(screen.getByText('Responder assigned')).toBeVisible();
  expect(screen.queryByText(/Awaiting assignment/)).not.toBeInTheDocument();
});

it('fetches unread notifications directly from offset 0 and adjusts pagination offset when marked read', async () => {
  const getPage = vi.fn(async ({ offset, unreadOnly }: { offset: number; unreadOnly?: boolean }) => {
    if (!unreadOnly) {
      return {
        hasMore: true,
        unreadCount: 3,
        data: [
          { id: 100, title: 'Status Changed', body: 'Read item.', is_read: true, created_at: '2026-11-22T09:00:00Z', incident_id: 'inc-read', incidents: { id: 'inc-read', status: 'assigned', agency_type: 'pnp', description: 'Read incident' } },
        ],
      };
    }
    if (offset === 0) {
      return {
        hasMore: true,
        unreadCount: 3,
        data: [
          { id: 90, title: 'Response team activity', body: 'First unread.', is_read: false, created_at: '2026-11-22T08:00:00Z', incident_id: 'inc-u1', incidents: { id: 'inc-u1', status: 'assigned', agency_type: 'bfp', description: 'Fire 1' } },
          { id: 89, title: 'Responder message', body: 'Second unread.', is_read: false, created_at: '2026-11-22T07:00:00Z', incident_id: 'inc-u2', incidents: { id: 'inc-u2', status: 'assigned', agency_type: 'bfp', description: 'Fire 2' } },
        ],
      };
    }
    return {
      hasMore: false,
      unreadCount: 2,
      data: [
        { id: 88, title: 'Responder message', body: 'Older unread.', is_read: false, created_at: '2026-11-22T06:00:00Z', incident_id: 'inc-u3', incidents: { id: 'inc-u3', status: 'assigned', agency_type: 'bfp', description: 'Fire 3' } },
      ],
    };
  });
  Object.assign(window.api, {
    getNotificationsPage: getPage,
    getUnreadNotificationCount: vi.fn(async () => 3),
    markIncidentNotificationsAsRead: vi.fn(async () => undefined),
    getIncidents: vi.fn(async () => ({ data: [], total: 0 })),
    onNewNotification: vi.fn(() => () => undefined),
    onIncidentUpdated: vi.fn(() => () => undefined),
  });

  render(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  expect(await screen.findByText('Read item.')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: /^Unread/ }));
  await waitFor(() => expect(getPage).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, unreadOnly: true })));
  expect(await screen.findByText('First unread.')).toBeVisible();
  expect(screen.getByText('Second unread.')).toBeVisible();
  expect(screen.queryByText('Read item.')).not.toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: 'Mark as read', exact: true })[0]);
  await waitFor(() => expect(screen.queryByText('First unread.')).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'Load older updates' }));
  await waitFor(() => expect(getPage).toHaveBeenCalledWith(expect.objectContaining({ offset: 1, unreadOnly: true })));
  expect(await screen.findByText('Older unread.')).toBeVisible();
});
