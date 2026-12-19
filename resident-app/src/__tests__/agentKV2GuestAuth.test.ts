import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../../lib/supabase';
import { AgentKV2Client } from '../../lib/agentKV2Client';
import { residentTokenProvider } from '../../lib/agentKV2Runtime';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../lib/supabase', () => ({
  supabase: { auth: {
    getSession: jest.fn(),
    refreshSession: jest.fn(),
    signInAnonymously: jest.fn(),
  } },
}));

const guestSession = {
  access_token: 'guest-token',
  user: { id: 'guest-owner', is_anonymous: true },
};
const getSession = supabase.auth.getSession as jest.Mock;
const signInAnonymously = supabase.auth.signInAnonymously as jest.Mock;
const refreshSession = supabase.auth.refreshSession as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  getSession.mockResolvedValue({ data: { session: null }, error: null });
  signInAnonymously.mockResolvedValue({ data: { session: guestSession }, error: null });
  refreshSession.mockResolvedValue({ error: null });
  (AsyncStorage.getItem as jest.Mock).mockImplementation(async (key: string) =>
    key === '@guest_mode' ? 'true' : 'device-1');
});

it('lets an existing anonymous session chat without registering an account', async () => {
  getSession.mockResolvedValue({ data: { session: guestSession }, error: null });
  expect(await residentTokenProvider(false)).toBe('guest-token');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

it('creates one guest identity for concurrent first chat requests', async () => {
  expect(await Promise.all([residentTokenProvider(false), residentTokenProvider(false)]))
    .toEqual(['guest-token', 'guest-token']);
  expect(signInAnonymously).toHaveBeenCalledTimes(1);
  expect(signInAnonymously).toHaveBeenCalledWith({ options: { data: { device_id: 'device-1' } } });
  expect(AsyncStorage.setItem).toHaveBeenCalledWith('@guest_session_id', 'guest-owner');
});

it('sends the guest bearer token to the Agent K help endpoint', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({
    status: 200, ok: true,
    json: async () => ({ chat_response: 'Hello!', is_emergency: false,
      incident_type: 'normal', recommended_agency: 'unknown', severity: null }),
  });
  const client = new AgentKV2Client({
    baseUrl: 'http://localhost:8011', getAccessToken: residentTokenProvider, fetchImpl,
  });
  const residentLocation = { latitude: 14.460123, longitude: 122.070456, address: 'Daet, Camarines Norte' };
  expect((await client.askResidentHelp('hello', { residentLocation })).chat_response).toBe('Hello!');
  expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer guest-token');
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ text: 'hello', resident_location: residentLocation });
});

it('keeps registered users on their existing identity', async () => {
  getSession.mockResolvedValue({ data: { session: {
    access_token: 'resident-token', user: { id: 'resident-owner', is_anonymous: false },
  } }, error: null });
  expect(await residentTokenProvider(false)).toBe('resident-token');
  expect(signInAnonymously).not.toHaveBeenCalled();
});

it('does not create an identity before the user chooses guest mode', async () => {
  (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
  expect(await residentTokenProvider(false)).toBeNull();
  expect(signInAnonymously).not.toHaveBeenCalled();
});

it('refreshes guest tokens without replacing a failed identity', async () => {
  getSession.mockResolvedValue({ data: { session: guestSession }, error: null });
  expect(await residentTokenProvider(true)).toBe('guest-token');
  expect(refreshSession).toHaveBeenCalledTimes(1);
  getSession.mockResolvedValue({ data: { session: null }, error: null });
  expect(await residentTokenProvider(true)).toBeNull();
  expect(signInAnonymously).not.toHaveBeenCalled();
});

it('makes guest setup failures retryable and allows the next attempt', async () => {
  signInAnonymously.mockResolvedValueOnce({ data: { session: null }, error: new Error('offline') });
  await expect(residentTokenProvider(false)).rejects.toMatchObject({ category: 'unavailable' });
  expect(await residentTokenProvider(false)).toBe('guest-token');
});
