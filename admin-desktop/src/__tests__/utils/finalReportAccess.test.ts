import { describe, expect, it, vi } from 'vitest';
import { requireFinalReportActor, withFinalReportAttribution } from '../../main/finalReportAccess';
import { getFinalReportPermissions } from '../../shared/finalReportPermissions';

function clientFor(role = 'Chief', stationId: number | null = 5, authenticated = true) {
  const client = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: authenticated ? { id: 'signed-in-user' } : null }, error: null }) },
    from: vi.fn((table: string) => {
      const chain: any = { select: () => chain, eq: () => chain,
        single: async () => ({ data: table === 'profiles'
          ? { id: 'signed-in-user', role, station_id: stationId } : { assigned_station_id: 5 }, error: null }) };
      return chain;
    }),
  };
  return client as any;
}

describe('final report authority', () => {
  it('uses the verified signed-in Chief identity for approval', async () => {
    expect(await requireFinalReportActor(clientFor(), 'incident', 'publish')).toBe('signed-in-user');
  });
  it.each(['Desk Officer', 'Admin', 'FieldOfficer', 'Resident'])('does not let %s approve or publish', async role => {
    await expect(requireFinalReportActor(clientFor(role), 'incident', 'publish')).rejects.toThrow('Chief');
  });
  it('rejects an unauthenticated client even if it has privileged table access', async () => {
    const client = clientFor('Chief', 5, false);
    await expect(requireFinalReportActor(client, 'incident', 'publish')).rejects.toThrow('Sign in');
    expect(client.from).not.toHaveBeenCalled();
  });
  it('rejects a Chief from another station', async () => {
    await expect(requireFinalReportActor(clientFor('Chief', 6), 'incident', 'publish')).rejects.toThrow('responsible station');
  });
  it('lets the Desk Officer prepare and send for review, while the Chief cannot self-review', async () => {
    expect(await requireFinalReportActor(clientFor('Desk Officer'), 'incident', 'prepare')).toBe('signed-in-user');
    expect(await requireFinalReportActor(clientFor('Desk Officer'), 'incident', 'review')).toBe('signed-in-user');
    await expect(requireFinalReportActor(clientFor('Chief'), 'incident', 'review')).rejects.toThrow('Desk Officer');
  });
  it('does not grant display actions without the responsible station', () => {
    expect(getFinalReportPermissions({ role: 'Chief', stationId: 5 }, null).canApprovePublish).toBe(false);
    expect(getFinalReportPermissions({ role: 'Admin' }, 5).canPrepareDraft).toBe(false);
  });
});

describe('published report attribution', () => {
  it('uses recorded snapshot names rather than inventing historical approval', () => {
    expect(withFinalReportAttribution({ completed_by_user_id: 'old-admin' })).not.toHaveProperty('approved_by_name');
    expect(withFinalReportAttribution({ publication_attribution: {
      prepared_by_name: 'Preparer', reviewed_by_name: 'Desk reviewer', approved_by_name: 'Station Chief',
    } })).toMatchObject({ prepared_by_name: 'Preparer', reviewed_by_name: 'Desk reviewer', approved_by_name: 'Station Chief' });
  });
});
