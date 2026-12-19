import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveLocationFromCoordinates } from './geoUtils';

export interface DeviceLocationAddress {
  address: string;
  source: 'osm' | 'locality';
}

type Road = [name: string, points: [latitude: number, longitude: number][]];
let roads: Road[] | undefined;

function getRoads(): Road[] {
  if (!roads) {
    try {
      const data = readFileSync(join(__dirname, 'data', 'camarinesNorteOsmRoads.json'), 'utf8');
      roads = (JSON.parse(data) as { roads?: Road[] }).roads ?? [];
    } catch (error) {
      console.warn('[Admin] Offline OpenStreetMap roads could not be loaded:', error);
      roads = [];
    }
  }
  return roads;
}

function nearestNamedRoad(latitude: number, longitude: number): string | null {
  const metersPerDegree = 111_320;
  const metersPerLongitudeDegree = metersPerDegree * Math.cos(latitude * Math.PI / 180);
  let nearest: string | null = null;
  let bestDistanceSquared = 100 ** 2;

  for (const [name, points] of getRoads()) {
    for (let i = 1; i < points.length; i++) {
      const [fromLatitude, fromLongitude] = points[i - 1];
      const [toLatitude, toLongitude] = points[i];
      const x = (fromLongitude - longitude) * metersPerLongitudeDegree;
      const y = (fromLatitude - latitude) * metersPerDegree;
      const dx = (toLongitude - fromLongitude) * metersPerLongitudeDegree;
      const dy = (toLatitude - fromLatitude) * metersPerDegree;
      const lengthSquared = dx * dx + dy * dy;
      const along = lengthSquared ? Math.max(0, Math.min(1, -(x * dx + y * dy) / lengthSquared)) : 0;
      const distanceSquared = (x + along * dx) ** 2 + (y + along * dy) ** 2;

      if (distanceSquared < bestDistanceSquared) {
        nearest = name;
        bestDistanceSquared = distanceSquared;
      }
    }
  }
  return nearest;
}

export function lookupDeviceLocationAddress(coordinates: unknown): DeviceLocationAddress | null {
  const { latitude, longitude } = (coordinates || {}) as { latitude?: number; longitude?: number };
  if (typeof latitude !== 'number' || typeof longitude !== 'number' ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;

  const { municipality, barangay } = resolveLocationFromCoordinates(latitude, longitude);
  if (!municipality) return null;

  const locality = [barangay === municipality ? null : barangay, municipality, 'Camarines Norte'].filter(Boolean).join(', ');
  const road = nearestNamedRoad(latitude, longitude);
  return road ? { address: `Near ${road}, ${locality}`, source: 'osm' } : { address: locality, source: 'locality' };
}
