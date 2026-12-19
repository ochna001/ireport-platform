import {
  createUnassignedIncidentActivity,
  isAdminRelevantNotification,
  rephraseNotificationForAdmin,
} from '../shared/adminNotifications';
import { describe, expect, it } from 'vitest';

describe('admin notification presentation', () => {
  it('hides resident-only generic incident updates', () => {
    expect(isAdminRelevantNotification({
      title: 'Incident Update',
      body: 'Your incident has been updated by the response team',
    })).toBe(false);
  });

  it('never invents an updated status from a generic update', () => {
    expect(rephraseNotificationForAdmin({
      title: 'Incident Update',
      body: 'Incident details changed',
    })).toEqual({
      title: 'Report Updated',
      body: 'Incident details were updated.',
    });
  });

  it('normalizes real statuses for admin display', () => {
    expect(rephraseNotificationForAdmin({
      title: 'Incident Status Updated',
      body: 'Incident status changed to: in_progress',
    }).body).toBe('Incident status changed to: in progress');
  });

  it('creates an admin activity entry for a newly received unassigned report', () => {
    expect(createUnassignedIncidentActivity({
      id: 'incident-98',
      incident_reference: 'INC-2026-00098',
      created_at: '2026-07-28T16:28:24.321Z',
      agency_type: 'unknown',
    }, -1)).toMatchObject({
      id: -1,
      incident_id: 'incident-98',
      title: 'New report received',
      body: 'Awaiting agency and station assignment.',
      incidents: { incident_reference: 'INC-2026-00098' },
    });
  });
});
