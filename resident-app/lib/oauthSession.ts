import { supabase } from './supabase';

// Both the browser result and the deep-link screen can receive the same callback.
// Share its completion so a single-use authorization code is not exchanged twice.
let lastCallback: { key: string; startedAt: number; completion: Promise<void> } | null = null;

export function completeOAuthSignIn(url: string): Promise<void> {
  const parsed = new URL(url);
  const params = new URLSearchParams(parsed.hash.slice(1));
  parsed.searchParams.forEach((value, key) => params.set(key, value));
  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  const code = params.get('code');
  const key = JSON.stringify([accessToken, refreshToken, code]);
  if (lastCallback?.key === key && Date.now() - lastCallback.startedAt < 60_000) {
    return lastCallback.completion;
  }
  const completion = (async () => {
    const errorMessage = params.get('error_description') || params.get('error');
    if (errorMessage) throw new Error(errorMessage);
    if (accessToken && refreshToken) {
      const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      if (error) throw error;
    } else if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) throw error;
    } else {
      throw new Error('The sign-in callback did not include a session. Please try again.');
    }
  })();
  lastCallback = { key, startedAt: Date.now(), completion };
  return completion;
}
