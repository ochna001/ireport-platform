import * as Location from 'expo-location';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

const CURRENT_POSITION_TIMEOUT_MS = 10_000;

interface LocationContextType {
  location: Location.LocationObject | null;
  loading: boolean;
  error: string | null;
  permissionDenied: boolean;
  refreshLocation: () => Promise<Location.LocationObject | null>;
}

const LocationContext = createContext<LocationContextType>({
  location: null,
  loading: true,
  error: null,
  permissionDenied: false,
  refreshLocation: async () => null,
});

export const useLocation = () => {
  return useContext(LocationContext);
};

async function getPositionWithFallback(): Promise<Location.LocationObject | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CURRENT_POSITION_TIMEOUT_MS);
    });
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      timedOut,
    ]);
    if (fresh) return fresh;
  } catch (err) {
    console.warn('[LocationProvider] getCurrentPositionAsync failed, falling back to last known:', err);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return Location.getLastKnownPositionAsync();
}

export const LocationProvider = ({ children }: { children: React.ReactNode }) => {
  const [location, setLocation] = useState<Location.LocationObject | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const watcherRef = useRef<Location.LocationSubscription | null>(null);
  const mountedRef = useRef(true);

  const ensureWatcher = useCallback(async () => {
    if (watcherRef.current || !mountedRef.current) return;
    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (status !== 'granted' || !mountedRef.current || watcherRef.current) return;
      const nextSubscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 30000, // Update every 30 seconds
          distanceInterval: 50, // Or when moved 50 meters
        },
        (newLocation) => {
          if (mountedRef.current) setLocation(newLocation);
        },
      );
      if (!mountedRef.current) {
        nextSubscription.remove();
        return;
      }
      watcherRef.current = nextSubscription;
    } catch (err) {
      console.error('[LocationProvider] Error starting location watcher:', err);
    }
  }, []);

  const fetchLocation = useCallback(async (): Promise<Location.LocationObject | null> => {
    try {
      setLoading(true);
      setError(null);

      // Check/request permission
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setPermissionDenied(true);
        setError('Location permission denied');
        setLoading(false);
        return null;
      }

      setPermissionDenied(false);
      // Start live watcher if permission was granted after initial mount
      void ensureWatcher();

      // Get current location with timeout fallback to last known position
      const loc = await getPositionWithFallback();
      if (!loc) {
        setError('Could not determine location. Move outdoors or retry.');
        return null;
      }

      if (mountedRef.current) setLocation(loc);
      console.log('[LocationProvider] Location fetched:', loc.coords.latitude, loc.coords.longitude);
      return loc;
    } catch (err: any) {
      console.error('[LocationProvider] Error fetching location:', err);
      setError(err.message || 'Failed to get location');
      return null;
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [ensureWatcher]);

  // Fetch location on app startup
  useEffect(() => {
    mountedRef.current = true;
    void fetchLocation();

    return () => {
      mountedRef.current = false;
      if (watcherRef.current) {
        watcherRef.current.remove();
        watcherRef.current = null;
      }
    };
  }, [fetchLocation]);

  const refreshLocation = useCallback(async (): Promise<Location.LocationObject | null> => {
    return fetchLocation();
  }, [fetchLocation]);

  return (
    <LocationContext.Provider value={{ location, loading, error, permissionDenied, refreshLocation }}>
      {children}
    </LocationContext.Provider>
  );
};
