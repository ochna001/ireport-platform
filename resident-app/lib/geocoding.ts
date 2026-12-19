/**
 * Geocoding Utilities
 * 
 * Provides functions for reverse geocoding using Google Maps Geocoding API
 * and formatting addresses for Philippine locations.
 */

import * as Location from 'expo-location';
import { isInsideCamarinesNorte } from './geofence';

// Google Maps API Key from environment variable
const GOOGLE_MAPS_API_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || '';
const NEARBY_RADIUS_STEPS_M = [10, 20, 50] as const;

type GoogleAddressComponent = {
  long_name: string;
  short_name: string;
  types: string[];
};

type GoogleGeocodeResult = {
  formatted_address?: string;
  address_components?: GoogleAddressComponent[];
  geometry?: { location?: { lat: number; lng: number } };
};

type NearbyPlace = {
  place_id?: string;
  name?: string;
  types?: string[];
  rating?: number;
  user_ratings_total?: number;
  business_status?: string;
  geometry?: {
    location?: {
      lat?: number;
      lng?: number;
    };
  };
  _matchedRadius?: number;
};

export interface GeocodedAddress {
  street: string | null;
  postalCode: string | null;
  streetNumber: string | null;
  region: string | null;
  name: string | null;
  district: string | null;
  country: string | null;
  isoCountryCode: string | null;
  formattedAddress: string | null;
  subregion: string | null;
  timezone: string | null;
  city: string | null;
}

/** Check provider metadata, not language/diacritics in a resident's landmark. */
export function isAddressConsistentWithPin(
  address: Partial<GeocodedAddress>, latitude: number, longitude: number,
): boolean {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || latitude < 4 || latitude > 22 || longitude < 116 || longitude > 127) return false;
  const code = address.isoCountryCode?.trim().toUpperCase();
  if (code && code !== 'PH') return false;
  if (!code && address.country && !/^(?:philippines|pilipinas)$/i.test(address.country.trim())) return false;
  const areas = [address.subregion, address.region, address.district, address.formattedAddress];
  const inProvince = isInsideCamarinesNorte(latitude, longitude);
  const namesProvince = areas.some(value => /\bcamarines\s+norte\b/i.test(value || ''));
  if (inProvince || namesProvince) return inProvince && namesProvince;
  return code === 'PH' || /^(?:philippines|pilipinas)$/i.test(address.country || '');
}

function googleResultMatchesPin(result: GoogleGeocodeResult, latitude: number, longitude: number): boolean {
  const components = result.address_components || [];
  const point = result.geometry?.location;
  if (point && (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)
    || distanceMeters({ lat: latitude, lng: longitude }, point) > 2000)) return false;
  return isAddressConsistentWithPin({
    isoCountryCode: getShortComponent(components, 'country'), country: getComponent(components, 'country'),
    subregion: getComponent(components, 'administrative_area_level_2'),
    region: getComponent(components, 'administrative_area_level_1'),
    formattedAddress: result.formatted_address || null,
  }, latitude, longitude);
}

function firstAvailable(values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (value && value.trim()) return value.trim();
  }
  return null;
}

function getComponent(components: GoogleAddressComponent[], type: string): string | null {
  const component = components.find((c) => c.types.includes(type));
  return component?.long_name || null;
}

function getShortComponent(components: GoogleAddressComponent[], type: string): string | null {
  const component = components.find((c) => c.types.includes(type));
  return component?.short_name || null;
}

function joinUnique(parts: Array<string | null | undefined>): string {
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const part of parts) {
    if (!part) continue;
    const normalized = part.replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(normalized);
    }
  }

  return cleaned.join(', ');
}

async function reverseGeocodeWithDevice(latitude: number, longitude: number): Promise<GeocodedAddress | null> {
  const [native] = await Location.reverseGeocodeAsync({ latitude, longitude });
  if (!native || !isAddressConsistentWithPin(native, latitude, longitude)) return null;
  // Android may return barangay/street information only in formattedAddress.
  // Rebuilding it from city/region alone discards those details.
  const formattedAddress = native.formattedAddress?.trim() || joinUnique([
    native.name, native.streetNumber, native.street, native.district,
    native.city, native.subregion, native.region,
  ]);
  return formattedAddress ? { ...native, formattedAddress } : null;
}

function hasPremiseOrEstablishment(components: GoogleAddressComponent[]): boolean {
  return Boolean(getComponent(components, 'premise') || getComponent(components, 'establishment'));
}

function isGenericAdministrativeCandidate(types: string[]): boolean {
  const genericTypes = new Set([
    'political',
    'locality',
    'administrative_area_level_1',
    'administrative_area_level_2',
    'administrative_area_level_3',
    'administrative_area_level_4',
    'country',
    'postal_code',
    'route',
    'intersection',
  ]);

  return types.length > 0 && types.every((t) => genericTypes.has(t));
}

function isLandmarkCandidate(types: string[]): boolean {
  const landmarkTypes = new Set([
    'premise',
    'establishment',
    'point_of_interest',
    'school',
    'church',
    'university',
    'hospital',
    'store',
    'shopping_mall',
    'restaurant',
  ]);

  return types.some((t) => landmarkTypes.has(t));
}

function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  return 2 * R * Math.asin(Math.sqrt(h));
}

function scoreNearbyCandidate(candidate: NearbyPlace, pin: { lat: number; lng: number }): number {
  const lat = candidate.geometry?.location?.lat;
  const lng = candidate.geometry?.location?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number') return -Infinity;

  const distance = distanceMeters(pin, { lat, lng });
  if (!Number.isFinite(distance) || distance > 75) return -Infinity;
  const types = candidate.types || [];
  const matchedRadius = candidate._matchedRadius || 50;

  let score = 0;
  if (types.includes('premise')) score += 30;
  if (types.includes('establishment')) score += 20;
  if (types.includes('point_of_interest')) score += 10;
  if (isLandmarkCandidate(types)) score += 15;
  if (isGenericAdministrativeCandidate(types)) score -= 40;
  if (candidate.business_status === 'OPERATIONAL') score += 5;
  if (typeof candidate.rating === 'number') score += Math.min(candidate.rating, 5);
  if (typeof candidate.user_ratings_total === 'number') {
    score += Math.min(candidate.user_ratings_total / 100, 5);
  }

  score += Math.max(0, 20 - distance);
  score += Math.max(0, 60 - matchedRadius) / 3;
  return score;
}

async function fetchJson(url: string, timeoutMs = 12000): Promise<any> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchNearbyPlaces(latitude: number, longitude: number, radius: number): Promise<NearbyPlace[]> {
  const url =
    `https://maps.googleapis.com/maps/api/place/nearbysearch/json` +
    `?location=${latitude},${longitude}` +
    `&radius=${radius}` +
    `&key=${GOOGLE_MAPS_API_KEY}`;

  const data = await fetchJson(url, 10000);
  if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') return [];
  return Array.isArray(data.results) ? (data.results as NearbyPlace[]) : [];
}

async function fetchPlaceName(placeId: string): Promise<string> {
  const url =
    `https://maps.googleapis.com/maps/api/place/details/json` +
    `?place_id=${encodeURIComponent(placeId)}` +
    `&fields=name,types` +
    `&key=${GOOGLE_MAPS_API_KEY}`;

  const data = await fetchJson(url, 10000);
  if (data.status !== 'OK') return '';
  return data.result?.name || '';
}

async function findBestNearbyPlaceName(latitude: number, longitude: number): Promise<string> {
  const candidateMap = new Map<string, NearbyPlace>();

  for (const radius of NEARBY_RADIUS_STEPS_M) {
    const results = await fetchNearbyPlaces(latitude, longitude, radius);

    for (const result of results) {
      if (!result.place_id || !result.name) continue;

      const types = result.types || [];
      if (isGenericAdministrativeCandidate(types)) continue;

      const existing = candidateMap.get(result.place_id);
      if (!existing || radius < (existing._matchedRadius || 999)) {
        candidateMap.set(result.place_id, { ...result, _matchedRadius: radius });
      }
    }
  }

  const candidates = Array.from(candidateMap.values());
  if (!candidates.length) return '';

  const landmarkFirst = candidates.filter((c) => isLandmarkCandidate(c.types || []));
  const pool = landmarkFirst.length > 0 ? landmarkFirst : candidates;

  const ranked = pool
    .map((candidate) => ({ candidate, score: scoreNearbyCandidate(candidate, { lat: latitude, lng: longitude }) }))
    .sort((a, b) => b.score - a.score);

  const best = ranked.find(item => Number.isFinite(item.score))?.candidate;
  if (!best?.place_id) return best?.name || '';

  const detailedName = await fetchPlaceName(best.place_id);
  return detailedName || best.name || '';
}

/**
 * Reverse geocode coordinates using Google Maps Geocoding API
 * 
 * @param latitude - Latitude coordinate
 * @param longitude - Longitude coordinate
 * @returns Promise<GeocodedAddress> - Formatted address object
 */
export async function reverseGeocodeWithGoogle(
  latitude: number,
  longitude: number,
  retries = 3
): Promise<GeocodedAddress> {
  try {
    if (!GOOGLE_MAPS_API_KEY) {
      throw new Error('Missing Google Maps API key');
    }

    const data = await fetchJson(
      `https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&language=en&region=ph&key=${GOOGLE_MAPS_API_KEY}`,
      15000
    );

    if (data.status !== 'OK' || !data.results || data.results.length === 0) {
      throw new Error(`Geocoding failed: ${data.status}`);
    }

    // Choose one detailed, geographically consistent result. Mixing every
    // result's components can join a local landmark to a foreign street/city.
    const detail = (item: GoogleGeocodeResult) => (item.address_components || [])
      .reduce((score, part) => score + (part.types.some(type =>
        ['premise', 'establishment', 'route', 'sublocality_level_1', 'administrative_area_level_4'].includes(type)) ? 1 : 0), 0);
    const result = (data.results as GoogleGeocodeResult[])
      .filter(item => googleResultMatchesPin(item, latitude, longitude))
      .sort((a, b) => detail(b) - detail(a))[0];
    if (!result) throw new Error('No address matched the incident area');
    const components = result.address_components || [];

    const street = getComponent(components, 'route');
    const postalCode = getComponent(components, 'postal_code');
    const streetNumber = getComponent(components, 'street_number');
    const region = getComponent(components, 'administrative_area_level_1');
    const district = getComponent(components, 'administrative_area_level_2');
    const subregion = getComponent(components, 'administrative_area_level_3');
    const country = getComponent(components, 'country');
    const isoCountryCode = getShortComponent(components, 'country');
    const city = firstAvailable([
      getComponent(components, 'locality'),
      getComponent(components, 'administrative_area_level_3'),
      getComponent(components, 'administrative_area_level_2'),
    ]);

    const barangay = firstAvailable([
      getComponent(components, 'sublocality_level_1'),
      getComponent(components, 'administrative_area_level_4'),
      getComponent(components, 'sublocality'),
      getComponent(components, 'neighborhood'),
    ]);

    const purokOrSitio = firstAvailable([
      getComponent(components, 'sublocality_level_3'),
      getComponent(components, 'sublocality_level_2'),
      getComponent(components, 'neighborhood'),
      getComponent(components, 'colloquial_area'),
    ]);

    const premise = getComponent(components, 'premise');
    const establishment = getComponent(components, 'establishment');

    if (!barangay && !street && !premise && !establishment) {
      try {
        const native = await reverseGeocodeWithDevice(latitude, longitude);
        const areaParts = new Set([city, region, district, subregion, country]
          .filter(Boolean).map((part) => part!.toLowerCase()));
        const hasExtraDetail = native?.formattedAddress?.split(',').some((part) => {
          const value = formatPhilippineAddress(part).toLowerCase().trim();
          return value && value !== 'address not found' && !areaParts.has(value);
        });
        if (native && hasExtraDetail) return native;
      } catch {
        // Keep the available Google address if the device cannot improve it.
      }
    }

    let placeName = '';
    if (!hasPremiseOrEstablishment(components)) {
      try {
        placeName = await findBestNearbyPlaceName(latitude, longitude);
      } catch (nearbyError) {
        console.warn('Nearby place fallback failed:', nearbyError);
      }
    }

    const streetOrBuilding = joinUnique([
      premise,
      establishment,
      [streetNumber, street].filter(Boolean).join(' ').trim(),
    ]);

    const preferredFormattedAddress = joinUnique([
      placeName,
      streetOrBuilding,
      purokOrSitio,
      barangay,
      city,
      district,
      region,
    ]);

    const fallbackAddress = joinUnique([barangay, city, region]);
    const finalFormattedAddress =
      preferredFormattedAddress ||
      fallbackAddress ||
      result.formatted_address ||
      `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;

    const name =
      placeName ||
      barangay ||
      getComponent(components, 'neighborhood') ||
      getComponent(components, 'locality');

    return {
      street,
      postalCode,
      streetNumber,
      region,
      name,
      district,
      country,
      isoCountryCode,
      formattedAddress: finalFormattedAddress,
      subregion,
      timezone: null,
      city,
    };
  } catch (err: any) {
    // Only log non-abort errors to reduce console noise
    if (err.name !== 'AbortError') {
      console.error('Google Geocoding error:', err);
    }
    
    // Retry on network errors or timeouts with exponential backoff
    if (retries > 0 && (err.name === 'AbortError' || err.message?.includes('Network request failed') || err.message?.includes('Aborted'))) {
      const delay = (4 - retries) * 1500; // 1.5s, 3s, 4.5s backoff
      console.log(`Geocoding timeout/error, retrying in ${delay/1000}s... (${retries} attempts left)`);
      await new Promise(resolve => setTimeout(resolve, delay));
      return reverseGeocodeWithGoogle(latitude, longitude, retries - 1);
    }
    
    // The device geocoder can still provide a readable address when Google's
    // HTTP API is unavailable (for example, because of key restrictions).
    try {
      const native = await reverseGeocodeWithDevice(latitude, longitude);
      if (native) return native;
    } catch {
      // Keep the map coordinates available if both address services fail.
    }
    // Return fallback address instead of throwing - user can manually search
    console.warn('Geocoding failed after retries, user can search manually');
    return {
      street: null,
      postalCode: null,
      streetNumber: null,
      region: null,
      name: `Location: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
      district: null,
      country: null,
      isoCountryCode: null,
      formattedAddress: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
      subregion: null,
      timezone: null,
      city: null,
    };
  }
}

// Alias for backward compatibility
export const reverseGeocodeWithOSM = reverseGeocodeWithGoogle;

/**
 * Format OSM address for display in the Philippines
 * Removes unnecessary parts like "Bicol Region", postal codes, and "Philippines"
 * 
 * @param formattedAddress - The display_name from Nominatim
 * @returns Cleaned address string
 */
export function isCoordinateAddress(address: string | null | undefined): boolean {
  return /^\s*(?:Location:\s*)?-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/i.test(address || '');
}

export function formatPhilippineAddress(formattedAddress: string | null): string {
  if (!formattedAddress) return 'Address not found';
  if (isCoordinateAddress(formattedAddress)) return formattedAddress.trim();

  let address = formattedAddress;

  // Remove Plus Codes like "4X55+QH4" at the start or as a segment
  address = address.replace(/^\s*[A-Z0-9]{4}\+[A-Z0-9]{2,}\s*,?\s*/i, '');
  address = address.replace(/(^|,\s*)[A-Z0-9]{4}\+[A-Z0-9]{2,}(?=,|$)/gi, '$1');
  
  // Remove "Bicol Region" or just "Bicol" (regional name not needed)
  address = address.replace(/,?\s*Bicol\s*Region\s*/gi, '');
  address = address.replace(/,?\s*Bicol\s*/gi, '');
  
  // Remove postal code patterns (4 digits)
  address = address.replace(/(^|[\s,])\d{4}(?=\s|,|$)/g, '$1');
  
  // Remove country name at the end
  address = address.replace(/,?\s*Philippines\s*$/gi, '');
  
  // Clean up multiple commas and spaces
  address = address.replace(/,\s*,/g, ',').trim();
  address = address.replace(/^,\s*/, '').replace(/,\s*$/, '');

  // Remove duplicate comma-separated segments
  const segments = address
    .split(',')
    .map((segment) => segment.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const uniqueSegments = segments.filter((segment) => {
    const key = segment.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  address = uniqueSegments.join(', ');
  
  return address || 'Address not found';
}

/**
 * Get a short address (just the main location name)
 * Useful for compact displays
 * 
 * @param address - Geocoded address object
 * @returns Short address string
 */
export function getShortAddress(address: GeocodedAddress): string {
  const parts = [];
  
  // Add name if it's not a Plus Code
  if (address.name && !address.name.match(/^[A-Z0-9]{4}\+[A-Z0-9]{2,3}$/)) {
    parts.push(address.name);
  }
  
  // Add city
  if (address.city) {
    parts.push(address.city);
  }
  
  return parts.join(', ') || 'Unknown location';
}

// Type alias for backward compatibility
export type OSMAddress = GeocodedAddress;
