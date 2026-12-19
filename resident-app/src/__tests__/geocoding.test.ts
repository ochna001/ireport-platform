import * as Location from 'expo-location';
import { formatPhilippineAddress, isCoordinateAddress, isAddressConsistentWithPin, reverseGeocodeWithGoogle } from '../../lib/geocoding';

jest.mock('expo-location', () => ({ reverseGeocodeAsync: jest.fn() }));
afterEach(() => jest.restoreAllMocks());

test('address formatting preserves GPS precision instead of stripping digits as postal codes', () => {
  expect(formatPhilippineAddress('14.460123, 122.070456')).toBe('14.460123, 122.070456');
  expect(isCoordinateAddress('14.46, 122.07')).toBe(true);
  expect(isCoordinateAddress('Barangay II, Daet, Camarines Norte')).toBe(false);
});

test('foreign or inconsistent province metadata cannot label a Camarines Norte pin', () => {
  const pin = [14.1122, 122.9553] as const;
  expect(isAddressConsistentWithPin({ isoCountryCode: 'VN', city: 'Daet', region: 'Hà Nội' }, ...pin)).toBe(false);
  expect(isAddressConsistentWithPin({ isoCountryCode: 'PH', city: 'Daet', subregion: 'Phúc Thịnh', region: 'Hà Nội' }, ...pin)).toBe(false);
  expect(isAddressConsistentWithPin({ isoCountryCode: 'PH', subregion: 'Camarines Sur' }, ...pin)).toBe(false);
  expect(isAddressConsistentWithPin({ isoCountryCode: 'PH', subregion: 'Camarines Norte' }, ...pin)).toBe(true);
  expect(isAddressConsistentWithPin({ isoCountryCode: 'PH', subregion: 'Camarines Norte' }, 21.1, 105.7)).toBe(false);
});

function googleModule() {
  const previous = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;
  process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY = 'test-key';
  let geocoding: typeof import('../../lib/geocoding');
  let device: typeof Location;
  jest.isolateModules(() => {
    geocoding = require('../../lib/geocoding');
    device = require('expo-location');
  });
  if (previous === undefined) delete process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;
  else process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY = previous;
  return { geocoding: geocoding!, device: device! };
}

const component = (long_name: string, type: string, short_name = long_name) => ({ long_name, short_name, types: [type] });
const localResult = {
  formatted_address: 'Jollibee Daet, Main Street, Barangay II, Daet, Camarines Norte, Philippines',
  address_components: [component('Jollibee Daet', 'premise'), component('Main Street', 'route'), component('Barangay II', 'sublocality_level_1'),
    component('Daet', 'locality'), component('Camarines Norte', 'administrative_area_level_2'), component('Bicol Region', 'administrative_area_level_1'),
    component('Philippines', 'country', 'PH')],
  geometry: { location: { lat: 14.1122, lng: 122.9553 } },
};
const foreignResult = {
  formatted_address: '87 Đường Vân Nội, Phúc Thịnh, Hà Nội, Vietnam',
  address_components: [component('Đường Vân Nội', 'route'), component('Phúc Thịnh', 'sublocality_level_1'),
    component('Hà Nội', 'locality'), component('Hà Nội', 'administrative_area_level_1'), component('Vietnam', 'country', 'VN')],
  geometry: { location: { lat: 21.1, lng: 105.7 } },
};

test('uses one local result without mixing in a foreign street or city', async () => {
  const { geocoding } = googleModule();
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true,
    json: async () => ({ status: 'OK', results: [foreignResult, localResult] }) } as Response);
  const result = await geocoding.reverseGeocodeWithGoogle(14.1122, 122.9553, 0);
  expect(result.city).toBe('Daet');
  expect(result.isoCountryCode).toBe('PH');
  expect(result.formattedAddress).toContain('Main Street');
  expect(result.formattedAddress).not.toMatch(/Hà Nội|Vân Nội|Phúc Thịnh/);
  expect(fetch.mock.calls[0][0]).toContain('language=en&region=ph');
});

test('rejects a foreign device fallback and leaves coordinates without inventing an address', async () => {
  const { geocoding, device } = googleModule();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ status: 'OK', results: [foreignResult] }) } as Response);
  (device.reverseGeocodeAsync as jest.Mock).mockResolvedValue([{ formattedAddress: foreignResult.formatted_address, isoCountryCode: 'VN', region: 'Hà Nội' }]);
  const result = await geocoding.reverseGeocodeWithGoogle(14.1122, 122.9553, 0);
  expect(result.formattedAddress).toBe('14.112200, 122.955300');
  expect(result.country).toBeNull();
  expect(result.region).toBeNull();
});

test('rejects a geographically distant Google result even when its label says Philippines', async () => {
  const { geocoding, device } = googleModule();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ status: 'OK', results: [
    { ...localResult, geometry: foreignResult.geometry },
  ] }) } as Response);
  (device.reverseGeocodeAsync as jest.Mock).mockResolvedValue([]);
  const result = await geocoding.reverseGeocodeWithGoogle(14.1122, 122.9553, 0);
  expect(result.formattedAddress).toBe('14.112200, 122.955300');
});

test('readable address formatting removes only standalone postal codes', () => {
  expect(formatPhilippineAddress('Daet, Camarines Norte 4600, Philippines')).toBe('Daet, Camarines Norte');
  expect(formatPhilippineAddress('12345 Main Street, Daet')).toBe('12345 Main Street, Daet');
});

test('device geocoding supplies a readable address when Google fails', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true, json: async () => ({ status: 'REQUEST_DENIED' }),
  } as Response);
  (Location.reverseGeocodeAsync as jest.Mock).mockResolvedValue([{
    name: null, street: 'Main Street', district: 'Barangay II', city: 'Daet',
    subregion: 'Camarines Norte', region: 'Bicol Region',
  }]);
  try {
    const result = await reverseGeocodeWithGoogle(14.1122, 122.9553, 0);
    expect(formatPhilippineAddress(result.formattedAddress)).toBe('Main Street, Barangay II, Daet, Camarines Norte');
    expect(Location.reverseGeocodeAsync).toHaveBeenCalledWith({ latitude: 14.1122, longitude: 122.9553 });
  } finally {
    fetchMock.mockRestore();
    jest.restoreAllMocks();
  }
});
