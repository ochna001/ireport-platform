import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { assertInsideCamarinesNorte } from '../../lib/geofence';

const PRESETS: Record<string, { lat: number; lon: number; label: string }> = {
  daet: { lat: 14.1127, lon: 122.9553, label: 'Daet' },
  labo: { lat: 14.0333, lon: 122.9167, label: 'Labo' },
  manila: { lat: 14.5995, lon: 120.9842, label: 'Manila' },
  naga: { lat: 13.625, lon: 123.185, label: 'Naga' },
  legazpi: { lat: 13.137, lon: 123.734, label: 'Legazpi' },
};

const TOGGLE_KEY = '@ireport_web_sim_enabled';

export interface SimState {
  enabled: boolean;
  lat: number;
  lon: number;
}

export interface SimLocationLike {
  coords: {
    latitude: number;
    longitude: number;
  };
}

interface Props {
  value: SimState;
  onChange: (next: SimState) => void;
}

export function loadSimState(): SimState {
  if (Platform.OS !== 'web' || typeof globalThis.localStorage === 'undefined') {
    return { enabled: false, lat: 14.1127, lon: 122.9553 };
  }

  try {
    const raw = globalThis.localStorage.getItem(TOGGLE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}

  return { enabled: false, lat: 14.1127, lon: 122.9553 };
}

export function saveSimState(state: SimState) {
  if (Platform.OS !== 'web' || typeof globalThis.localStorage === 'undefined') return;

  try {
    globalThis.localStorage.setItem(TOGGLE_KEY, JSON.stringify(state));
  } catch {}
}

export function computeOverrideLocation(
  platformOs: string,
  sim: SimState,
  real: { coords: { latitude: number; longitude: number } } | null,
): SimLocationLike | null {
  if (platformOs !== 'web' || !sim.enabled) return real;
  return {
    coords: { latitude: sim.lat, longitude: sim.lon },
  };
}

export default function WebChatSimulator({ value, onChange }: Props) {
  if (Platform.OS !== 'web') return null;

  const toggle = () => onChange({ ...value, enabled: !value.enabled });
  const setLat = (lat: string) => onChange({ ...value, lat: Number.parseFloat(lat) || 0 });
  const setLon = (lon: string) => onChange({ ...value, lon: Number.parseFloat(lon) || 0 });
  const applyPreset = (key: string) => {
    const preset = PRESETS[key];
    if (preset) onChange({ ...value, enabled: true, lat: preset.lat, lon: preset.lon });
  };

  const useBrowserGeo = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => onChange({ ...value, enabled: true, lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  let inside = true;
  let geoStatus = 'Inside CN - allowed';
  try {
    assertInsideCamarinesNorte(value.lat, value.lon);
  } catch {
    inside = false;
    geoStatus = 'Outside CN - blocked';
  }

  return (
    <View style={styles.wrapper}>
      <Pressable style={[styles.header, value.enabled && styles.headerEnabled]} onPress={toggle}>
        <Text style={styles.statusDot}>{value.enabled ? 'ON' : 'OFF'}</Text>
        <Text style={styles.title}>Simulator</Text>
        <Text style={styles.summary} numberOfLines={1}>
          {value.enabled ? `${value.lat.toFixed(4)}, ${value.lon.toFixed(4)}` : 'tap to enable location override'}
        </Text>
        <Text style={[styles.geoStatus, inside ? styles.inside : styles.outside]} numberOfLines={1}>
          {value.enabled ? geoStatus : ''}
        </Text>
      </Pressable>

      {value.enabled ? (
        <View style={styles.panel}>
          <View style={styles.presetRow}>
            {Object.entries(PRESETS).map(([key, preset]) => (
              <Pressable key={key} style={styles.presetButton} onPress={() => applyPreset(key)}>
                <Text style={styles.presetText}>{preset.label}</Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.inputRow}>
            <Text style={styles.label}>Lat</Text>
            <TextInput
              style={styles.input}
              value={String(value.lat)}
              onChangeText={setLat}
              keyboardType="decimal-pad"
            />
            <Text style={styles.label}>Lon</Text>
            <TextInput
              style={styles.input}
              value={String(value.lon)}
              onChangeText={setLon}
              keyboardType="decimal-pad"
            />
            <Pressable style={styles.geoButton} onPress={useBrowserGeo}>
              <Text style={styles.geoButtonText}>Use browser</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    zIndex: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: '#f8fafc',
  },
  headerEnabled: {
    backgroundColor: '#f0fdf4',
  },
  statusDot: {
    fontSize: 10,
    fontWeight: '800',
    color: '#166534',
  },
  title: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1e293b',
  },
  summary: {
    flex: 1,
    fontSize: 11,
    color: '#64748b',
  },
  geoStatus: {
    fontSize: 11,
    fontWeight: '700',
  },
  inside: {
    color: '#16a34a',
  },
  outside: {
    color: '#dc2626',
  },
  panel: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  presetButton: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 5,
    backgroundColor: '#fff',
  },
  presetText: {
    fontSize: 11,
    color: '#334155',
    fontWeight: '600',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  label: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '700',
  },
  input: {
    width: 92,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 4,
    fontSize: 12,
    color: '#0f172a',
  },
  geoButton: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  geoButtonText: {
    fontSize: 11,
    color: '#334155',
    fontWeight: '700',
  },
});
