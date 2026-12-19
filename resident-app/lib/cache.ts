import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

type CacheEntry<T> = { value: T; expiresAt: number };
const cacheStorage = Platform.OS === 'web'
  ? {
      getItem: (key: string) => AsyncStorage.getItem(key),
      setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
      removeItem: (key: string) => AsyncStorage.removeItem(key),
    }
  : {
      getItem: (key: string) => SecureStore.getItemAsync(key),
      setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
      removeItem: (key: string) => SecureStore.deleteItemAsync(key),
    };

export async function getCachedJson<T>(key: string, maxAgeMs: number): Promise<T | null> {
  try {
    const cacheKey = `@cache:${key}`;
    const raw = await cacheStorage.getItem(cacheKey);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry<T>;
    if (!entry || entry.expiresAt <= Date.now()) {
      await cacheStorage.removeItem(cacheKey);
      return null;
    }
    return entry.value;
  } catch {
    return null;
  }
}

export async function setCachedJson<T>(key: string, value: T, ttlMs = 5 * 60_000): Promise<void> {
  try {
    await cacheStorage.setItem(`@cache:${key}`, JSON.stringify({ value, expiresAt: Date.now() + ttlMs }));
  } catch {
    // Cache failures must never block the primary request.
  }
}
