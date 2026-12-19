import { isResidentNotifiableStatus } from './residentReportPresentation';

export interface ResidentNotificationLike {
  id: string | number;
  incident_id: string | number | null;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

const STATUS_PATTERNS: Array<[string, RegExp]> = [
  ['ai_routing', /ai[_\s-]?routing|analy(?:s|z)ing (?:your |the )?report/i],
  ['pending', /\bpending\b|awaiting (?:agency )?(?:review|assignment)/i],
  ['assigned', /\bassigned\b|agency (?:has )?accepted/i],
  ['responding', /\bresponding\b|at the scene|on scene/i],
  ['in_progress', /in[_\s-]?progress|on the way|response in progress/i],
  ['resolved', /\bresolved\b/i],
  ['closed', /\bclosed\b|case closed/i],
  ['cancelled', /\bcancelled\b|\bcanceled\b/i],
  ['rejected', /\brejected\b|could not be processed/i],
];

export function extractResidentNotificationStatus(notification: ResidentNotificationLike): string | null {
  if (['dispatcher message', 'responder message', 'resident message', 'station intake update'].includes(notification.title.toLowerCase())) return null;
  const content = `${notification.title} ${notification.body}`;
  return STATUS_PATTERNS.find(([, pattern]) => pattern.test(content))?.[0] || null;
}

function isGenericProcessUpdate(notification: ResidentNotificationLike): boolean {
  const content = `${notification.title} ${notification.body}`.toLowerCase();
  return content.includes('incident update')
    && (content.includes('updated by the response team') || content.includes('status has been updated'));
}

export function filterResidentNotifications<T extends ResidentNotificationLike>(items: T[]): T[] {
  const internalEvents = items.filter((item) => {
    const status = extractResidentNotificationStatus(item);
    return status === 'pending' || status === 'ai_routing';
  });
  const seenMilestones = new Set<string>();

  return items.filter((item) => {
    const status = extractResidentNotificationStatus(item);
    if (status && !isResidentNotifiableStatus(status)) return false;

    if (isGenericProcessUpdate(item)) {
      const createdAt = new Date(item.created_at).getTime();
      const pairedInternalEvent = internalEvents.some((candidate) =>
        String(candidate.incident_id) === String(item.incident_id)
        && Math.abs(new Date(candidate.created_at).getTime() - createdAt) <= 120_000,
      );
      if (pairedInternalEvent) return false;
    }

    if (!status || !item.incident_id) return true;
    const key = `${item.incident_id}:${status}:${item.created_at}`;
    if (seenMilestones.has(key)) return false;
    seenMilestones.add(key);
    return true;
  });
}
