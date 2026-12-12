/**
 * Location helpers: browser geolocation, coordinate parsing, and place-name
 * handling for both Google Geocoder results and the Open-Meteo geocoding API.
 */

import { fetchJson } from './weather.js';

export const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';

export class LocationError extends Error {
  /** @param {'denied' | 'unavailable' | 'timeout' | 'unsupported' | 'insecure'} kind */
  constructor(kind, message) {
    super(message);
    this.name = 'LocationError';
    this.kind = kind;
  }
}

/** Reads the geolocation permission without triggering a prompt. */
export async function geolocationPermission() {
  if (!('geolocation' in navigator)) return 'unsupported';
  try {
    const status = await navigator.permissions?.query({ name: 'geolocation' });
    return status?.state ?? 'prompt';
  } catch {
    return 'prompt';
  }
}

/**
 * Asks the browser for the current position. The browser shows its own
 * permission prompt the first time.
 * @returns {Promise<{ lat: number, lon: number, accuracy: number }>}
 */
export function getBrowserPosition({ timeoutMs = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new LocationError('unsupported', 'This browser does not support location access.'));
      return;
    }
    if (globalThis.isSecureContext === false) {
      reject(new LocationError('insecure', 'Location access needs HTTPS or localhost.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy }),
      (err) => {
        const kind = err.code === 1 ? 'denied' : err.code === 3 ? 'timeout' : 'unavailable';
        reject(new LocationError(kind, err.message));
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 5 * 60_000 },
    );
  });
}

/** Plain-language guidance for a location failure. */
export function describeLocationError(error) {
  switch (error?.kind) {
    case 'denied': return 'Location access is blocked. Search for a city or select a city marker on the map instead, or allow location in your browser’s site settings.';
    case 'timeout': return 'Finding your location took too long. Try again, or search for a place.';
    case 'insecure': return 'Location access needs HTTPS or localhost. Search for a city or select a city marker on the map instead.';
    case 'unsupported': return 'This browser cannot share your location. Search for a city or select a city marker on the map instead.';
    default: return 'Your location is not available right now. Search for a city or select a city marker on the map instead.';
  }
}

/**
 * Builds a short name and a detail line from Google Geocoder results.
 * Reverse geocoding returns results from street level up to country, so every
 * result is scanned for the most useful component of each kind.
 * @param {{ address_components?: { long_name: string, types: string[] }[] }[]} results
 * @returns {{ name: string, detail: string } | null}
 */
export function nameFromGeocoderResults(results) {
  const find = (types) => {
    for (const result of results ?? []) {
      for (const part of result.address_components ?? []) {
        if (types.some((t) => part.types?.includes(t))) return part.long_name;
      }
    }
    return null;
  };
  const name =
    find(['locality', 'postal_town']) ??
    find(['administrative_area_level_3', 'sublocality_level_1', 'sublocality', 'neighborhood']) ??
    find(['administrative_area_level_2']) ??
    find(['administrative_area_level_1']) ??
    find(['country']);
  if (!name) return null;
  const region = find(['administrative_area_level_1']);
  const country = find(['country']);
  const detail = [region, country].filter((part) => part && part !== name).join(', ');
  return { name, detail };
}

/**
 * Forward geocoding through Open-Meteo (used when Google is not configured or
 * its Geocoding API is not enabled for the key).
 * @returns {Promise<{ lat: number, lon: number, name: string, detail: string }[]>}
 */
export async function searchOpenMeteo(query, { signal, count = 5 } = {}) {
  const params = new URLSearchParams({ name: query.trim(), count: String(count), language: 'en', format: 'json' });
  const json = await fetchJson(`${GEOCODING_URL}?${params}`, { signal, retries: 0 });
  return (json?.results ?? [])
    .filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude) && r.name)
    .map((r) => ({
      lat: r.latitude,
      lon: r.longitude,
      name: r.name,
      detail: [r.admin1, r.country].filter((part) => part && part !== r.name).join(', '),
    }));
}
