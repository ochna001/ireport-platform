import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import 'react-native-url-polyfill/auto';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

// Flag to check if Supabase is configured
export const isSupabaseConfigured = !!(supabaseUrl && supabaseAnonKey);

const SECURE_STORE_CHUNK_SIZE = 1800;
const secureStorageKeyLocks = new Map<string, Promise<void>>();

const withSecureStorageKeyLock = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
  const previous = secureStorageKeyLocks.get(key) ?? Promise.resolve();
  const current = previous.then(fn, fn);
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  secureStorageKeyLocks.set(key, tail);
  void tail.finally(() => {
    if (secureStorageKeyLocks.get(key) === tail) {
      secureStorageKeyLocks.delete(key);
    }
  });
  return current;
};

const secureStorage = {
  getItem: async (key: string): Promise<string | null> =>
    withSecureStorageKeyLock(key, async () => {
      const chunkCountRaw = await SecureStore.getItemAsync(`${key}__chunk_count`);
      if (chunkCountRaw) {
        const chunkCount = parseInt(chunkCountRaw, 10);
        if (!Number.isNaN(chunkCount) && chunkCount > 0) {
          const chunks: string[] = [];
          for (let i = 0; i < chunkCount; i++) {
            const chunk = await SecureStore.getItemAsync(`${key}__chunk_${i}`);
            if (chunk === null) return null;
            chunks.push(chunk);
          }
          return chunks.join('');
        }
      }
      return SecureStore.getItemAsync(key);
    }),
  setItem: async (key: string, value: string): Promise<void> =>
    withSecureStorageKeyLock(key, async () => {
      const prevCountRaw = await SecureStore.getItemAsync(`${key}__chunk_count`);
      const prevCount = prevCountRaw ? parseInt(prevCountRaw, 10) : 0;

      if (value.length <= SECURE_STORE_CHUNK_SIZE) {
        await SecureStore.setItemAsync(key, value);
        if (prevCount > 0) {
          await SecureStore.deleteItemAsync(`${key}__chunk_count`);
          for (let i = 0; i < prevCount; i++) {
            await SecureStore.deleteItemAsync(`${key}__chunk_${i}`);
          }
        }
        return;
      }

      const totalChunks = Math.ceil(value.length / SECURE_STORE_CHUNK_SIZE);
      for (let i = 0; i < totalChunks; i++) {
        const slice = value.slice(i * SECURE_STORE_CHUNK_SIZE, (i + 1) * SECURE_STORE_CHUNK_SIZE);
        await SecureStore.setItemAsync(`${key}__chunk_${i}`, slice);
      }
      await SecureStore.setItemAsync(`${key}__chunk_count`, String(totalChunks));
      await SecureStore.deleteItemAsync(key).catch(() => {});
      for (let i = totalChunks; i < prevCount; i++) {
        await SecureStore.deleteItemAsync(`${key}__chunk_${i}`).catch(() => {});
      }
    }),
  removeItem: async (key: string): Promise<void> =>
    withSecureStorageKeyLock(key, async () => {
      const chunkCountRaw = await SecureStore.getItemAsync(`${key}__chunk_count`);
      if (chunkCountRaw) {
        const chunkCount = parseInt(chunkCountRaw, 10);
        if (!Number.isNaN(chunkCount) && chunkCount > 0) {
          for (let i = 0; i < chunkCount; i++) {
            await SecureStore.deleteItemAsync(`${key}__chunk_${i}`).catch(() => {});
          }
        }
        await SecureStore.deleteItemAsync(`${key}__chunk_count`).catch(() => {});
      }
      await SecureStore.deleteItemAsync(key).catch(() => {});
    }),
};

// Keep auth tokens in OS-protected storage on native; use browser storage on web.
const storage = Platform.OS === 'web' ? undefined : secureStorage;

// Create a mock client for offline mode when credentials are missing
const createMockClient = (): SupabaseClient => {
  const mockResponse = { data: null, error: { message: 'Supabase not configured - running in offline mode' } };
  const mockAuth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    signInWithPassword: async () => mockResponse,
    signUp: async () => mockResponse,
    signOut: async () => ({ error: null }),
    signInAnonymously: async () => mockResponse,
  };
  
  const mockQueryResult = Promise.resolve({ data: null, error: null, count: 0 });
  
  const mockQuery: any = () => {
    const chainable: any = {
      select: () => chainable,
      insert: () => chainable,
      update: () => chainable,
      delete: () => chainable,
      upsert: () => chainable,
      eq: () => chainable,
      neq: () => chainable,
      gt: () => chainable,
      gte: () => chainable,
      lt: () => chainable,
      lte: () => chainable,
      like: () => chainable,
      ilike: () => chainable,
      is: () => chainable,
      in: () => chainable,
      not: () => chainable,
      or: () => chainable,
      and: () => chainable,
      order: () => chainable,
      limit: () => chainable,
      range: () => chainable,
      match: () => chainable,
      filter: () => chainable,
      contains: () => chainable,
      containedBy: () => chainable,
      single: () => mockQueryResult,
      maybeSingle: () => mockQueryResult,
      then: (resolve: any) => resolve({ data: [], error: null, count: 0 }),
      catch: () => mockQueryResult,
    };
    return chainable;
  };

  return {
    auth: mockAuth,
    from: () => mockQuery(),
    storage: {
      from: () => ({
        upload: async () => ({ data: null, error: { message: 'Offline mode' } }),
        getPublicUrl: () => ({ data: { publicUrl: '' } }),
      }),
    },
  } as unknown as SupabaseClient;
};

// Export the real client if configured, otherwise export mock client
export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        storage: storage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    })
  : createMockClient();

// Refresh Supabase auth tokens reliably after long background intervals on native.
if (
  isSupabaseConfigured
  && Platform.OS !== 'web'
  && typeof AppState?.addEventListener === 'function'
) {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void supabase.auth.startAutoRefresh();
    } else {
      void supabase.auth.stopAutoRefresh();
    }
  });
}

// Log warning if running in offline mode
if (!isSupabaseConfigured) {
  console.warn('⚠️ Supabase credentials not found. Running in offline mode. Reports will be saved locally.');
}
