import { formatAdminLabel } from '../utils/sessionScope';
import { Bell, Check, CheckCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getSessionScope } from '../utils/sessionScope';
import { getIncidentReference } from '../utils/incidentReference';

interface Notification {
  id: number;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
  incident_id?: string;
  incidents?: {
    id: string;
    incident_reference?: string | null;
    reference_year?: number | null;
    reference_number?: number | null;
    agency_type: string;
    description: string;
  };
}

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

export function Notifications() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    loadNotifications();
    loadUnreadCount();

    // Auto-refresh when a new notification arrives via IPC
    const handleNew = () => {
      loadNotifications();
      loadUnreadCount();
    };
    const unsubscribe = window.api.onNewNotification(handleNew);
    window.addEventListener('notifications-read', handleNew);

    // Poll for new notifications every 30 seconds
    const interval = setInterval(() => {
      loadUnreadCount();
    }, 30000);

    return () => {
      clearInterval(interval);
      unsubscribe();
      window.removeEventListener('notifications-read', handleNew);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    loadNotifications();
    loadUnreadCount();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const loadNotifications = async () => {
    setLoading(true);
    try {
      const scope = getSessionScope();
      // Pass userId if available; main process returns ALL notifications when empty (Admin)
      const data = await window.api.getNotificationsByUser(scope.userId || '');
      setNotifications(dedupeNotifications(data));
    } catch (error) {
      console.error('Failed to load notifications:', error);
    } finally {
      setLoading(false);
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

  const handleMarkAsRead = async (notificationId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await window.api.markNotificationAsRead(notificationId, getSessionScope().userId || '');
      setNotifications(prev =>
        prev.map(n => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
      await loadUnreadCount();
      window.dispatchEvent(new Event('notifications-read'));
    } catch (error) {
      console.error('Failed to mark as read:', error);
    }
  };

  const handleMarkAllAsRead = async () => {
    try {
      const scope = getSessionScope();
      if (!scope.userId) return;

      await window.api.markAllNotificationsAsRead(scope.userId);
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
      setUnreadCount(0);
      window.dispatchEvent(new Event('notifications-read'));
    } catch (error) {
      console.error('Failed to mark all as read:', error);
    }
  };

  const handleNotificationClick = async (notification: Notification) => {
    if (!notification.is_read) {
      await handleMarkAsRead(notification.id, { stopPropagation: () => { } } as any);
    }

    if (notification.incident_id) {
      navigate(`/incidents/${notification.incident_id}${notification.title.toLowerCase() === 'resident message' ? '?tab=conversation' : ''}`);
      setIsOpen(false);
    }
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

  const getAgencyColor = (agency?: string) => {
    switch (agency?.toLowerCase()) {
      case 'pnp':
        return 'text-blue-600 dark:text-blue-400';
      case 'bfp':
        return 'text-red-600 dark:text-red-400';
      case 'mdrrmo':
        return 'text-cyan-600 dark:text-cyan-400';
      default:
        return 'text-slate-600 dark:text-slate-400';
    }
  };

  return (
    <div className="relative">
      {/* Bell Icon */}
      <button
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) loadNotifications();
        }}
        className="relative p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
      >
        <Bell size={20} />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center font-bold">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown */}
      {isOpen && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setIsOpen(false)}
          />

          {/* Panel */}
          <div className="absolute right-0 mt-2 w-96 bg-white dark:bg-slate-800 rounded-lg shadow-xl border border-slate-200 dark:border-slate-700 z-50 max-h-[600px] flex flex-col">
            {/* Header */}
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-800 dark:text-white">
                Notifications
              </h3>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <button
                    onClick={handleMarkAllAsRead}
                    className="text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 flex items-center gap-1"
                  >
                    <CheckCheck size={14} />
                    Mark all read
                  </button>
                )}
                <button
                  onClick={() => setIsOpen(false)}
                  className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* List */}
            <div className="overflow-y-auto flex-1">
              {loading ? (
                <div className="p-8 text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                </div>
              ) : notifications.length === 0 ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                  <Bell size={48} className="mx-auto mb-2 opacity-50" />
                  <p>No notifications</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-700">
                  {notifications.map(notification => (
                    <div
                      key={notification.id}
                      onClick={() => handleNotificationClick(notification)}
                      className={`p-4 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors ${!notification.is_read ? 'bg-blue-50 dark:bg-blue-900/10' : ''
                        }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <p className="font-semibold text-slate-800 dark:text-white text-sm">
                              {formatAdminLabel(notification.title)}
                            </p>
                            {!notification.is_read && (
                              <span className="w-2 h-2 bg-blue-600 rounded-full flex-shrink-0"></span>
                            )}
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-300 line-clamp-2">
                            {formatAdminLabel(notification.body)}
                          </p>
                          {notification.incidents ? (
                            <div className="mt-2 flex items-center gap-2">
                              <span className={`text-xs font-medium ${getAgencyColor(notification.incidents.agency_type)}`}>
                                {notification.incidents.agency_type?.toUpperCase()}
                              </span>
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                 {getIncidentReference(notification.incidents)}
                              </span>
                            </div>
                          ) : notification.incident_id ? (
                            <div className="mt-2 flex items-center gap-2">
                              <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                                Incident #{notification.incident_id.slice(0, 8).toUpperCase()}
                              </span>
                            </div>
                          ) : null}
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                            {formatTime(notification.created_at)}
                          </p>
                        </div>
                        {!notification.is_read && (
                          <button
                            onClick={(e) => handleMarkAsRead(notification.id, e)}
                            className="p-1 hover:bg-slate-200 dark:hover:bg-slate-600 rounded flex-shrink-0"
                            title="Mark as read"
                          >
                            <Check size={16} className="text-slate-600 dark:text-slate-300" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
