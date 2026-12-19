import AsyncStorage from '@react-native-async-storage/async-storage';
import { Session } from '@supabase/supabase-js';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

const getNetInfo = (): typeof import('@react-native-community/netinfo').default | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@react-native-community/netinfo');
    return mod?.default ?? mod ?? null;
  } catch {
    return null;
  }
};

interface AuthContextType {
  session: Session | null;
  loading: boolean;
  isAnonymous: boolean;
  isGuestMode: boolean;
  isOffline: boolean;
  deviceId: string | null;
  signInAnonymously: () => Promise<void>;
  enterGuestMode: () => Promise<void>;
  exitGuestMode: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({ 
  session: null, 
  loading: true, 
  isAnonymous: false,
  isGuestMode: false,
  isOffline: false,
  deviceId: null,
  signInAnonymously: async () => {},
  enterGuestMode: async () => {},
  exitGuestMode: async () => {},
});

export const useAuth = () => {
  return useContext(AuthContext);
};

const DEVICE_ID_KEY = '@device_id';
const GUEST_SESSION_KEY = '@guest_session_id';

const generateDeviceId = (): string => {
  return `device_${Date.now()}_${Math.random().toString(36).substring(2, 15)}`;
};

const GUEST_MODE_KEY = '@guest_mode';

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [isGuestMode, setIsGuestMode] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const anonSignInPromiseRef = useRef<Promise<void> | null>(null);
  const offlineRecoveryInFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    let authRevision = 0;
    const initAuth = async () => {
      const restoreRevision = authRevision;
      let wasGuestMode = false;
      try {
        let storedDeviceId = await AsyncStorage.getItem(DEVICE_ID_KEY);
        if (!storedDeviceId) {
          storedDeviceId = generateDeviceId();
          await AsyncStorage.setItem(DEVICE_ID_KEY, storedDeviceId);
        }
        if (!active) return;
        setDeviceId(storedDeviceId);
        wasGuestMode = await AsyncStorage.getItem(GUEST_MODE_KEY) === 'true';
        if (!isSupabaseConfigured) {
          if (active) {
            setIsOffline(true);
            setIsGuestMode(wasGuestMode);
          }
          return;
        }
        let sessionTimeout: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          supabase.auth.getSession(),
          new Promise<never>((_, reject) => {
            sessionTimeout = setTimeout(() => reject(new Error('Session check timeout')), 5000);
          }),
        ]).finally(() => {
          if (sessionTimeout) clearTimeout(sessionTimeout);
        });
        if (result.error) throw result.error;
        if (!active || authRevision !== restoreRevision) return;
        const restored = result.data.session;
        setSession(restored);
        setIsAnonymous(restored?.user.is_anonymous || false);
        setIsGuestMode(wasGuestMode && !restored);
        setIsOffline(false);
        if (restored?.user.is_anonymous) {
          await AsyncStorage.setItem(GUEST_SESSION_KEY, restored.user.id);
        }
      } catch (error) {
        console.warn('Could not restore authentication:', error);
        if (active && authRevision === restoreRevision) {
          setIsOffline(true);
          setIsGuestMode(wasGuestMode);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void initAuth();

    const { data: authListener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      if (event !== 'INITIAL_SESSION') authRevision += 1;
      setSession(nextSession);
      setIsAnonymous(nextSession?.user.is_anonymous || false);
      // INITIAL_SESSION with no session must not erase a persisted browsing guest.
      if (event === 'SIGNED_OUT') {
        setIsGuestMode(false);
        void AsyncStorage.multiRemove([GUEST_MODE_KEY, GUEST_SESSION_KEY])
          .catch(error => console.warn('Could not clear guest state:', error));
      } else if (nextSession && !nextSession.user.is_anonymous) {
        setIsGuestMode(false);
        void AsyncStorage.removeItem(GUEST_MODE_KEY)
          .catch(error => console.warn('Could not clear guest mode:', error));
      }
      if (event !== 'INITIAL_SESSION') setIsOffline(false);
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  // Recover from a cold-start offline timeout once connectivity returns or the app foregrounds.
  useEffect(() => {
    if (!isOffline || !isSupabaseConfigured) return;
    let active = true;

    const recoverSession = async () => {
      if (!active || offlineRecoveryInFlightRef.current) return;
      offlineRecoveryInFlightRef.current = true;
      try {
        let sessionTimeout: ReturnType<typeof setTimeout> | undefined;
        const result = await Promise.race([
          supabase.auth.getSession(),
          new Promise<never>((_, reject) => {
            sessionTimeout = setTimeout(() => reject(new Error('Session recovery timeout')), 5000);
          }),
        ]).finally(() => {
          if (sessionTimeout) clearTimeout(sessionTimeout);
        });
        if (result.error) throw result.error;
        if (!active) return;
        const restored = result.data.session;
        const wasGuestMode = await AsyncStorage.getItem(GUEST_MODE_KEY) === 'true';
        if (!active) return;
        setSession(restored);
        setIsAnonymous(restored?.user.is_anonymous || false);
        setIsGuestMode(wasGuestMode && !restored);
        setIsOffline(false);
        if (restored?.user.is_anonymous) {
          await AsyncStorage.setItem(GUEST_SESSION_KEY, restored.user.id);
        }
      } catch (error) {
        console.warn('Could not recover authentication:', error);
      } finally {
        offlineRecoveryInFlightRef.current = false;
      }
    };

    const netInfo = getNetInfo();
    const unsubscribeNetInfo = typeof netInfo?.addEventListener === 'function'
      ? netInfo.addEventListener((state) => {
          if (state.isConnected === true && state.isInternetReachable !== false) {
            void recoverSession();
          }
        })
      : undefined;

    const appStateSubscription = typeof AppState?.addEventListener === 'function'
      ? AppState.addEventListener('change', (nextState) => {
          if (nextState === 'active') {
            void recoverSession();
          }
        })
      : undefined;

    return () => {
      active = false;
      unsubscribeNetInfo?.();
      appStateSubscription?.remove?.();
    };
  }, [isOffline]);

  const signInAnonymously = async () => {
    if (anonSignInPromiseRef.current) {
      return anonSignInPromiseRef.current;
    }

    const pending = (async () => {
      // If Supabase is not configured, just enter guest mode
      if (!isSupabaseConfigured) {
        console.log('Supabase not configured - entering offline guest mode');
        setIsGuestMode(true);
        setIsAnonymous(true);
        await AsyncStorage.setItem(GUEST_MODE_KEY, 'true');
        return;
      }

      const existing = await supabase.auth.getSession().catch(() => null);
      if (existing?.data?.session) {
        setSession(existing.data.session);
        setIsAnonymous(existing.data.session.user.is_anonymous || false);
        setIsGuestMode(false);
        if (existing.data.session.user.is_anonymous) {
          await AsyncStorage.setItem(GUEST_SESSION_KEY, existing.data.session.user.id);
        }
        await AsyncStorage.removeItem(GUEST_MODE_KEY);
        return;
      }

      const { data, error } = await supabase.auth.signInAnonymously({
        options: {
          data: {
            device_id: deviceId,
          }
        }
      });
      if (!error && data.session) {
        setSession(data.session);
        setIsAnonymous(true);
        setIsGuestMode(false); // No longer in guest mode, now have actual session
        // Store guest session for tracking
        await AsyncStorage.setItem(GUEST_SESSION_KEY, data.session.user.id);
        await AsyncStorage.removeItem(GUEST_MODE_KEY);
      } else if (error) {
        console.error('Anonymous sign-in error:', error);
        throw error;
      } else {
        throw new Error('Guest sign-in did not create a session. Please try again.');
      }
    })().finally(() => {
      anonSignInPromiseRef.current = null;
    });

    anonSignInPromiseRef.current = pending;
    return pending;
  };

  // Enter guest mode without creating a Supabase session
  // This allows browsing the app without cluttering auth table
  const enterGuestMode = async () => {
    await AsyncStorage.setItem(GUEST_MODE_KEY, 'true');
    setIsGuestMode(true);
  };

  const exitGuestMode = async () => {
    await AsyncStorage.removeItem(GUEST_MODE_KEY);
    setIsGuestMode(false);
  };

  return (
    <AuthContext.Provider value={{ session, loading, isAnonymous, isGuestMode, isOffline, deviceId, signInAnonymously, enterGuestMode, exitGuestMode }}>
      {children}
    </AuthContext.Provider>
  );
};
