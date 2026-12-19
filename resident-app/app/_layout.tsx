import './polyfills';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import 'react-native-reanimated';

import { useColorScheme } from '@/hooks/use-color-scheme';
import { AuthProvider, useAuth } from '../contexts/AuthProvider';
import { LanguageProvider } from '../contexts/LanguageProvider';
import { LocationProvider } from '../contexts/LocationProvider';
import { ReportDraftProvider } from '../contexts/ReportDraftProvider';
import {
    addNotificationListeners,
    registerForPushNotifications,
    removePushToken
} from '../lib/notifications';
import { markMyNotificationsRead, refreshNotificationBadge } from '../lib/mobileNotificationFeed';
import { updateBadgeCount } from '../lib/notifications';
import { supabase } from '../lib/supabase';
import { logAIConfiguration } from '../lib/callAiWorker';
import { adoptGuestV2Operations } from '../lib/agentKV2Queue';
import { replayV2Queue } from '../lib/agentKV2Replay';
import { getAgentKV2Client } from '../lib/agentKV2Runtime';
import { getQueueCount, isOnline, setupNetworkListener } from '../lib/offlineQueue';

// Inner component that has access to auth context
function AppContent() {
  const router = useRouter();
  const colorScheme = useColorScheme();
  const { session, loading: authLoading, deviceId } = useAuth();
  const notificationsEnabled = session?.user?.user_metadata?.notifications_enabled !== false;
  const PUSH_TOKEN_STORAGE_KEY = '@expo_push_token';
  const sessionUserIdRef = useRef<string | undefined>(session?.user?.id);
  const handledColdStartNotificationRef = useRef(false);
  const lastV1FailedCountRef = useRef<number | null>(null);
  const v2ReplayInFlightRef = useRef(false);

  useEffect(() => {
    sessionUserIdRef.current = session?.user?.id;
  }, [session?.user?.id]);

  const handleNotificationResponse = useCallback(async (response: Notifications.NotificationResponse) => {
    const data = response.notification.request.content.data || {};
    const incidentId = typeof data.incident_id === 'string' ? data.incident_id : null;
    const notificationId = Number(data.notification_id);

    if (notificationId && sessionUserIdRef.current) {
      await markMyNotificationsRead(notificationId).catch(() => {});
    }

    if (incidentId) {
      const title = String(response.notification.request.content.title || '').toLowerCase();
      if (['dispatcher message', 'responder message'].includes(title)) {
        router.push({ pathname: '/incident-conversation', params: { incidentId } });
      } else {
        router.push({ pathname: '/incident-details', params: { id: incidentId } });
      }
    } else {
      router.push('/notifications');
    }
  }, [router]);

  // Always attach notification listeners independent of push-token registration outcome
  useEffect(() => {
    const removeListeners = addNotificationListeners(
      () => {
        void refreshNotificationBadge().catch(() => {});
      },
      (response) => {
        void handleNotificationResponse(response);
      }
    );
    return () => {
      removeListeners();
    };
  }, [handleNotificationResponse]);

  // Handle cold-start notification tap after auth hydration settles so app/index.tsx redirect doesn't overwrite it
  useEffect(() => {
    if (authLoading || handledColdStartNotificationRef.current) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const lastResponse = await Notifications.getLastNotificationResponseAsync();
        if (cancelled || !lastResponse) return;
        handledColdStartNotificationRef.current = true;
        timer = setTimeout(() => {
          if (cancelled) return;
          void handleNotificationResponse(lastResponse).finally(() => {
            void Notifications.clearLastNotificationResponseAsync().catch(() => {});
          });
        }, 250);
      } catch (error) {
        console.warn('[App] Could not read last notification response:', error);
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [authLoading, handleNotificationResponse]);

  useEffect(() => {
    logAIConfiguration();
  }, []);

  useEffect(() => {
    if (!session?.user?.id) { void updateBadgeCount(0); return; }
    const refresh = () => { void refreshNotificationBadge().catch(() => {}); };
    refresh();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    const channel = supabase.channel(`notification-badge:${session.user.id}`).on('postgres_changes', {
      event: '*', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${session.user.id}`,
    }, refresh).subscribe();
    return () => { listener.remove(); void supabase.removeChannel(channel); };
  }, [session?.user?.id]);

  // Register for push notifications
  useEffect(() => {
    let isMounted = true;

    const cleanupPushToken = async () => {
      const existingToken = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      if (existingToken) {
        if (await removePushToken(existingToken)) await AsyncStorage.removeItem(PUSH_TOKEN_STORAGE_KEY);
      }
    };

    const setupNotifications = async () => {
      if (!session?.user?.id || !notificationsEnabled) {
        await cleanupPushToken();
        return;
      }

      const storedToken = await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY);
      const result = await registerForPushNotifications(session.user.id, deviceId || undefined);

      if (!isMounted) {
        return;
      }

      if (!result.success) {
        console.warn('[App] Push notification registration failed:', result.error);
        await cleanupPushToken();
        return;
      }

      const pushToken = result.token;
      if (storedToken && pushToken && storedToken !== pushToken) {
        await removePushToken(storedToken);
      }
      if (pushToken && pushToken !== storedToken) {
        await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, pushToken);
        console.log('[App] Push notifications registered successfully');
      }
    };

    setupNotifications();

    return () => {
      isMounted = false;
    };
  }, [session?.user?.id, deviceId, notificationsEnabled]);

  // Setup offline queue sync when network is restored
  useEffect(() => {
    const unsubscribe = setupNetworkListener((successful, failed) => {
      if (successful > 0) {
        lastV1FailedCountRef.current = null;
        Alert.alert(
          'Reports Synced',
          `${successful} offline report${successful > 1 ? 's' : ''} ${successful > 1 ? 'have' : 'has'} been successfully submitted.`,
          [{ text: 'OK' }]
        );
      }
      if (failed > 0) {
        if (failed !== lastV1FailedCountRef.current) {
          lastV1FailedCountRef.current = failed;
          Alert.alert(
            'Sync Issue',
            `${failed} report${failed > 1 ? 's' : ''} could not be submitted. They will be retried later.`,
            [{ text: 'OK' }]
          );
        }
      } else {
        lastV1FailedCountRef.current = null;
      }
    });

    // Check for pending reports on app start
    const checkPendingReports = async () => {
      const count = await getQueueCount();
      if (count > 0) {
        console.log(`Found ${count} pending offline reports`);
      }
    };
    checkPendingReports();

    return () => unsubscribe();
  }, []);

  // Global Agent K v2 offline queue adoption & replay
  useEffect(() => {
    const userId = session?.user?.id;
    const isAnonymous = Boolean(session?.user?.is_anonymous);
    const ownerScope = !userId || isAnonymous ? 'guest' : `user_${userId}`;
    let active = true;

    const replayGlobalV2 = async (assumeOnline = false) => {
      if (!active || !userId || v2ReplayInFlightRef.current) return;
      v2ReplayInFlightRef.current = true;
      try {
        if (ownerScope.startsWith('user_')) {
          await adoptGuestV2Operations(ownerScope);
        }
        if (!assumeOnline && !(await isOnline())) {
          return;
        }
        const report = await replayV2Queue(ownerScope, getAgentKV2Client());
        if (!active) return;
        if (report.sent.length > 0) {
          const count = report.sent.length;
          const references = report.sent.join(', ');
          Alert.alert(
            'Reports Synced',
            `${count} offline report${count > 1 ? 's' : ''} ${count > 1 ? 'have' : 'has'} been submitted (${references}).`,
            [{ text: 'OK' }]
          );
        }
      } catch (error) {
        console.warn('[App] Global Agent K v2 queue replay failed:', error);
      } finally {
        v2ReplayInFlightRef.current = false;
      }
    };

    void replayGlobalV2();

    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void replayGlobalV2();
      }
    });

    const unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      if (state.isConnected === true && state.isInternetReachable !== false && userId) {
        void replayGlobalV2(true);
      }
    });

    return () => {
      active = false;
      appStateSubscription.remove();
      unsubscribeNetInfo();
    };
  }, [session?.user?.id, session?.user?.is_anonymous]);

  return (
    <ReportDraftProvider>
      <LocationProvider>
        <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="screens/LoginScreen" />
          <Stack.Screen name="screens/SignUpScreen" />
          <Stack.Screen name="auth/callback" />
        </Stack>
        <StatusBar style="auto" />
        </ThemeProvider>
      </LocationProvider>
    </ReportDraftProvider>
  );
}

export default function RootLayout() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </LanguageProvider>
  );
}
