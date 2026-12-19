jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
}));

jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: jest.fn(),
      signInAnonymously: jest.fn(),
      refreshSession: jest.fn(),
    },
  },
}));

import { fetchResidentAI, getAIEnvironmentName, getAIWorkerBaseUrl } from '../../lib/callAiWorker';
import { supabase } from '../../lib/supabase';

const auth = supabase.auth as unknown as {
  getSession: jest.Mock;
  signInAnonymously: jest.Mock;
  refreshSession: jest.Mock;
};

describe('resident Agent K client', () => {
  const originalWorkerUrl = process.env.EXPO_PUBLIC_AI_WORKER_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.EXPO_PUBLIC_AI_WORKER_URL = 'https://agent-k.example.test';
  });

  afterAll(() => {
    if (originalWorkerUrl === undefined) delete process.env.EXPO_PUBLIC_AI_WORKER_URL;
    else process.env.EXPO_PUBLIC_AI_WORKER_URL = originalWorkerUrl;
  });

  it('uses the public Agent K endpoint when no build-time override exists', () => {
    delete process.env.EXPO_PUBLIC_AI_WORKER_URL;
    expect(getAIWorkerBaseUrl()).toBe('https://agent-k.example.com');
    expect(getAIEnvironmentName()).toBe('cloud');
  });

  it.each([
    ['http://10.0.2.2:8000', 'local'],
    ['http://10.0.2.2:8001', 'stub'],
    ['https://preview.example.test', 'custom'],
  ])('identifies %s as the %s environment', (url, environment) => {
    process.env.EXPO_PUBLIC_AI_WORKER_URL = url;
    expect(getAIEnvironmentName()).toBe(environment);
  });

  it.each([
    ['http://10.0.2.2:8000'],
    ['http://127.0.0.1:8000'],
  ])('treats %s as the real local Agent K used for capstone testing', (url) => {
    process.env.EXPO_PUBLIC_AI_WORKER_URL = url;
    expect(getAIEnvironmentName()).toBe('local');
    expect(getAIWorkerBaseUrl()).not.toContain('example.com');
  });

  it('never resolves the cloud endpoint while a local capstone override is set', () => {
    process.env.EXPO_PUBLIC_AI_WORKER_URL = 'http://10.0.2.2:8000';
    expect(getAIWorkerBaseUrl()).toBe('http://10.0.2.2:8000');
    expect(getAIEnvironmentName()).not.toBe('cloud');
  });

  it('sends the signed-in resident Supabase JWT instead of a static worker key', async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: 'resident-token' } },
      error: null,
    });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ status: 200 } as Response);

    await fetchResidentAI('/v2/chat/classify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });

    const [url, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(url).toBe('https://agent-k.example.test/v2/chat/classify');
    expect(headers.get('Authorization')).toBe('Bearer resident-token');
    expect(headers.get('X-API-Key')).toBeNull();
    expect(auth.signInAnonymously).not.toHaveBeenCalled();
  });

  it('creates a Supabase anonymous session only when a guest first needs AI', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    auth.signInAnonymously.mockResolvedValue({
      data: { session: { access_token: 'anonymous-token' } },
      error: null,
    });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ status: 200 } as Response);

    await fetchResidentAI('/v2/chat/classify', { method: 'POST' });

    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer anonymous-token');
    expect(auth.signInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('refreshes the Supabase session once after an Agent K 401', async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: 'expired-token' } },
      error: null,
    });
    auth.refreshSession.mockResolvedValue({
      data: { session: { access_token: 'refreshed-token' } },
      error: null,
    });
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ status: 401 } as Response)
      .mockResolvedValueOnce({ status: 200 } as Response);

    const response = await fetchResidentAI('/v2/chat/classify', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization'))
      .toBe('Bearer refreshed-token');
  });
});
