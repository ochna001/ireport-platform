import * as Linking from 'expo-linking';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';

import { Colors } from '../../constants/colors';
import { supabase } from '../../lib/supabase';
import { completeOAuthSignIn } from '../../lib/oauthSession';

const AuthCallbackScreen = () => {
  const router = useRouter();
  const params = useLocalSearchParams();
  const incomingUrl = Linking.useURL();

  const resolvedParams = useMemo(() => {
    const urlFromLinking = incomingUrl || buildUrlFromParams(params);
    const parsedFromUrl = urlFromLinking ? extractParamsFromUrl(urlFromLinking) : {};

    return {
      access_token:
        parsedFromUrl.access_token ||
        getParamValue(params.access_token),
      refresh_token:
        parsedFromUrl.refresh_token ||
        getParamValue(params.refresh_token),
      code: parsedFromUrl.code || getParamValue(params.code),
      error: parsedFromUrl.error || getParamValue(params.error),
      error_description: parsedFromUrl.error_description || getParamValue(params.error_description),
    };
  }, [incomingUrl, params]);

  const callbackUrl = buildUrlFromParams(resolvedParams);
  useEffect(() => {
    let active = true;
    let finished = false;
    const finish = () => {
      if (!active || finished) return;
      finished = true;
      router.replace('/(tabs)');
    };
    const handleOAuthCallback = async (finalAttempt = false) => {
      try {
        if (callbackUrl) await completeOAuthSignIn(callbackUrl);
        const { data: { session }, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (session && !session.user.is_anonymous) {
          finish();
          return;
        }
        // Linking can hydrate after this screen mounts, while the browser
        // login handler may already be completing the same sign-in.
        if (!callbackUrl && !finalAttempt) return;
        throw new Error('Could not finish signing you in. Please try again.');
      } catch (error) {
        if (!active || finished) return;
        finished = true;
        Alert.alert('Sign in failed', error instanceof Error ? error.message : 'Please try again.');
        router.replace('/screens/LoginScreen');
      }
    };
    const subscription = !callbackUrl ? supabase.auth.onAuthStateChange((_event, session) => {
      if (session && !session.user.is_anonymous) finish();
    }).data.subscription : null;
    const timeout = !callbackUrl ? setTimeout(() => { void handleOAuthCallback(true); }, 5000) : null;
    void handleOAuthCallback();
    return () => {
      active = false;
      if (timeout) clearTimeout(timeout);
      subscription?.unsubscribe();
    };
  }, [callbackUrl, router]);
  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color={Colors.primary} />
      <Text style={styles.statusText}>Finishing sign in…</Text>
    </View>
  );
};

const getParamValue = (param?: string | string[]) => {
  if (!param) return undefined;
  return Array.isArray(param) ? param[0] : param;
};

const buildUrlFromParams = (params: Record<string, string | string[] | undefined>) => {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(getParamValue(value) || '')}`)
    .join('&');

  return query ? `ireportv1://auth/callback?${query}` : undefined;
};

const extractParamsFromUrl = (url: string) => {
  const queryParams = Linking.parse(url).queryParams ?? {};
  const hashIndex = url.indexOf('#');
  const hash = hashIndex > -1 ? url.slice(hashIndex + 1) : '';
  const hashParams = hash ? parseQueryString(hash) : {};

  return {
    ...queryParams,
    ...hashParams,
  } as Record<string, string>;
};

const parseQueryString = (query: string) => {
  const values: Record<string, string> = {};
  new URLSearchParams(query).forEach((value, key) => { values[key] = value; });
  return values;
};
const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.background,
    padding: 24,
  },
  statusText: {
    marginTop: 16,
    fontSize: 16,
    color: Colors.text.primary,
  },
});

export default AuthCallbackScreen;
