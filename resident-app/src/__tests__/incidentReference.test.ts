import { getIncidentReference } from '../../lib/incidentReference';

describe('getIncidentReference', () => {
  it('uses the stored public reference', () => {
    expect(getIncidentReference({ incident_reference: 'inc-2026-00001' })).toBe('INC-2026-00001');
  });

  it('builds a reference from its component columns', () => {
    expect(getIncidentReference({ reference_year: 2026, reference_number: 12 })).toBe('INC-2026-00012');
  });

  it('falls back to a legacy UUID prefix', () => {
    expect(getIncidentReference({ id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })).toBe('#A1B2C3D4');
  });

  it('labels unsynced reports as pending', () => {
    expect(getIncidentReference({})).toBe('Pending reference');
  });
});
