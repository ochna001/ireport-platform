import { describe, expect, it } from 'vitest';
import { lookupDeviceLocationAddress } from '../../main/deviceLocationAddress';

describe('offline device coordinate address lookup', () => {
  it('looks up a nearby road from the bundled OpenStreetMap data', () => {
    const result = lookupDeviceLocationAddress({ latitude: 14.122067, longitude: 122.957896 });
    expect(result).toEqual({ address: expect.stringMatching(/^Near .*Camarines Norte$/), source: 'osm' });
  });

  it('falls back to an approximate locality where there are no named roads nearby', () => {
    const result = lookupDeviceLocationAddress({ latitude: 14.16, longitude: 123.055 });
    expect(result).toEqual({ address: expect.stringContaining('Camarines Norte'), source: 'locality' });
  });

  it('returns no address for invalid coordinates or coordinates outside the service area', () => {
    for (const value of [
      null, {}, { latitude: null, longitude: 122 }, { latitude: NaN, longitude: 122 },
      { latitude: 91, longitude: 122 }, { latitude: 21, longitude: 105 },
    ]) {
      expect(lookupDeviceLocationAddress(value)).toBeNull();
    }
  });
});
