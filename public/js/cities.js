/**
 * Supported cities.
 *
 * Only places in this list can be picked by clicking the map. The list is a
 * real GeoNames extract (see scripts/build-cities.py): names and positions
 * only, never weather values.
 */

import { clamp } from './units.js';

/**
 * @typedef {object} City
 * @property {number} id index in the list (stable for one page load)
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {string} cc ISO country code
 * @property {string} country
 * @property {string} admin province or state when known (may be empty)
 * @property {number} pop
 */

/**
 * Turns the compact file format into City objects, dropping bad rows.
 * @returns {{ cities: City[], source: string }}
 */
export function parseCities(json) {
  if (!json || !Array.isArray(json.cities)) throw new Error('City list is malformed');
  const countries = json.countries ?? {};
  /** @type {City[]} */
  const cities = [];
  for (const row of json.cities) {
    if (!Array.isArray(row)) continue;
    const [name, lat, lon, cc, pop, admin] = row;
    if (typeof name !== 'string' || !name.trim()) continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    cities.push({
      id: cities.length,
      name: name.trim(),
      lat,
      lon,
      cc: String(cc ?? ''),
      country: countries[cc] ?? String(cc ?? ''),
      admin: typeof admin === 'string' ? admin : '',
      pop: Number.isFinite(pop) ? pop : 0,
    });
  }
  cities.sort((a, b) => b.pop - a.pop); // biggest first: they win label conflicts
  cities.forEach((c, i) => { c.id = i; });
  return { cities, source: String(json.source ?? '') };
}

export async function loadCities(url = 'data/cities.json', { signal } = {}) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`City list request failed (HTTP ${res.status})`);
  return parseCities(await res.json());
}

/** "Misamis Oriental, Philippines": province (when known) and country. */
export const cityDetail = (city) => [city.admin, city.country].filter(Boolean).join(', ');

/** What the rest of the app treats as a selected place. */
export const cityToPlace = (city) => ({ lat: city.lat, lon: city.lon, name: city.name, detail: cityDetail(city) });

export function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Closest listed city within `maxKm`, or null. Used to name a detected
 * location without displaying coordinates.
 * @param {City[]} cities
 * @returns {{ city: City, km: number } | null}
 */
export function nearestCity(cities, lat, lon, maxKm = 60) {
  let best = null;
  for (const city of cities) {
    if (Math.abs(city.lat - lat) > maxKm / 100) continue; // ~1 degree is ~111 km: cheap pre-filter
    const km = haversineKm(lat, lon, city.lat, city.lon);
    if (km <= maxKm && (!best || km < best.km)) best = { city, km };
  }
  return best;
}

const mercY = (latDeg) => Math.log(Math.tan(Math.PI / 4 + (clamp(latDeg, -85, 85) * Math.PI) / 360));

/** Population needed before a city is labelled at a map zoom (stops far-out views drowning in names). */
export function minPopulationForZoom(zoom) {
  if (zoom <= 3) return 3_000_000;
  if (zoom <= 4) return 1_500_000;
  if (zoom <= 5) return 700_000;
  if (zoom <= 6) return 300_000;
  return 0;
}

/** Pixel box a city marker occupies around its position (dot + name + padding), measured from the rendered buttons. */
export const labelBox = (x, y, name) => ({ x0: x - 9, x1: x + 32 + 6.6 * name.length, y0: y - 15, y1: y + 15 });

/**
 * Chooses which cities to label for the current view, biggest first, skipping
 * any whose label would overlap one already chosen.
 *
 * A view wider than 360 degrees shows the world twice, so a city can lie at
 * two longitudes. The copy nearest the middle of the view is the one used, and
 * its (possibly beyond +-180) longitude is returned so the marker is drawn
 * exactly where the collision check put it.
 *
 * @param {City[]} cities sorted by population, biggest first
 * @param {{ south: number, west: number, north: number, east: number, width: number, height: number, zoom: number }} view
 * @param {{ max?: number, excludeId?: number | null }} [opts]
 * @returns {{ city: City, lon: number, x: number, y: number }[]}
 */
export function selectVisibleCities(cities, view, { max = 60, excludeId = null } = {}) {
  const { south, north, width, height, zoom } = view;
  if (!(width > 0 && height > 0)) return [];
  const west = view.west;
  const lonSpan = view.east >= west ? view.east - west : view.east - west + 360;
  if (!(lonSpan > 0)) return [];
  const top = mercY(north);
  const bottom = mercY(south);
  if (!(top > bottom)) return [];
  const minPop = minPopulationForZoom(zoom);

  const placed = [];
  const out = [];
  for (const city of cities) {
    if (out.length >= max) break;
    if (city.id === excludeId || city.pop < minPop) continue;
    if (city.lat < south || city.lat > north) continue;
    let dLon = (((city.lon - west) % 360) + 360) % 360;
    if (dLon > lonSpan) continue;
    if (dLon + 360 <= lonSpan && Math.abs(dLon + 360 - lonSpan / 2) < Math.abs(dLon - lonSpan / 2)) dLon += 360;
    const x = (dLon / lonSpan) * width;
    const y = ((top - mercY(city.lat)) / (top - bottom)) * height;
    const box = labelBox(x, y, city.name);
    if (placed.some((b) => box.x0 < b.x1 && b.x0 < box.x1 && box.y0 < b.y1 && b.y0 < box.y1)) continue;
    placed.push(box);
    out.push({ city, lon: west + dLon, x, y });
  }
  return out;
}
