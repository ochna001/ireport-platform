/**
 * Relative time strings for resident-facing surfaces.
 *
 * The design artifact uses compact forms — "2h ago", "Yesterday" — rather than
 * absolute timestamps, because the resident is scanning for recency, not
 * auditing a log.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * "Just now" | "12m ago" | "2h ago" | "Yesterday" | "3d ago" | "Mar 4"
 */
export function formatRelativeTime(input: number | string | Date, now: number = Date.now()): string {
  const timestamp =
    input instanceof Date
      ? input.getTime()
      : typeof input === 'string'
        ? new Date(input).getTime()
        : input;

  if (!Number.isFinite(timestamp)) return '';

  const elapsed = now - timestamp;

  // Clock skew or a future timestamp — do not print a negative duration.
  if (elapsed < MINUTE) return 'Just now';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  if (elapsed < 2 * DAY) return 'Yesterday';
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d ago`;

  return new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
