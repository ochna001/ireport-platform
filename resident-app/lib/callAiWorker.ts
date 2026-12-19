import { Platform } from 'react-native';
import { isSupabaseConfigured, supabase } from './supabase';

const DEFAULT_AI_WORKER_URL = 'https://agent-k.example.com';
const ANDROID_EMULATOR_HOST = '10.0.2.2';
const LOCAL_STUB_PORT = '8001';

const normalizeBaseUrl = (url?: string): string => {
  const value = (url || '').trim();
  if (!value) return DEFAULT_AI_WORKER_URL;
  return value.replace(/\/+$/, '');
};

const remapEmulatorUrlForWeb = (url: string): string => {
  if (Platform.OS !== 'web') return url;

  try {
    const parsed = new URL(url);
    if (parsed.hostname === ANDROID_EMULATOR_HOST) {
      parsed.hostname = '127.0.0.1';
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Preserve the configured value so fetch reports the actionable URL error.
  }

  return url;
};

export const getAIWorkerBaseUrl = (): string =>
  remapEmulatorUrlForWeb(normalizeBaseUrl(process.env.EXPO_PUBLIC_AI_WORKER_URL));

export type AIEnvironmentName = 'cloud' | 'local' | 'stub' | 'custom';

export const getAIEnvironmentName = (baseUrl = getAIWorkerBaseUrl()): AIEnvironmentName => {
  if (baseUrl === DEFAULT_AI_WORKER_URL) return 'cloud';

  try {
    const parsed = new URL(baseUrl);
    if (parsed.port === LOCAL_STUB_PORT) return 'stub';
    if (['localhost', '127.0.0.1', ANDROID_EMULATOR_HOST].includes(parsed.hostname)) return 'local';
  } catch {
    return 'custom';
  }

  return 'custom';
};

let hasLoggedAIConfiguration = false;

export const logAIConfiguration = (): void => {
  if (hasLoggedAIConfiguration) return;
  hasLoggedAIConfiguration = true;
  console.info('[AI] Environment selected', {
    environment: getAIEnvironmentName(),
    baseUrl: getAIWorkerBaseUrl(),
  });
};

let anonymousSessionRequest: Promise<string> | null = null;

const getResidentAccessToken = async (forceRefresh = false): Promise<string> => {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured, so the AI assistant cannot authenticate this device.');
  }

  if (forceRefresh) {
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session?.access_token) {
      throw new Error('Your session expired. Please reconnect and try again.');
    }
    return data.session.access_token;
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(`Could not read the resident session: ${error.message}`);
  if (data.session?.access_token) return data.session.access_token;

  // Guest browsing intentionally starts without an auth record. Create the
  // anonymous Supabase session only when the resident actually needs AI.
  if (!anonymousSessionRequest) {
    anonymousSessionRequest = (async () => {
      const { data: anonymousData, error: anonymousError } = await supabase.auth.signInAnonymously();
      if (anonymousError || !anonymousData.session?.access_token) {
        throw new Error(`Could not start a secure guest session: ${anonymousError?.message || 'No session returned'}`);
      }
      return anonymousData.session.access_token;
    })();
  }

  try {
    return await anonymousSessionRequest;
  } finally {
    anonymousSessionRequest = null;
  }
};

/**
 * Call a resident-facing Agent K route with a Supabase user JWT.
 * The coordinator's static API key must never be shipped in the APK.
 */
export const fetchResidentAI = async (path: string, init: RequestInit): Promise<Response> => {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const request = async (forceRefresh = false): Promise<Response> => {
    const accessToken = await getResidentAccessToken(forceRefresh);
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${accessToken}`);
    return fetch(`${getAIWorkerBaseUrl()}${normalizedPath}`, { ...init, headers });
  };

  let response = await request();
  if (response.status === 401) {
    response = await request(true);
  }
  return response;
};

export type TranscriptLine = {
  speaker?: string;
  text?: string;
};

export type SummarizeCallPayload = {
  transcript: TranscriptLine[] | string;
  reporter_name?: string;
  reporter_phone?: string;
  incident_location?: string;
  reporter_location?: string;
  dispatcher_notes?: string;
  call_started_at?: string;
  call_ended_at?: string;
};

export const transcribeCallChunk = async (params: {
  audioUri: string;
  mimeType?: string;
  fileName?: string;
  language?: string;
}): Promise<{ status: string; text: string; model?: string; language?: string }> => {
  const { audioUri, mimeType = 'audio/webm', fileName = 'chunk.webm', language = 'auto' } = params;
  const formData = new FormData();

  formData.append('audio', {
    uri: audioUri,
    name: fileName,
    type: mimeType,
  } as any);

  const endpoint = `${getAIWorkerBaseUrl()}/call/transcribe?language=${encodeURIComponent(language)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Call transcription failed (${response.status}): ${detail}`);
  }

  return response.json();
};

export const summarizeCallTranscript = async (payload: SummarizeCallPayload): Promise<any> => {
  const response = await fetch(`${getAIWorkerBaseUrl()}/call/summarize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Call summary failed (${response.status}): ${detail}`);
  }

  return response.json();
};
