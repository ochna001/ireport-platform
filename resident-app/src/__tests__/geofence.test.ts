import {
  CAMARINES_NORTE_GEOFENCE_ERROR,
  assertInsideCamarinesNorte,
  isInsideCamarinesNorte,
} from '../../lib/geofence';

function simulateChatbotLocationGate(latitude: number, longitude: number) {
  assertInsideCamarinesNorte(latitude, longitude);
  return 'allowed';
}

describe('Camarines Norte geofence', () => {
  it('allows reports inside Camarines Norte', () => {
    expect(isInsideCamarinesNorte(14.1127, 122.9553)).toBe(true);
  });

  it('rejects reports outside Camarines Norte', () => {
    expect(isInsideCamarinesNorte(14.5995, 120.9842)).toBe(false);
  });

  it('allows chatbot submission when the reporter is in Daet', () => {
    expect(simulateChatbotLocationGate(14.1127, 122.9553)).toBe('allowed');
  });

  it('blocks chatbot submission before upload/insert when the reporter is outside Camarines Norte', () => {
    expect(() => simulateChatbotLocationGate(14.5995, 120.9842)).toThrow(
      CAMARINES_NORTE_GEOFENCE_ERROR
    );
  });
});
