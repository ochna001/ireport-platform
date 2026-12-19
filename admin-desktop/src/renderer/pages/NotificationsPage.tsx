import { getIncidentStatus } from '../utils/incidentStatus';
import { formatAdminLabel } from '../utils/sessionScope';
import { AlertCircle, ArrowUpRight, Bell, Check, CheckCheck, ChevronDown, Inbox, MessageSquare, RefreshCw, Search, X } from 'lucide-react';
import { useDeferredValue, useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { getAgencyPresentation } from '../utils/agencyPresentation';
import { getSessionScope } from '../utils/sessionScope';
import { getIncidentReference } from '../utils/incidentReference';
import {
  createUnassignedIncidentActivity,
  rephraseNotificationForAdmin,
  isConversationNotification,
} from '../../shared/adminNotifications';

interface Notification {
  id: number;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
  incident_id?: string;
  recipient_id?: string;
  requires_attention?: boolean;
  incidents?: {
    id: string;
    incident_reference?: string | null;
    reference_year?: number | null;
    reference_number?: number | null;
    status?: string;
    assigned_station_id?: number | null;
    assigned_officer_id?: string | null;
    assigned_officer_ids?: string[] | null;
    agency_type: string;
    description: string;
    location_address?: string | null;
  };
}

interface IncidentGroup {
  incident_id: string | null;
  agency_type?: string;
  incident_reference?: string;
  notifications: Notification[];
  latestAt: string;
  unreadCount: number;
}

interface UnassignedIncident {
  id: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  description?: string | null;
  location_address?: string | null;
  created_at: string;
  agency_type?: string | null;
  assigned_station_id?: number | null;
}

const pendingIntakeStatuses = ['pending', 'received', 'ai_routing'];
const waitingForAssignment = 'Awaiting agency and station assignment.';

function notificationBody(notification: Notification, awaitingAssignment: boolean): string {
  if (isConversationNotification(notification) && notification.body === 'Open the incident conversation to view the new message.') return '';
  if (notification.title === 'New report received' && notification.body === waitingForAssignment) {
    return awaitingAssignment ? notification.incidents?.description || waitingForAssignment : 'A resident submitted a report.';
  }
  return notification.body;
}

// ---------------------------------------------------------------------------
// Notification filtering & rephrasing for admin context
// ---------------------------------------------------------------------------

function dedupeNotifications(items: Notification[]): Notification[] {
  const sorted = [...items].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  const seen = new Set<string>();
  const result: Notification[] = [];

  for (const n of sorted) {
    const key = String(n.id);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(n);
  }

  return result;
}

export default function NotificationsPage() {
  const PAGE_SIZE = 50;
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const loadedCount = useRef(PAGE_SIZE);
  const feedRequest = useRef(0);
  const feedLoading = useRef(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'attention' | 'unread'>('all');
  const unreadOnly = filter === 'unread';
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState('');
  const [markingAll, setMarkingAll] = useState(false);
  const [unassignedIncidents, setUnassignedIncidents] = useState<UnassignedIncident[]>([]);
  const deferredSearch = useDeferredValue(searchQuery.trim());
  const navigate = useNavigate();

  const loadNotifications = async (append = false, quiet = false, force = false) => {
    if ((append || (quiet && !force)) && feedLoading.current) return;
    const request = ++feedRequest.current;
    feedLoading.current = true;
    if (!quiet) append ? setLoadingMore(true) : setLoading(true);
    try {
      const scope = getSessionScope();
      let result = typeof window.api.getNotificationsPage === 'function'
        ? await window.api.getNotificationsPage({
            userId: scope.userId || '',
            offset: append ? nextOffset : 0,
            limit: PAGE_SIZE,
            search: deferredSearch || undefined,
            unreadOnly,
          })
        : {
            data: (await window.api.getNotificationsByUser(scope.userId || ''))
              .filter(item => !unreadOnly || !item.is_read),
            hasMore: false,
          };
      if (quiet) {
        while (result.hasMore && result.data.length < loadedCount.current) {
          const page = await window.api.getNotificationsPage({
            userId: scope.userId || '',
            offset: result.data.length,
            limit: PAGE_SIZE,
            search: deferredSearch || undefined,
            unreadOnly,
          });
          result = { ...result, data: [...result.data, ...page.data], hasMore: page.hasMore };
          if (!page.data.length) break;
        }
      }
      if (request !== feedRequest.current) return;
      loadedCount.current = append ? loadedCount.current + result.data.length : result.data.length;
      if (typeof result.unreadCount === 'number') setUnreadCount(result.unreadCount);
      setLoadError('');
      const adminRelevant = result.data.map(rephraseNotificationForAdmin);
      setNotifications(previous => dedupeNotifications(append ? [...previous, ...adminRelevant] : adminRelevant));
      setHasMore(result.hasMore);
      setNextOffset(previous => append ? previous + result.data.length : result.data.length);
    } catch (error) {
      if (request !== feedRequest.current) return;
      console.error('Failed to load notifications:', error);
      setLoadError('Updates could not be loaded. Use Refresh to try again.');
    } finally {
      if (request === feedRequest.current) {
        feedLoading.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  const loadUnassignedIncidents = async () => {
    try {
      const scope = getSessionScope();
      if (scope.role !== 'Admin') {
        setUnassignedIncidents([]);
        return;
      }

      // Agent K receipts begin in `ai_routing`; legacy/direct reports begin in
      // `pending`. Both are unassigned work waiting for the central Admin.
      const fetchAll = async (status: string): Promise<UnassignedIncident[]> => {
        const items: UnassignedIncident[] = [];
        for (let page = 1; ; page++) {
          const response: any = await window.api.getIncidents({ status, page, pageSize: 100,
            sortBy: 'created_at', sortDirection: 'desc' });
          const batch = Array.isArray(response) ? response : response?.data || [];
          items.push(...batch);
          if (Array.isArray(response) || batch.length < 100 || (response.total != null && items.length >= response.total)) break;
        }
        return items;
      };
      const batches = await Promise.all(pendingIntakeStatuses.map(fetchAll));
      const incidents = Array.from(new Map(batches.flat().map(incident => [incident.id, incident])).values());
      setUnassignedIncidents(incidents.filter((incident: UnassignedIncident) => !incident.assigned_station_id));
    } catch (error) {
      console.error('Failed to load unassigned incidents:', error);
    }
  };

  const loadUnreadCount = async () => {
    try {
      const scope = getSessionScope();
      const count = await window.api.getUnreadNotificationCount(scope.userId || '');
      setUnreadCount(count);
    } catch (error) {
      console.error('Failed to load unread count:', error);
    }
  };

  useEffect(() => {
    setNextOffset(0);
    loadedCount.current = PAGE_SIZE;
    void loadNotifications(false, unreadOnly && unreadCount === 0 && !deferredSearch, true);
    loadUnreadCount();
    loadUnassignedIncidents();

    const unsubscribe = window.api.onNewNotification(() => {
      loadNotifications(false, true);
      loadUnreadCount();
      loadUnassignedIncidents();
    });

    const unsubscribeIncident = window.api.onIncidentUpdated(() => {
      loadNotifications(false, true);
      loadUnreadCount();
      loadUnassignedIncidents();
    });
    // Agent K inserts do not emit Admin's local IPC event. Refresh only the
    // unassigned incident projection in the background; reloading the full
    // notification feed here would repeatedly show the page loading state.
    const poll = window.setInterval(() => {
      loadUnassignedIncidents();
      loadNotifications(false, true);
      loadUnreadCount();
    }, 30000);

    return () => {
      unsubscribe();
      unsubscribeIncident();
      window.clearInterval(poll);
    };
  }, [deferredSearch, unreadOnly]);

  // Group notifications by incident_id, sort groups by most recent
  const groups = useMemo<IncidentGroup[]>(() => {
    const map = new Map<string, IncidentGroup>();

    // Keep unassigned work visible even when its receipt is outside the loaded feed pages.
    const receipts = new Set(notifications.filter(item => item.title === 'New report received').map(item => item.incident_id));
    const query = deferredSearch.toLowerCase();
    const unassignedActivity = unassignedIncidents
      .filter(incident => !receipts.has(incident.id) && (!query || [
        getIncidentReference(incident), incident.description, incident.location_address, 'New report received',
      ].some(value => value?.toLowerCase().includes(query))))
      .map((incident, index) => createUnassignedIncidentActivity(incident, -(index + 1)));

    for (const n of [...notifications, ...unassignedActivity]) {
      const key = n.incident_id || `standalone-${n.id}`;
      if (!map.has(key)) {
        map.set(key, {
          incident_id: n.incident_id || null,
          agency_type: n.incidents?.agency_type,
          incident_reference: n.incidents ? getIncidentReference(n.incidents) : undefined,
          notifications: [],
          latestAt: n.created_at,
          unreadCount: 0,
        });
      }
      const group = map.get(key)!;
      group.notifications.push(n);
      if (n.created_at > group.latestAt) group.latestAt = n.created_at;
      if (!n.is_read) group.unreadCount++;
      if (n.incidents?.agency_type && !group.agency_type) {
        group.agency_type = n.incidents.agency_type;
      }
    }

    // Sort each group's notifications newest-first for display
    for (const group of map.values()) {
      group.notifications.sort((a, b) => b.created_at.localeCompare(a.created_at));
    }

    // Sort groups by most recent notification descending
    return Array.from(map.values()).sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  }, [notifications, unassignedIncidents, deferredSearch]);

  const unassignedIds = new Set(unassignedIncidents.map(incident => incident.id));
  const inbox = groups.map(group => {
    const incident = group.notifications.find(item => item.incidents?.status)?.incidents ?? group.notifications[0].incidents;
    const status = incident?.status;
    const terminal = ['resolved', 'closed', 'cancelled', 'rejected'].includes(status || '');
    const awaitingAssignment = Boolean(
      group.notifications.some(item => item.title === 'New report received') &&
      (status ? pendingIntakeStatuses.includes(status) && !incident?.assigned_station_id
        : group.incident_id && unassignedIds.has(group.incident_id)),
    );
    const needsAction = !terminal && (awaitingAssignment || group.notifications.some(item => item.requires_attention));
    return { group, incident, needsAction, awaitingAssignment };
  });
  const visibleInbox = inbox.filter(({ group, needsAction }) =>
    filter === 'all' || (filter === 'attention' ? needsAction : group.unreadCount > 0),
  );

  const toggleHistory = (key: string) => {
    setExpandedGroups(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleMarkAsRead = async (notificationId: number) => {
    setActionError('');
    try {
      const wasUnread = notifications.some(n => n.id === notificationId && !n.is_read);
      await window.api.markNotificationAsRead(notificationId, getSessionScope().userId || '');
      setNotifications(prev =>
        prev.map(n => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
      if (unreadOnly && wasUnread) {
        setNextOffset(prev => Math.max(0, prev - 1));
        loadedCount.current = Math.max(0, loadedCount.current - 1);
      }
      await loadUnreadCount();
      // Notify Layout to refresh its badge immediately
      window.dispatchEvent(new Event('notifications-read'));
    } catch (error) {
      console.error('Failed to mark as read:', error);
      setActionError('Could not mark the update as read. Try again.');
    }
  };

  const handleMarkGroupRead = async (group: IncidentGroup) => {
    setActionError('');
    const unread = group.notifications.filter(n => !n.is_read && n.id > 0);
    if (!group.incident_id && !unread.length) return;
    try {
      const userId = getSessionScope().userId || '';
      if (group.incident_id) {
        await window.api.markIncidentNotificationsAsRead(group.incident_id, userId);
      } else {
        await Promise.all(unread.map(n => window.api.markNotificationAsRead(n.id, userId)));
      }
      const readIds = new Set(unread.map(n => n.id));
      setNotifications(previous => previous.map(n => readIds.has(n.id) ? { ...n, is_read: true } : n));
      if (unreadOnly && readIds.size) {
        setNextOffset(previous => Math.max(0, previous - readIds.size));
        loadedCount.current = Math.max(0, loadedCount.current - readIds.size);
      }
      await loadUnreadCount();
      window.dispatchEvent(new Event('notifications-read'));
    } catch (error) {
      console.error('Failed to mark thread as read:', error);
      setActionError('Could not mark the incident’s updates as read. Try again.');
    }
  };

  const handleOpenIncident = async (group: IncidentGroup) => {
    if (!group.incident_id) return;
    await handleMarkGroupRead(group);
    const tab = isConversationNotification(group.notifications[0]) ? '?tab=conversation' : '';
    navigate(`/incidents/${group.incident_id}${tab}`);
  };

  const handleMarkAllAsRead = async () => {
    setActionError('');
    setMarkingAll(true);
    try {
      const scope = getSessionScope();
      await window.api.markAllNotificationsAsRead(scope.userId || '');
      // Reload from DB to ensure visual state matches server
      await Promise.all([loadNotifications(), loadUnreadCount()]);
      window.dispatchEvent(new Event('notifications-read'));
    } catch (error) {
      console.error('Failed to mark all as read:', error);
      setActionError('Could not mark all updates as read. Try again.');
    } finally {
      setMarkingAll(false);
    }
  };

  const handleNotificationClick = async (notification: Notification) => {
    if (!notification.is_read && notification.id > 0) await handleMarkAsRead(notification.id);
    if (notification.incident_id) navigate(`/incidents/${notification.incident_id}${isConversationNotification(notification) ? '?tab=conversation' : ''}`);
  };

  const formatTime = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  const actionButton = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
  const quietButton = actionButton + ' text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800';
  const emptyMessage = deferredSearch
    ? 'No notifications match your search.'
    : filter === 'attention'
      ? 'No incidents need action here.'
      : filter === 'unread'
        ? hasMore && unreadCount > 0 ? 'Load older updates to see more unread notifications.' : 'You’re all caught up.'
        : 'No notifications yet.';

  return (
    <div className="min-h-full min-w-0 bg-slate-50 px-4 py-6 text-slate-950 dark:bg-slate-950 dark:text-white sm:px-8 sm:py-8">
      <div className="mx-auto max-w-5xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-bold tracking-tight">Notifications</h1>
          <button type="button" onClick={() => void handleMarkAllAsRead()} disabled={unreadCount === 0 || markingAll}
            className={quietButton + ' border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'}>
            <CheckCheck size={17} aria-hidden="true" />
            {markingAll ? 'Marking as read…' : 'Mark all as read'}
          </button>
        </header>

        {(loadError || actionError) && (
          <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
            {actionError || loadError}
          </p>
        )}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800 sm:px-4">
            <div role="group" aria-label="Filter notifications" className="flex flex-wrap gap-1">
              {([{ id: 'all', label: 'All' }, { id: 'attention', label: 'Needs action' }, { id: 'unread', label: 'Unread' }] as const).map(option => (
                <button key={option.id} type="button" aria-pressed={filter === option.id}
                  onClick={() => setFilter(option.id)}
                  className={actionButton + (filter === option.id
                    ? ' bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                    : ' text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800')}>
                  {option.label}
                  {option.id === 'unread' && unreadCount > 0 && (
                    <span aria-label={unreadCount + ' unread updates'} className="rounded-full bg-blue-100 px-1.5 text-xs font-semibold tabular-nums text-blue-800 dark:bg-blue-900 dark:text-blue-100">
                      {unreadCount}
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div className="flex min-w-0 flex-1 basis-full items-center justify-end gap-1 sm:basis-auto">
              <div className="relative w-full min-w-[9rem] sm:max-w-64">
                <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden="true" />
                <label htmlFor="notification-search" className="sr-only">Search notifications</label>
                <input id="notification-search" type="search" value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)} placeholder="Search notifications"
                  className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-950 [&::-webkit-search-cancel-button]:hidden" />
                {searchQuery && (
                  <button type="button" aria-label="Clear search" onClick={() => setSearchQuery('')}
                    className={quietButton + ' absolute right-0 top-0 px-2'}>
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              <button type="button" aria-label="Refresh notifications" title="Refresh notifications" disabled={loading}
                onClick={() => { void loadNotifications(); void loadUnassignedIncidents(); void loadUnreadCount(); }}
                className={quietButton + ' shrink-0'}>
                <RefreshCw size={17} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div aria-busy={loading}>
            {loading ? <p role="status" className="px-6 py-14 text-center text-sm text-slate-600 dark:text-slate-300">Loading notifications…</p>
              : visibleInbox.length ? (
                <ul aria-label="Notifications" className="divide-y divide-slate-200 dark:divide-slate-800">
                  {visibleInbox.map(({ group, incident, needsAction, awaitingAssignment }) => {
                    const latest = group.notifications[0];
                    const key = group.incident_id || 'standalone-' + latest.id;
                    const expanded = expandedGroups.has(key);
                    const conversation = isConversationNotification(latest);
                    const unread = group.unreadCount > 0;
                    const body = notificationBody(latest, awaitingAssignment);
                    const status = incident?.status && !awaitingAssignment ? getIncidentStatus(incident.status, incident).label : '';
                    const agency = group.agency_type && group.agency_type !== 'unknown' ? getAgencyPresentation(group.agency_type).shortLabel : '';
                    const reference = group.incident_reference || (group.incident_id ? '#' + group.incident_id.slice(0, 8).toUpperCase() : '');
                    const Icon = conversation ? MessageSquare : needsAction ? AlertCircle : Bell;

                    return (
                      <li key={key} className={unread ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''}>
                        <article aria-labelledby={key + '-title'} className="px-4 py-4 sm:px-5">
                          <div className="flex items-start gap-3">
                            <span className={'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ' + (needsAction
                              ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                              : unread ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>
                              <Icon size={17} aria-hidden="true" />
                            </span>
                            <div className="min-w-0 flex-1 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-x-3">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                  <h2 id={key + '-title'} className={'break-words text-[15px] leading-6 ' + (unread ? 'font-bold' : 'font-semibold')}>{formatAdminLabel(latest.title)}</h2>
                                  {needsAction && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">{awaitingAssignment ? 'Awaiting assignment' : 'Needs action'}</span>}
                                  {unread && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-200">{group.unreadCount === 1 ? 'Unread' : group.unreadCount + ' unread'}</span>}
                                </div>
                                {body && <p className="mt-0.5 break-words text-sm leading-5 text-slate-700 dark:text-slate-200">{formatAdminLabel(body)}</p>}
                                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                                  {reference && <span className="font-semibold">{reference}</span>}
                                  {[agency, status].filter(Boolean).map((item, index) => <span key={index}>{item}</span>)}
                                  <time dateTime={latest.created_at} title={new Date(latest.created_at).toLocaleString()}>{formatTime(latest.created_at)}</time>
                                </p>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center gap-x-1 lg:mt-0 lg:justify-end lg:self-center">
                                {group.incident_id && <button type="button" onClick={() => void handleOpenIncident(group)}
                                  className={actionButton + ' -ml-2 px-2 text-blue-800 hover:bg-blue-100 dark:text-blue-200 dark:hover:bg-blue-950'}>
                                  {conversation ? 'Open conversation' : 'Open incident'} <ArrowUpRight size={15} aria-hidden="true" />
                                </button>}
                                {unread && <button type="button" className={quietButton} onClick={() => void handleMarkGroupRead(group)}>
                                  <Check size={15} aria-hidden="true" /> Mark as read
                                </button>}
                                {group.notifications.length > 1 && <button type="button" className={quietButton} aria-expanded={expanded}
                                  aria-controls={key + '-history'} onClick={() => toggleHistory(key)}>
                                  {expanded ? 'Hide earlier updates' : 'Earlier updates'} <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} aria-hidden="true" />
                                </button>}
                              </div>
                              {group.notifications.length > 1 && <ul id={key + '-history'} hidden={!expanded}
                                className="mt-3 space-y-3 border-l border-slate-200 pl-4 dark:border-slate-700 lg:col-span-2">
                                {group.notifications.slice(1).map(notification => (
                                  <li key={notification.id} className="text-sm">
                                    <div className="flex flex-wrap items-baseline gap-x-2">
                                      <span className="font-medium">{formatAdminLabel(notification.title)}</span>
                                      <time className="text-xs text-slate-600 dark:text-slate-300" dateTime={notification.created_at}
                                        title={new Date(notification.created_at).toLocaleString()}>{formatTime(notification.created_at)}</time>
                                      {!notification.is_read && <span className="text-xs font-semibold text-blue-800 dark:text-blue-200">Unread</span>}
                                    </div>
                                    <p className="mt-0.5 break-words text-slate-700 dark:text-slate-300">{formatAdminLabel(notificationBody(notification, awaitingAssignment))}</p>
                                    {notification.incident_id && isConversationNotification(notification) && (
                                      <button type="button" className={actionButton + ' -ml-2 px-2 text-blue-800 hover:bg-blue-100 dark:text-blue-200 dark:hover:bg-blue-950'}
                                        onClick={() => void handleNotificationClick(notification)}>Open conversation <ArrowUpRight size={14} aria-hidden="true" /></button>
                                    )}
                                  </li>
                                ))}
                              </ul>}
                            </div>
                          </div>
                        </article>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
                  <Inbox size={23} className="text-slate-500" aria-hidden="true" />
                  <p role="status" className="text-sm font-medium text-slate-700 dark:text-slate-200">{emptyMessage}</p>
                </div>
              )}
          </div>
          {!loading && (hasMore || loadingMore) && (
            <div className="flex justify-center border-t border-slate-200 px-4 py-2 dark:border-slate-800">
              <button type="button" onClick={() => void loadNotifications(true)} disabled={loadingMore} className={quietButton}>
                {loadingMore ? 'Loading older updates…' : 'Load older updates'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
