export interface AdminNotificationContent {
  title?: string | null;
  body?: string | null;
}

export interface UnassignedIncidentActivitySource {
  id: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  description?: string | null;
  created_at: string;
  agency_type?: string | null;
}

export function createUnassignedIncidentActivity(
  incident: UnassignedIncidentActivitySource,
  syntheticId: number,
) {
  return {
    id: syntheticId,
    title: 'New report received',
    body: 'Awaiting agency and station assignment.',
    is_read: true,
    created_at: incident.created_at,
    incident_id: incident.id,
    incidents: {
      id: incident.id,
      incident_reference: incident.incident_reference,
      reference_year: incident.reference_year,
      reference_number: incident.reference_number,
      agency_type: incident.agency_type || 'unknown',
      description: incident.description || '',
    },
  };
}

/** Filter legacy personal status notices while keeping direct resident messages. */
export function isAdminRelevantNotification(notification: AdminNotificationContent): boolean {
  if (notification.title?.toLowerCase() === 'resident message') return true;
  const body = notification.body?.trim().toLowerCase() ?? '';
  const title = notification.title?.trim().toLowerCase() ?? '';

  if (body.startsWith('your incident report status has been changed')) return false;
  if (body.startsWith('your incident status has been updated')) return false;
  if (body.startsWith('your incident has been updated')) return false;
  if (body.startsWith('your report has been')) return false;
  if (title === 'new incident assignment' && body.startsWith('you have been assigned')) return false;
  return true;
}

export function rephraseNotificationForAdmin<T extends AdminNotificationContent>(notification: T): T {
  const title = notification.title || '';
  const body = notification.body || '';
  const lowerTitle = title.toLowerCase();

  if (lowerTitle.includes('backup request')) return notification;
  if (lowerTitle.startsWith('new') && lowerTitle.includes('report')) return notification;

  if (title === 'New Incident Assignment') {
    return {
      ...notification,
      title: 'Responder Assigned',
      body: body.replace(/^you have been assigned/i, 'Officer assigned'),
    };
  }

  if (title === 'Incident Status Updated' || title === 'Incident Update') {
    const statusMatch = body.match(/(?:status[^:]*):\s*(ai_routing|pending|assigned|in_progress|responding|resolved|closed|cancelled|rejected)\b/i);
    if (statusMatch) {
      const rawStatus = statusMatch[1].toLowerCase();
      const status = rawStatus === 'ai_routing'
        ? 'received'
        : rawStatus === 'responding' || rawStatus === 'in_progress'
          ? 'in progress'
          : rawStatus.replace(/_/g, ' ');
      return { ...notification, title: 'Status Changed', body: `Incident status changed to: ${status}` };
    }

    return {
      ...notification,
      title: 'Report Updated',
      body: 'Incident details were updated.',
    };
  }

  return notification;
}

export function isConversationNotification(notification?: AdminNotificationContent): boolean {
  return ['resident message', 'responder message', 'dispatcher message']
    .includes(notification?.title?.trim().toLowerCase() ?? '');
}
