import { registerAgencies } from '../utils/agencyPresentation';
import {
  BarChart3,
  Building2,
  FileText,
  LayoutDashboard,
  Settings,
  Users,
  BrainCircuit,
  LogOut,
  UserCircle,
  MapPin,
  Shield,
  Bell,
  History,
  Volume2,
  Wrench,
  ChevronDown,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Notifications } from './Notifications';
import CallRinger from './CallRinger';
import TopBar from './TopBar';
import DispatchReviewQueue from './DispatchReviewQueue';
import IncomingStationBackup from './IncomingStationBackup';
import { getSessionScope, isStationScoped } from '../utils/sessionScope';
import ActiveCallBar from './ActiveCallBar';
import { useOptionalCallSession } from '../contexts/CallSessionContext';
import { isConversationNotification } from '../../shared/adminNotifications';
import { advanceNotificationCursor, notificationSoundEnabled } from '../utils/notificationAlerts';

interface LayoutProps {
  onLogout: () => void;
}

function Layout({ onLogout }: LayoutProps) {
  const callSession = useOptionalCallSession();
  const [agenciesReady, setAgenciesReady] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = () => window.api.getAgencies().then(registerAgencies).catch((error) => console.error('Agency directory unavailable:', error)).finally(() => { if (active) setAgenciesReady(true); });
    refresh();
    window.addEventListener('agency-registry-updated', refresh);
    return () => { active = false; window.removeEventListener('agency-registry-updated', refresh); };
  }, []);
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<any>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pendingIncidentCount, setPendingIncidentCount] = useState(0);
  const [pendingResponderCount, setPendingResponderCount] = useState<number>();
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [ringMuted, setRingMuted] = useState<boolean>(
    () => localStorage.getItem('ireport_call_muted') === 'true',
  );
  const [hasIncomingCalls, setHasIncomingCalls] = useState(false);

  useEffect(() => {
    const userStr = localStorage.getItem('ireport_admin_current_user');
    if (userStr) {
      try {
        setUser(JSON.parse(userStr));
      } catch (e) {
        console.error('Failed to parse user', e);
      }
    }
  }, []);

  useEffect(() => {
    if (!showLogoutConfirm) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowLogoutConfirm(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showLogoutConfirm]);

  useEffect(() => {
    // Check if API is available
    if (!window.api) {
      console.error('window.api not available');
      return;
    }

    let cursor: ReturnType<typeof advanceNotificationCursor>['cursor'] | null = null;
    let actor = '';
    let requestId = 0;
    let disposed = false;
    const loadUnread = async () => {
      const scope = getSessionScope();
      const scopeKey = JSON.stringify([scope.userId, scope.role, scope.stationId, scope.agencyId]);
      if (actor !== scopeKey) {
        actor = scopeKey;
        cursor = null;
      }
      const request = ++requestId;
      try {
        const page = await window.api.getNotificationsPage({ userId: scope.userId || '', offset: 0, limit: 20 });
        if (disposed || request !== requestId) return;
        setUnreadCount(page.unreadCount ?? 0);
        const update = advanceNotificationCursor(cursor, page.data);
        cursor = update.cursor;
        const incoming = update.newestUnread;
        if (incoming && notificationSoundEnabled('desktop') && typeof Notification !== 'undefined') {
          try {
            const alert = new Notification(incoming.title, { body: incoming.body, silent: true });
            alert.onclick = () => {
              window.focus();
              const incident = incoming.incident_id;
              const tab = isConversationNotification(incoming) ? '?tab=conversation' : '';
              navigate(incident ? `/incidents/${incident}${tab}` : '/notifications');
              if (actor === scopeKey) {
                void window.api.markNotificationAsRead(incoming.id, scope.userId || '')
                  .then(() => window.dispatchEvent(new Event('notifications-read')))
                  .catch(error => console.error('Failed to mark desktop notification as read', error));
              }
            };
          } catch (error) {
            console.warn('Could not show desktop notification', error);
          }
        }
        if (incoming && notificationSoundEnabled()) await window.api.playNotificationSound();
      } catch (e) {
        console.error('Failed to load unread count', e);
      }
    };
    loadUnread();

    // Listen for real-time notifications from main process push service
    const unNotif = window.api.onNewNotification(() => {
      // Always reload from server — optimistic +1 can desync when
      // the push notification isn't relevant to this user's scope
      loadUnread();
    });

    // Listen for notification read events dispatched by NotificationsPage/dropdown
    const handleRead = () => loadUnread();
    window.addEventListener('notifications-read', handleRead);

    const unIncident = window.api.onIncidentUpdated(loadUnread);
    window.addEventListener('focus', handleRead);
    // Canonical events can arrive independently of mobile push delivery.
    const pollInterval = setInterval(loadUnread, 8000);

    return () => {
      disposed = true;
      unNotif();
      unIncident();
      window.removeEventListener('focus', handleRead);
      window.removeEventListener('notifications-read', handleRead);
      clearInterval(pollInterval);
    };
  }, []);

  // Global call session polling for ringtone
  useEffect(() => {
    if (!window.api?.listCallSessions) return;

    const poll = async () => {
      try {
        const rows = await window.api.listCallSessions({ status: undefined, limit: 200 });
        const incoming = (Array.isArray(rows) ? rows : []).some(
          (s: any) => s.status === 'initiated' || s.status === 'ringing',
        );
        setHasIncomingCalls(incoming);
      } catch {}
    };

    poll();
    const timer = setInterval(poll, 4000);
    return () => clearInterval(timer);
  }, []);

  const toggleRingMute = useCallback(() => {
    setRingMuted((prev) => {
      const next = !prev;
      localStorage.setItem('ireport_call_muted', String(next));
      return next;
    });
  }, []);

  const scope = useMemo(() => getSessionScope(), []);

  useEffect(() => {
    if (!scope.role) return;
    let disposed = false;
    let inFlight = false;
    const refresh = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const result = await window.api.getIncidents({
          workQueue: 'pending',
          pageSize: 1,
          ...(isStationScoped(scope) ? { agency: scope.agencyShortName?.toLowerCase(), stationId: scope.stationId } : {}),
        }) as unknown as { total?: number };
        if (!disposed && typeof result.total === 'number') setPendingIncidentCount(result.total);
      } catch {
        // Keep the last confirmed count until the next refresh.
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const unsubscribe = window.api.onIncidentUpdated(refresh);
    const timer = window.setInterval(refresh, 12000);
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      unsubscribe?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [scope]);

  useEffect(() => {
    if (scope.role !== 'Admin' || !window.api.getPendingResponderCount) return;
    let active = true;
    let inFlight = false;
    const refresh = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const count = await window.api.getPendingResponderCount();
        if (active) setPendingResponderCount(count);
      } catch {
        // Keep the last confirmed count and retry on the next check.
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [scope.role]);

  const performLogout = async () => {
      try { await callSession?.endSession(); } catch (error) { console.error('Could not save call end before logout:', error); }
      console.log('[LOGOUT] ========== LOGOUT INITIATED ==========');
      console.log('[LOGOUT] Current user:', user);
      console.log('[LOGOUT] localStorage auth:', localStorage.getItem('ireport_admin_auth'));

      // Clear backend caches
      try {
        console.log('[LOGOUT] Calling window.api.logout()');
        await window.api.logout?.();
        console.log('[LOGOUT] Backend logout complete');
      } catch (e) {
        console.error('[LOGOUT] Backend logout error:', e);
      }

      // Clear local storage
      console.log('[LOGOUT] Clearing localStorage');
      localStorage.removeItem('ireport_admin_auth');
      localStorage.removeItem('ireport_admin_current_user');
      console.log('[LOGOUT] localStorage cleared');

      // Call parent onLogout to update auth state
      console.log('[LOGOUT] Calling onLogout callback');
      onLogout();

      // Navigate to login page instead of reloading
      console.log('[LOGOUT] Navigating to /login');
      navigate('/login', { replace: true });
  };

  const handleLogout = () => {
    setShowLogoutConfirm(true);
  };

  // Static class lookup avoids Tailwind JIT purging dynamic `bg-${x}-600` strings.
  const AGENCY_THEME_CLASSES: Record<string, { active: string; logo: string }> = {
    PNP: { active: 'bg-blue-600 text-white', logo: 'bg-blue-600' },
    BFP: { active: 'bg-red-600 text-white', logo: 'bg-red-600' },
    MDRRMO: { active: 'bg-orange-600 text-white', logo: 'bg-orange-600' },
  };

  const agencyTheme = AGENCY_THEME_CLASSES[(user?.agencyShortName || user?.agencies?.short_name || '').toUpperCase()] || AGENCY_THEME_CLASSES.PNP;
  const activeClass = agencyTheme.active;
  const logoBgClass = agencyTheme.logo;

  const navigationLink = (to: string, label: string, Icon: LucideIcon, badge?: string, badgeLabel?: string) => {
    const management = new URLSearchParams(location.search).get('mode') === 'manage';
    const active = to.startsWith('/agencies') ? location.pathname === '/agencies' && (to.includes('mode=manage') === management)
      : location.pathname === to || location.pathname.startsWith(`${to}/`);
    return <li key={to}><Link to={to} aria-current={active ? 'page' : undefined}
      className={`flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${active ? activeClass : 'text-slate-300 hover:bg-slate-800'}`}>
      <Icon size={18} className="shrink-0" /><span className="min-w-0">{label}</span>
      {badge && <span className={`ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-bold ${badgeLabel ? 'bg-amber-200 text-amber-950' : 'bg-red-500 text-white'}`} title={badgeLabel}>
        {badgeLabel ? <><span aria-hidden="true">{badge}</span><span className="sr-only">{badgeLabel}</span></> : badge}
      </span>}
    </Link></li>;
  };

  const pendingBadge = pendingResponderCount ? (pendingResponderCount > 99 ? '99+' : String(pendingResponderCount)) : undefined;
  const pendingBadgeLabel = pendingBadge ? `${pendingResponderCount} ${pendingResponderCount === 1 ? 'responder needs' : 'responders need'} assignment` : undefined;

  return (
    <div className="flex h-screen bg-slate-50 dark:bg-slate-950 overflow-hidden">
      {showLogoutConfirm && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100]"
          role="presentation"
          onMouseDown={(event) => event.target === event.currentTarget && setShowLogoutConfirm(false)}
        >
          <div
            className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-sm mx-4 border border-slate-100 dark:border-slate-700"
            role="dialog"
            aria-modal="true"
            aria-labelledby="logout-confirm-title"
          >
            <div className="p-6">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center">
                  <LogOut className="w-5 h-5 text-red-600 dark:text-red-300" />
                </div>
                <div>
                  <h2 id="logout-confirm-title" className="text-lg font-semibold text-slate-900 dark:text-white">Logout?</h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">You will need to sign in again to continue.</p>
                </div>
              </div>
              <div className="flex gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setShowLogoutConfirm(false)}
                  className="flex-1 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowLogoutConfirm(false);
                    performLogout();
                  }}
                  className="flex-1 px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors"
                >
                  Logout
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Sidebar */}
      <aside className="w-56 shrink-0 min-h-0 bg-slate-900 dark:bg-slate-900 text-white flex flex-col 2xl:w-64">
        {/* Logo */}
        <div className="p-4 border-b border-slate-700">
          <div className="flex items-center gap-3 mb-1">
            <div className={`w-8 h-8 ${logoBgClass} rounded-lg flex items-center justify-center transition-colors duration-300`}>
              <Shield size={18} className="text-white" />
            </div>
            <h1 className="text-lg font-bold">{user?.role === 'Admin' ? 'iReport Control Center' : 'iReport Stations'}</h1>
          </div>
          <p className="text-xs text-slate-400">{user?.role === 'Admin' ? 'Admin · Camarines Norte LGU' : 'Camarines Norte LGU'}</p>
        </div>

        {/* User Profile Summary (Sidebar) */}
        {user && user.role !== 'Admin' && (
          <div className="px-4 py-3 bg-slate-800/50 border-b border-slate-700">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center">
                <UserCircle size={20} className="text-slate-400" />
              </div>
              <div className="overflow-hidden">
                <p className="text-sm font-medium truncate">{user.display_name || user.email}</p>
                <p className="text-xs text-slate-400 truncate">{user.role}</p>
              </div>
            </div>
            {(user.agencyShortName || user.agencies?.short_name) && (
              <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
                <Shield size={10} />
                <span>{user.agencyShortName || user.agencies?.short_name}</span>
                {user.stationName && (
                  <>
                    <span className="text-slate-600">•</span>
                    <span className="truncate">{user.stationName}</span>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Keep daily work separate from configuration and maintenance. */}
        <nav aria-label="Dispatch navigation" className="flex-1 min-h-0 overflow-y-auto p-3 2xl:p-4">
          <ul className="space-y-1">
            {navigationLink('/dashboard', 'Dashboard', LayoutDashboard)}
            {navigationLink('/incidents', 'Incidents', FileText, pendingIncidentCount ? (pendingIncidentCount > 99 ? '99+' : String(pendingIncidentCount)) : undefined, `${pendingIncidentCount} pending ${pendingIncidentCount === 1 ? 'incident' : 'incidents'}`)}
            {navigationLink('/notifications', 'Notifications', Bell, unreadCount > 0 ? (unreadCount > 99 ? '99+' : String(unreadCount)) : undefined)}
            {navigationLink('/agencies', 'Stations & Resources', Building2)}
          </ul>
          <div className="mt-5 border-t border-slate-700 pt-3">
            <p className="px-3 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Records</p>
            <ul>{navigationLink('/reports', 'Records & Reports', BarChart3)}</ul>
          </div>
          <details className="group mt-3" open={location.pathname === '/users' || location.pathname === '/logs' || (location.pathname === '/agencies' && location.search.includes('mode=manage'))}>
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
              <span className="mr-auto">Management</span>
              {pendingBadge && <span title={pendingBadgeLabel} className="rounded-full bg-amber-200 px-1.5 py-0.5 text-[10px] font-bold text-amber-950 group-open:hidden"><span aria-hidden="true">{pendingBadge}</span><span className="sr-only">{pendingBadgeLabel}</span></span>}
              <ChevronDown size={14} />
            </summary>
            <ul className="mt-1 space-y-1 border-l border-slate-700 pl-2">
              {navigationLink('/users', 'Accounts & Personnel', Users, pendingBadge, pendingBadgeLabel)}
              {navigationLink('/agencies?mode=manage', 'Agency & Station Setup', Settings)}
              {user?.role === 'Admin' && navigationLink('/logs', 'Activity Logs', History)}
            </ul>
          </details>
          {user?.role === 'Admin' && <details className="mt-2" open={location.pathname === '/maintenance' || location.pathname === '/ai-analysis'}>
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between rounded-lg px-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Maintenance <ChevronDown size={14} /></summary>
            <ul className="mt-1 space-y-1 border-l border-slate-700 pl-2">
              {navigationLink('/maintenance', 'System & Account Tools', Wrench)}
              {navigationLink('/ai-analysis', 'AI Review', BrainCircuit)}
            </ul>
          </details>}
          <ul className="mt-4 border-t border-slate-700 pt-3">
            {navigationLink('/settings', 'Settings', Settings)}
          </ul>
        </nav>

        {/* Logout */}
        <div className="px-4 pb-2">
          <button
            onClick={handleLogout}
            className="flex items-center gap-3 px-4 py-3 rounded-lg text-red-400 hover:bg-slate-800 hover:text-red-300 transition-colors w-full"
          >
            <LogOut size={20} />
            <span>Logout</span>
          </button>
        </div>

      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
        <TopBar user={user} onLogoutClick={handleLogout} unreadCount={unreadCount} />
        <ActiveCallBar />
        {/* Page Content */}
        <div id="main-content" tabIndex={-1} className="flex-1 min-h-0 overflow-x-hidden overflow-y-auto relative">
          <CallRinger
            active={hasIncomingCalls}
            muted={ringMuted}
            onUnmute={toggleRingMute}
          />
          {isStationScoped(scope) && <IncomingStationBackup key={scope.userId} stationName={scope.stationName} />}
          <DispatchReviewQueue actorId={user?.id} />
          {agenciesReady ? <Outlet context={pendingResponderCount} /> : <p role="status" className="p-6 text-sm text-slate-500 dark:text-slate-400">Loading agency directory…</p>}
        </div>
      </main>
    </div>
  );
}

export default Layout;
