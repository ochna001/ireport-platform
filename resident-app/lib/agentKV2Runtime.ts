/**
 * Wiring between the app's Supabase session and the Agent K v2 client.
 *
 * The resident's own access token is the only credential the app holds. Agent
 * K's internal API key and the Supabase service-role key are not present in this
 * bundle and must never be added to it — anything in an `EXPO_PUBLIC_*` variable
 * ships to the device in cleartext.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AgentKV2Client, AgentKV2Error, type ResidentTokenProvider } from './agentKV2Client';
import { getAgentKV2BaseUrl } from './agentKConfig';
import { supabase } from './supabase';

/**
 * Returns the current resident access token, refreshing once when asked.
 *
 * Guests use their own Supabase anonymous session. Create it lazily on first
 * chat use, only after they have chosen guest mode. Its validated token gives
 * the backend a real owner UUID without requiring an account sign-in.
 */
let pendingGuestToken: Promise<string> | null = null;

function classifyTransientAuthError(error: unknown): 'offline' | 'unavailable' | null {
  if (!error) return null;
  if (error instanceof TypeError) return 'offline';

  const errObj = typeof error === 'object' ? (error as {
    name?: string;
    status?: number;
    code?: string;
    message?: string;
  }) : null;
  const status = typeof errObj?.status === 'number' ? errObj.status : undefined;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  const code = typeof errObj?.code === 'string' ? errObj.code : '';
  const message = typeof errObj?.message === 'string' ? errObj.message : String(error);

  if (status !== undefined) {
    if (status === 0) return 'offline';
    if (status === 408 || status === 429 || status >= 500) return 'unavailable';
    if (status >= 400 && status < 500) return null;
  }

  if (name === 'AuthRetryableFetchError') {
    return 'offline';
  }

  const combined = `${code} ${message}`;
  if (/invalid_grant|refresh_token|session_not_found|invalid_jwt|bad_jwt|user_banned/i.test(combined)) {
    return null;
  }
  if (/network|fetch_error|failed to fetch|offline|econnrefused|enotfound|etimedout|timeout|socket|internet/i.test(combined)) {
    return 'offline';
  }
  if (/service unavailable|temporarily unavailable|bad gateway|gateway timeout|rate limit|too many requests/i.test(combined)) {
    return 'unavailable';
  }

  return null;
}

export const residentTokenProvider: ResidentTokenProvider = async (forceRefresh) => {
  try {
    if (forceRefresh) {
      const { error } = await supabase.auth.refreshSession();
      if (error) {
        const transientCategory = classifyTransientAuthError(error);
        if (transientCategory) throw new AgentKV2Error(transientCategory);
        return null;
      }
    }
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      const transientCategory = classifyTransientAuthError(error);
      if (transientCategory) throw new AgentKV2Error(transientCategory);
      return null;
    }
    const session = data.session;
    if (session) return session.access_token ?? null;
    // A rejected/expired identity must not be replaced during an API retry.
    if (forceRefresh || await AsyncStorage.getItem('@guest_mode') !== 'true') return null;
    if (!pendingGuestToken) {
      pendingGuestToken = (async () => {
        const deviceId = await AsyncStorage.getItem('@device_id');
        const { data: guest, error: guestError } = await supabase.auth.signInAnonymously({
          options: { data: { device_id: deviceId } },
        });
        if (guestError || !guest.session?.access_token) {
          throw new AgentKV2Error('unavailable');
        }
        await AsyncStorage.setItem('@guest_session_id', guest.session.user.id);
        if (typeof AsyncStorage.removeItem === 'function') {
          await AsyncStorage.removeItem('@guest_mode').catch(() => undefined);
        }
        return guest.session.access_token;
      })().finally(() => { pendingGuestToken = null; });
    }
    return await pendingGuestToken;
  } catch (error) {
    if (error instanceof AgentKV2Error) throw error;
    const transientCategory = classifyTransientAuthError(error);
    if (transientCategory) throw new AgentKV2Error(transientCategory);
    return null;
  }
};

let cachedClient: AgentKV2Client | null = null;
let cachedBaseUrl: string | null = null;

/** Shared client instance. Rebuilt if the configured base URL changes. */
export function getAgentKV2Client(): AgentKV2Client {
  const baseUrl = getAgentKV2BaseUrl();
  if (!cachedClient || cachedBaseUrl !== baseUrl) {
    cachedClient = new AgentKV2Client({ baseUrl, getAccessToken: residentTokenProvider });
    cachedBaseUrl = baseUrl;
  }
  return cachedClient;
}

/** True when v2 has a registered or anonymous resident's validated session. */
export async function hasResidentIdentityForV2(): Promise<boolean> {
  return (await residentTokenProvider(false)) !== null;
}
