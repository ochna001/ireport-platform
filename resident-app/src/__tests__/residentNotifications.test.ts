import { filterResidentNotifications } from '../../lib/residentNotifications';

const notification = (id: number, title: string, body: string, seconds = 0) => ({
  id,
  incident_id: 'incident-1',
  title,
  body,
  is_read: false,
  created_at: new Date(Date.UTC(2026, 6, 28, 15, 0, seconds)).toISOString(),
});

describe('resident notification filtering', () => {
  it('hides duplicate internal pending notifications and their generic process update', () => {
    const result = filterResidentNotifications([
      notification(3, 'Incident Update', 'Your report was updated by the response team.', 2),
      notification(2, 'Incident Status Updated', 'Status changed to: pending', 1),
      notification(1, 'Incident Update', 'Status has been updated to: pending', 0),
    ]);

    expect(result).toEqual([]);
  });

  it('keeps only the newest copy of a resident-facing milestone', () => {
    const result = filterResidentNotifications([
      notification(2, 'Report Assigned', 'Your report has been assigned.', 2),
      notification(1, 'Incident Status Updated', 'Status changed to: assigned', 1),
    ]);

    expect(result.map((item) => item.id)).toEqual([2]);
  });
});
