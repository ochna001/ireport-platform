type Cursor = { time: number; id: number };

export function advanceNotificationCursor<T extends { id: number; created_at: string; is_read: boolean }>(
  previous: Cursor | null,
  rows: readonly T[],
) {
  let cursor = previous ?? { time: Date.now(), id: 0 };
  let newestUnread: { row: T; value: Cursor } | null = null;
  const follows = (value: Cursor, baseline: Cursor) => value.time > baseline.time ||
    (value.time === baseline.time && value.id > baseline.id);
  for (const row of rows) {
    const value = { time: Date.parse(row.created_at), id: row.id };
    if (follows(value, cursor)) cursor = value;
    if (previous && row.is_read === false && follows(value, previous) && (!newestUnread || follows(value, newestUnread.value))) {
      newestUnread = { row, value };
    }
  }
  return { cursor, hasNewUnread: newestUnread !== null, newestUnread: newestUnread?.row ?? null };
}

export function notificationSoundEnabled(preference: 'sound' | 'desktop' = 'sound'): boolean {
  try {
    const prefs = JSON.parse(localStorage.getItem('ireport_admin_settings') || '{}')?.notifications;
    return prefs?.enabled !== false && prefs?.[preference] !== false;
  } catch {
    return true;
  }
}
