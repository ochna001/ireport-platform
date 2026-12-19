import { supabase } from './supabase';
import { updateBadgeCount } from './notifications';

export interface PersonalNotification {
  id: number; recipient_id: string; incident_id: string | null; title: string; body: string;
  is_read: boolean; created_at: string; event_key?: string | null;
  incidents?: { incident_reference?: string | null; reference_year?: number | null; reference_number?: number | null } | null;
}
export interface NotificationCursor { at: string; id: number }
export async function getMyNotifications(cursor?: NotificationCursor, limit = 8) {
  const { data, error } = await supabase.rpc('get_my_notifications', {
    p_before_at: cursor?.at ?? null, p_before_id: cursor?.id ?? null, p_limit: limit,
  });
  if (error) throw error;
  return data as { data: PersonalNotification[]; total: number; unreadCount: number; hasMore: boolean;
    nextBeforeAt: string | null; nextBeforeId: number | null };
}
export async function refreshNotificationBadge() {
  const before = (await supabase.auth.getSession()).data.session?.user.id;
  if (!before) { await updateBadgeCount(0); return 0; }
  const page = await getMyNotifications(undefined, 1);
  const after = (await supabase.auth.getSession()).data.session?.user.id;
  if (before !== after) return 0;
  await updateBadgeCount(page.unreadCount);
  return page.unreadCount;
}
export async function markMyNotificationsRead(id?: number) {
  const { error } = await supabase.rpc('mark_my_notifications_read', { p_notification_id: id ?? null });
  if (error) throw error;
  return refreshNotificationBadge();
}
