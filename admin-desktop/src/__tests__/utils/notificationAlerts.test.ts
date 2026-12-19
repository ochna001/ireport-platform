import { expect, it, vi } from 'vitest';
import { advanceNotificationCursor } from '../../renderer/utils/notificationAlerts';

it('alerts once for new unread events and stays quiet for restored or already read events', () => {
  const time = Date.parse('2026-11-09T02:00:00Z');
  const now = vi.spyOn(Date, 'now').mockReturnValue(time);
  try {
    const restored = { id: 900, created_at: '2026-11-08T00:00:00Z', is_read: false };
    const initial = advanceNotificationCursor(null, [restored]);
    expect(initial.hasNewUnread).toBe(false);
    expect(advanceNotificationCursor(initial.cursor, [restored]).hasNewUnread).toBe(false);
    const incoming = { id: 1, created_at: '2026-11-09T02:00:01Z', is_read: false };
    const alerted = advanceNotificationCursor(initial.cursor, [incoming]);
    expect(alerted.hasNewUnread).toBe(true);
    expect(advanceNotificationCursor(alerted.cursor, [incoming]).hasNewUnread).toBe(false);
    expect(advanceNotificationCursor(alerted.cursor, [{ ...incoming, id: 2, is_read: true }]).hasNewUnread).toBe(false);
  } finally {
    now.mockRestore();
  }
});
