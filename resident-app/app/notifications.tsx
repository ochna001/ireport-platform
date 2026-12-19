import { formatAdminLabel } from '../lib/adminDisplayName';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
    ActivityIndicator,
    FlatList,
    Platform,
    RefreshControl,
    SafeAreaView,
    StatusBar,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { useAuth } from '../contexts/AuthProvider';
import { getCachedJson, setCachedJson } from '../lib/cache';
import { updateBadgeCount } from '../lib/notifications';
import { getMyNotifications, markMyNotificationsRead, type NotificationCursor } from '../lib/mobileNotificationFeed';
import { supabase } from '../lib/supabase';
import { getIncidentReference } from '../lib/incidentReference';
import { filterResidentNotifications } from '../lib/residentNotifications';
import { getResidentStatusPresentation } from '../lib/residentReportPresentation';

interface Notification {
  id: number;
  incident_id: string | number | null;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
  incidents?: { incident_reference?: string | null; reference_year?: number | null; reference_number?: number | null } | null;
}

export default function NotificationsScreen() {
  const router = useRouter();
  const { session } = useAuth();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const cursorRef = React.useRef<NotificationCursor | undefined>(undefined);
  const requestRef = React.useRef<Promise<void> | null>(null);
  const accountRef = React.useRef(session?.user?.id);
  accountRef.current = session?.user?.id;
  useEffect(() => {
    setNotifications([]); setTotalCount(null); setUnreadCount(0); setHasMore(true);
    cursorRef.current = undefined;
  }, [session?.user?.id]);

  const fetchNotifications = async (loadMore = false) => {
    if (requestRef.current) return requestRef.current;

    const userId = session?.user?.id;
    if (!userId) {
      setNotifications([]);
      setTotalCount(0);
      setLoading(false);
      return;
    }
    if (loadMore && (!hasMore || notifications.length === 0)) return;

    if (loadMore) setLoadingMore(true);

    const request = (async () => {
    try {
      const cacheKey = `notifications:${userId}`;
      if (!loadMore) {
        const cached = await getCachedJson<Notification[]>(cacheKey, 30_000);
        if (cached && accountRef.current === userId) {
          const visibleCached = filterResidentNotifications(cached);
          setNotifications(visibleCached);
          setHasMore(cached.length >= 8);

          setLoading(false);
        }
      }

      const page = await getMyNotifications(loadMore ? cursorRef.current : undefined, loadMore ? 8 : Math.min(100, Math.max(8, notifications.length)));
      if (accountRef.current !== userId) return;
      const mergedNotifications = loadMore
        ? [...notifications, ...page.data].filter((item, index, rows) => rows.findIndex(n => n.id === item.id) === index)
        : page.data;
      const nextNotifications = filterResidentNotifications(mergedNotifications);
      setNotifications(nextNotifications);
      setTotalCount(page.total);
      setUnreadCount(page.unreadCount);
      setHasMore(page.hasMore);
      cursorRef.current = page.nextBeforeAt && page.nextBeforeId !== null
        ? { at: page.nextBeforeAt, id: page.nextBeforeId } : undefined;
      setLoadError(null);
      if (!loadMore) await setCachedJson(cacheKey, nextNotifications);
      await updateBadgeCount(page.unreadCount);
    } catch (error) {
      if (accountRef.current === userId) setLoadError('Could not refresh notifications. Pull down to retry.');
    } finally {
      if (accountRef.current === userId) { setLoading(false); setRefreshing(false); setLoadingMore(false); }
    }
    })();

    requestRef.current = request;
    try {
      await request;
    } finally {
      requestRef.current = null;
    }
  };

  const fetchRef = React.useRef(fetchNotifications);
  fetchRef.current = fetchNotifications;

  useFocusEffect(
    useCallback(() => {
      void (async () => { if (requestRef.current) await requestRef.current; await fetchRef.current(); })();
      const timer = setInterval(() => void fetchRef.current(), 30_000);
      return () => clearInterval(timer);
    }, [session?.user?.id])
  );

  // Real-time subscription for new notifications
  useEffect(() => {
    if (!session?.user?.id) return;

    const subscription = supabase
      .channel(`notifications:${session.user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${session.user.id}`,
        },
        (payload) => {

          // Refresh notifications when changes occur
          void fetchRef.current();
        }
      )
      .subscribe();

    return () => {
      subscription.unsubscribe();
    };
  }, [session?.user?.id]);

  const handleRefresh = () => {
    setRefreshing(true);
    setHasMore(true);
    fetchNotifications();
  };

  const formatReportId = (incidentId: string | number, incident?: Notification['incidents']) => {
    if (incident) return getIncidentReference({ id: String(incidentId), ...incident });
    const value = String(incidentId);
    return value.length > 12 ? `#${value.slice(0, 8).toUpperCase()}` : value;
  };

  const markAsRead = async (id: number) => {
    try {
      setUnreadCount(await markMyNotificationsRead(id));
      const updated = notifications.map(n => n.id === id ? { ...n, is_read: true } : n);
      setNotifications(updated);
      if (session?.user?.id) await setCachedJson(`notifications:${session.user.id}`, updated);
    } catch { setLoadError('Could not mark this notification as read. Please retry.'); }
  };
  const markAllAsRead = async () => {
    try {
      setUnreadCount(await markMyNotificationsRead());
      const updated = notifications.map(n => ({ ...n, is_read: true }));
      setNotifications(updated);
      if (session?.user?.id) await setCachedJson(`notifications:${session.user.id}`, updated);
    } catch { setLoadError('Could not mark notifications as read. Please retry.'); }
  };

  const handlePress = (notification: Notification) => {
    if (!notification.is_read) {
      markAsRead(notification.id);
    }
    
    if (notification.incident_id) {
        // Navigate to incident details - assuming route expects ID as query param or similar
        // Using push to incident-details.tsx (which might need adjustment depending on your routing)
        if (['dispatcher message', 'responder message'].includes(notification.title.toLowerCase())) {
          router.push({ pathname: '/incident-conversation', params: { incidentId: notification.incident_id } });
        } else {
          router.push({ pathname: '/incident-details', params: { id: notification.incident_id } });
        }
    }
  };

  const renderItem = ({ item }: { item: Notification }) => (
    <TouchableOpacity 
      style={[styles.card, !item.is_read && styles.unreadCard]} 
      onPress={() => handlePress(item)}
      activeOpacity={0.7}
    >
      <View style={styles.iconContainer}>
        <View style={[styles.iconCircle, { backgroundColor: `${getStatusMeta(item.title, item.body).color}18` }]}>
        <Ionicons 
          name={getIconName(item.title)} 
          size={20}
          color={getStatusMeta(item.title, item.body).color}
        />
        </View>
      </View>
      <View style={styles.contentContainer}>
        <View style={styles.headerRow}>
            <Text style={styles.title} numberOfLines={1}>{formatAdminLabel(item.title)}</Text>
            {!item.is_read && <View style={styles.dot} />}
        </View>
        <Text style={styles.body} numberOfLines={2}>{formatAdminLabel(item.body)}</Text>
        <View style={styles.metaRow}>
          <Text style={[styles.statusChip, { color: getStatusMeta(item.title, item.body).color, backgroundColor: `${getStatusMeta(item.title, item.body).color}18` }]}>
            {getStatusMeta(item.title, item.body).label}
          </Text>
          {item.incident_id && <Text style={styles.incidentLabel}>Report {formatReportId(item.incident_id, item.incidents)}</Text>}
          <Text style={styles.time}>{formatTime(item.created_at)}</Text>
        </View>
      </View>
      {item.incident_id && <Ionicons name="chevron-forward" size={18} color="#9AA9A5" />}
    </TouchableOpacity>
  );

  const getIconName = (title: string) => {
    if (title.includes('Assigned')) return 'person-add';
    if (title.includes('In Progress')) return 'bicycle'; // or car-sport
    if (title.includes('Resolved')) return 'checkmark-circle';
    if (title.includes('Closed')) return 'document-lock';
    return 'notifications';
  };

  const getStatusMeta = (title: string, body: string) => {
    const value = `${title} ${body}`.toLowerCase();
    const status = value.includes('cancel') ? 'cancelled' : value.includes('reject') ? 'rejected'
      : value.includes('closed') ? 'closed' : value.includes('resolved') ? 'resolved'
        : value.includes('scene') ? 'responding' : value.includes('progress') ? 'in_progress'
          : value.includes('assigned') ? 'assigned' : value.includes('pending') ? 'pending' : null;
    if (status) {
      const label = getResidentStatusPresentation(status).label;
      const color = status === 'resolved' ? '#15803D' : status === 'assigned' ? '#2563EB'
        : status === 'in_progress' || status === 'responding' ? '#C2410C'
          : status === 'rejected' || status === 'cancelled' ? '#B91C1C' : '#B45309';
      return { label, color };
    }
    return { label: 'Update', color: '#4A5F5C' };
  };

  const formatTime = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    return date.toLocaleDateString();
  };

  return (
    <SafeAreaView style={styles.container}>
      {loadError && <Text accessibilityRole="alert" style={{ color: '#B91C1C', padding: 12 }}>{loadError}</Text>}
      <StatusBar barStyle="dark-content" />
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
          <Ionicons name="arrow-back" size={24} color="#000" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Notifications</Text>
        <View style={{ width: 44 }} />
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#1E88E5" />
        </View>
      ) : notifications.length === 0 ? (
        <View style={styles.emptyState}>
          <Ionicons name="notifications-off-outline" size={64} color="#ccc" />
          <Text style={styles.emptyText}>{loadError ? 'Notifications could not be loaded' : 'No notifications yet'}</Text>
          {loadError && <TouchableOpacity onPress={handleRefresh}><Text>Retry</Text></TouchableOpacity>}
        </View>
      ) : (
        <>
        <View style={styles.listSummary}>
          <View>
            <Text style={styles.summaryTitle}>Recent updates</Text>
            <Text style={styles.summaryText}>
              Showing {notifications.length}{totalCount !== null ? ` of ${totalCount}` : ''} updates · {unreadCount} unread
            </Text>
          </View>
          {unreadCount > 0 && (
            <TouchableOpacity onPress={markAllAsRead} style={styles.summaryAction}>
              <Text style={styles.summaryActionText}>Mark all read</Text>
            </TouchableOpacity>
          )}
        </View>
        <FlatList
          data={notifications}
          renderItem={renderItem}
          keyExtractor={(item) => item.id.toString()}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
          }
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator color="#4A5F5C" style={styles.loadMore} />
            ) : hasMore ? (
              <TouchableOpacity
                style={styles.seeMoreButton}
                onPress={() => fetchNotifications(true)}
                accessibilityRole="button"
                accessibilityLabel="See more notifications"
              >
                <Text style={styles.seeMoreText}>See more updates</Text>
                <Ionicons name="chevron-down" size={18} color="#4A5F5C" />
              </TouchableOpacity>
            ) : null
          }
        />
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#eee',
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#1F2D2A',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyState: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  emptyText: {
    marginTop: 16,
    fontSize: 16,
    color: '#999',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
  loadMore: {
    paddingVertical: 16,
  },
  seeMoreButton: {
    minHeight: 48,
    marginTop: 4,
    marginBottom: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#C8D4D1',
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  seeMoreText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#4A5F5C',
  },
  listSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 10,
  },
  summaryTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#263532',
  },
  summaryText: {
    marginTop: 3,
    fontSize: 13,
    color: '#6B7F7C',
  },
  summaryAction: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  summaryActionText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4A5F5C',
  },
  card: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 14,
    marginBottom: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 1,
  },
  unreadCard: {
    borderLeftWidth: 4,
    borderLeftColor: '#4A5F5C',
  },
  iconContainer: {
    marginRight: 12,
    justifyContent: 'center',
    alignItems: 'center',
    width: 32,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contentContainer: {
    flex: 1,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#263532',
    flex: 1,
  },
  body: {
    fontSize: 14,
    color: '#526763',
    marginBottom: 6,
    lineHeight: 19,
  },
  time: {
    fontSize: 12,
    color: '#6B7F7C',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusChip: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    overflow: 'hidden',
  },
  incidentLabel: {
    flex: 1,
    fontSize: 12,
    color: '#7A8985',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#1E88E5',
    marginLeft: 8,
  },
});
