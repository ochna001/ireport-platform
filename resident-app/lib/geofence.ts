import { CAMARINES_NORTE_BOUNDARY } from './camarinesNorteBoundary';

type Ring = readonly (readonly [number, number])[];
type Polygon = readonly Ring[];
type MultiPolygon = readonly Polygon[];

const CAMARINES_NORTE_BOUNDS = {
  minLatitude: 13.77,
  maxLatitude: 14.5,
  minLongitude: 122.28,
  maxLongitude: 123.12,
};

export const CAMARINES_NORTE_GEOFENCE_ERROR =
  'Emergency reports can only be submitted from inside Camarines Norte.';

function isPointOnSegment(
  latitude: number,
  longitude: number,
  start: readonly [number, number],
  end: readonly [number, number]
) {
  const [startLongitude, startLatitude] = start;
  const [endLongitude, endLatitude] = end;
  const cross = (latitude - startLatitude) * (endLongitude - startLongitude)
    - (longitude - startLongitude) * (endLatitude - startLatitude);

  if (Math.abs(cross) > 1e-10) return false;

  return longitude >= Math.min(startLongitude, endLongitude)
    && longitude <= Math.max(startLongitude, endLongitude)
    && latitude >= Math.min(startLatitude, endLatitude)
    && latitude <= Math.max(startLatitude, endLatitude);
}

function isPointInRing(latitude: number, longitude: number, ring: Ring) {
  let inside = false;

  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const current = ring[i];
    const previous = ring[j];

    if (isPointOnSegment(latitude, longitude, previous, current)) {
      return true;
    }

    const [currentLongitude, currentLatitude] = current;
    const [previousLongitude, previousLatitude] = previous;
    const intersects = currentLatitude > latitude !== previousLatitude > latitude
      && longitude < ((previousLongitude - currentLongitude) * (latitude - currentLatitude))
        / (previousLatitude - currentLatitude) + currentLongitude;

    if (intersects) inside = !inside;
  }

  return inside;
}

function isPointInPolygon(latitude: number, longitude: number, polygon: Polygon) {
  if (polygon.length === 0 || !isPointInRing(latitude, longitude, polygon[0])) {
    return false;
  }

  for (let i = 1; i < polygon.length; i++) {
    if (isPointInRing(latitude, longitude, polygon[i])) {
      return false;
    }
  }

  return true;
}

export function isInsideCamarinesNorte(latitude: number, longitude: number) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return false;
  }

  if (
    latitude < CAMARINES_NORTE_BOUNDS.minLatitude
    || latitude > CAMARINES_NORTE_BOUNDS.maxLatitude
    || longitude < CAMARINES_NORTE_BOUNDS.minLongitude
    || longitude > CAMARINES_NORTE_BOUNDS.maxLongitude
  ) {
    return false;
  }

  return (CAMARINES_NORTE_BOUNDARY.coordinates as MultiPolygon).some((polygon) =>
    isPointInPolygon(latitude, longitude, polygon)
  );
}

export function assertInsideCamarinesNorte(latitude: number, longitude: number) {
  if (!isInsideCamarinesNorte(latitude, longitude)) {
    throw new Error(CAMARINES_NORTE_GEOFENCE_ERROR);
  }
}
