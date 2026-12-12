/**
 * LibreWXR radar and satellite imagery client.
 *
 * LibreWXR is a Rain Viewer v2 compatible API (https://librewxr.net/). This
 * module only deals with imagery; forecasts and current conditions still come
 * from Open-Meteo (see weather.js).
 *
 * Verified against the live public instance and its documentation:
 *   GET  {base}/public/weather-maps.json
 *        -> { version, generated, host,
 *             radar: { past: [{time, path}], nowcast: [{time, path}], colorSchemes: [{id, name}] },
 *             satellite: { infrared: [{time, path}] } }
 *   Radar tile:     {base}{path}/{size}/{z}/{x}/{y}/{color}/{smooth}_{snow}.png
 *   Satellite tile: {base}{path}/{size}/{z}/{x}/{y}/0/0_0.png
 *   Coverage tile:  {base}/v2/coverage/0/{size}/{z}/{x}/{y}/0/0_0.png
 * Tiles are standard slippy-map XYZ, transparent PNG, native zoom up to 12.
 *
 * Observed frames and nowcast (forecast) frames are kept strictly apart:
 * `kind` is 'observed' or 'nowcast' on every frame, and nothing here ever
 * invents a frame.
 */

import { fetchJson, WeatherError } from './weather.js';
import { formatAge } from './units.js';

export const DEFAULT_API_BASE = 'https://api.librewxr.net';
export const MAX_NATIVE_ZOOM = 12;
export const MAX_OVERZOOM = 3;
/** Radar cadence is 10 minutes; satellite is hourly and was observed ~95 minutes behind "now" on the live service. */
export const STALE_AFTER_MIN = Object.freeze({ radar: 45, satellite: 180 });
/** LibreWXR's documented default id for "NEXRAD Level III" (used only if the metadata has no scheme list). */
const DEFAULT_COLOR_ID = 6;
const SAFE_PATH = /^\/v2\/(radar|satellite)\/[A-Za-z0-9_-]+$/;

export const MODES = Object.freeze(['off', 'radar', 'satellite']);

/** Attribution LibreWXR's terms require us to show, plus the underlying agencies it names. */
export const ATTRIBUTION = Object.freeze({
  radar: 'Weather data via LibreWXR (librewxr.net). Radar: PAGASA/DOST (Philippines), NOAA MRMS, EUMETNET OPERA, JMA, MET Malaysia and other national agencies; global estimate: NOAA RRQPE.',
  satellite: 'Weather data via LibreWXR (librewxr.net). Satellite: NOAA GMGSI composite (GOES, Meteosat, Himawari).',
  sources: 'https://github.com/JoshuaKimsey/LibreWXR#data-sources',
});

/**
 * @typedef {object} Frame
 * @property {number} ts unix seconds
 * @property {Date} time
 * @property {string} path e.g. "/v2/radar/1796772600" (used exactly as published)
 * @property {'observed' | 'nowcast'} kind
 */

function parseFrames(list, family, kind) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  /** @type {Frame[]} */
  const frames = [];
  for (const item of list) {
    const ts = item?.time;
    const path = item?.path;
    if (!Number.isFinite(ts) || ts <= 0 || typeof path !== 'string') continue;
    if (!SAFE_PATH.test(path) || !path.startsWith(`/v2/${family}/`) || seen.has(ts)) continue;
    seen.add(ts);
    frames.push({ ts, time: new Date(ts * 1000), path, kind });
  }
  return frames.sort((a, b) => a.ts - b.ts);
}

/**
 * Tiles are only ever requested from the origin we were configured with. The
 * response's own `host` is honoured only when it points at that same origin,
 * so a tampered response cannot redirect the browser to another server.
 */
function resolveBase(host, apiBase) {
  const configured = new URL(apiBase);
  try {
    const advertised = new URL(host);
    if (['https:', 'http:'].includes(advertised.protocol) && advertised.origin === configured.origin) {
      return { base: `${advertised.origin}${advertised.pathname.replace(/\/+$/, '')}`, hostIgnored: false };
    }
  } catch { /* fall through */ }
  return { base: `${configured.origin}${configured.pathname.replace(/\/+$/, '')}`, hostIgnored: true };
}

/**
 * Picks the NEXRAD Level III colour scheme (blue, green, yellow, orange, red)
 * by NAME, because LibreWXR says ids can be redefined by custom palettes.
 */
function pickColorScheme(schemes) {
  if (!Array.isArray(schemes)) return { id: DEFAULT_COLOR_ID, name: 'NEXRAD Level III', legendMatches: true };
  const valid = schemes.filter((s) => Number.isInteger(s?.id) && s.id >= 0 && s.id <= 255 && typeof s?.name === 'string');
  const nexrad = valid.find((s) => /nexrad\s*level\s*iii/i.test(s.name));
  if (nexrad) return { id: nexrad.id, name: nexrad.name, legendMatches: true };
  if (valid.length) return { id: valid[0].id, name: valid[0].name, legendMatches: false };
  return { id: DEFAULT_COLOR_ID, name: 'NEXRAD Level III', legendMatches: true };
}

/**
 * Validates LibreWXR's weather-maps.json.
 * @param {any} json
 * @param {{ apiBase?: string }} [opts]
 */
export function parseWeatherMaps(json, { apiBase = DEFAULT_API_BASE } = {}) {
  if (!json || typeof json !== 'object' || (typeof json.radar !== 'object' && typeof json.satellite !== 'object')) {
    throw new WeatherError('bad_data', 'Imagery metadata is missing radar and satellite sections');
  }
  const past = parseFrames(json.radar?.past, 'radar', 'observed');
  const latestObserved = past.at(-1)?.ts ?? 0;
  // Forecast frames must lie after the newest observation, otherwise they are not forecasts.
  const nowcast = parseFrames(json.radar?.nowcast, 'radar', 'nowcast').filter((f) => f.ts > latestObserved);
  const satellite = parseFrames(json.satellite?.infrared, 'satellite', 'observed');
  if (!past.length && !satellite.length) {
    throw new WeatherError('bad_data', 'Imagery metadata contains no observed frames');
  }
  const { base, hostIgnored } = resolveBase(json.host, apiBase);
  const color = pickColorScheme(json.radar?.colorSchemes);
  return {
    base,
    hostIgnored,
    generated: Number.isFinite(json.generated) ? new Date(json.generated * 1000) : null,
    radar: { past, nowcast },
    satellite,
    color,
  };
}

/**
 * The frames shown on the timeline for a mode.
 * Radar needs at least one OBSERVED frame: forecasts alone are never presented as radar.
 * @returns {{ mode: 'radar' | 'satellite', frames: Frame[], nowIndex: number } | null}
 */
export function buildTimeline(maps, mode) {
  if (!maps) return null;
  if (mode === 'radar') {
    if (!maps.radar.past.length) return null;
    return { mode, frames: [...maps.radar.past, ...maps.radar.nowcast], nowIndex: maps.radar.past.length - 1 };
  }
  if (mode === 'satellite') {
    if (!maps.satellite.length) return null;
    return { mode, frames: maps.satellite, nowIndex: maps.satellite.length - 1 };
  }
  return null;
}

const isCoord = (n) => Number.isInteger(n) && n >= 0;

/**
 * @param {string} base
 * @param {Frame} frame
 * @param {'radar' | 'satellite'} mode
 * @param {{ z: number, x: number, y: number, colorId?: number, size?: 256 | 512 }} tile
 */
export function buildTileUrl(base, frame, mode, { z, x, y, colorId = DEFAULT_COLOR_ID, size = 256 }) {
  if (![z, x, y].every(isCoord) || !Number.isInteger(colorId) || ![256, 512].includes(size)) {
    throw new RangeError('Invalid tile coordinates');
  }
  return mode === 'satellite'
    ? `${base}${frame.path}/${size}/${z}/${x}/${y}/0/0_0.png`
    : `${base}${frame.path}/${size}/${z}/${x}/${y}/${colorId}/1_1.png`;
}

/** Tiles showing where radar data exists (white, semi-transparent). */
export function buildCoverageUrl(base, { z, x, y, size = 256 }) {
  if (![z, x, y].every(isCoord)) throw new RangeError('Invalid tile coordinates');
  return `${base}/v2/coverage/0/${size}/${z}/${x}/${y}/0/0_0.png`;
}

// ---------------------------------------------------------------------------
// Time and freshness
// ---------------------------------------------------------------------------

/** "2:10 PM GMT+8" in the viewer's own timezone, so it is unambiguous. */
export function formatFrameTime(date) {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(date);
}

/**
 * @param {Frame} frame
 * @param {Date} [now]
 */
export function describeFrame(frame, now = new Date()) {
  const forecast = frame.kind === 'nowcast';
  const diffMin = (frame.time - now) / 60_000;
  let relative;
  if (diffMin > 1) {
    relative = diffMin < 90 ? `in ${Math.round(diffMin)} min` : `in ${(diffMin / 60).toFixed(1)} h`;
  } else {
    relative = formatAge(frame.time, now);
  }
  return {
    isForecast: forecast,
    label: forecast ? 'Forecast (nowcast)' : 'Observed',
    time: formatFrameTime(frame.time),
    relative,
  };
}

/**
 * Whether the newest OBSERVED frame is recent enough to be called current.
 * @param {'radar' | 'satellite'} mode
 * @param {Frame | undefined} newestObserved
 * @returns {{ state: 'fresh' | 'stale' | 'none', ageMin: number | null }}
 */
export function freshness(mode, newestObserved, now = new Date()) {
  if (!newestObserved) return { state: 'none', ageMin: null };
  const ageMin = Math.max(0, (now - newestObserved.time) / 60_000);
  return { state: ageMin > STALE_AFTER_MIN[mode] ? 'stale' : 'fresh', ageMin };
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

/** Failures after which the other route is worth trying. A bad ANSWER (bad data, 4xx/5xx, rate limit) is not one of them from the direct route: the relay would only repeat it. */
const TRY_RELAY_AFTER = new Set(['offline', 'timeout']);
const TRY_DIRECT_AFTER = new Set(['offline', 'timeout', 'server', 'client']); // the relay itself may be broken or absent

/**
 * Fetches and validates the imagery catalogue.
 *
 * The browser asks LibreWXR directly. If that request cannot be made at all
 * (for example a network policy blocks cross-origin requests, or it times
 * out) and this app's own server offers a metadata relay, the relay is tried
 * and remembered for the session. Tiles are never relayed. Rate limits,
 * malformed answers and error statuses are reported as they are, not retried
 * through the relay.
 *
 * @param {{ signal?: AbortSignal, apiBase?: string, proxyUrl?: string | null, preferProxy?: boolean }} [opts]
 * @returns {Promise<{ maps: ReturnType<typeof parseWeatherMaps>, via: 'direct' | 'relay' }>}
 */
export async function fetchWeatherMaps({ signal, apiBase = DEFAULT_API_BASE, proxyUrl = null, preferProxy = false } = {}) {
  const direct = `${apiBase.replace(/\/+$/, '')}/public/weather-maps.json`;
  const attempts = proxyUrl
    ? (preferProxy ? [[proxyUrl, 'relay'], [direct, 'direct']] : [[direct, 'direct'], [proxyUrl, 'relay']])
    : [[direct, 'direct']];
  let lastError;
  for (const [url, via] of attempts) {
    try {
      const json = await fetchJson(url, { signal, timeoutMs: 10_000, retries: 0 });
      return { maps: parseWeatherMaps(json, { apiBase }), via };
    } catch (err) {
      if (err?.kind === 'aborted' || err?.kind === 'rate_limit') throw err;
      lastError = err;
      const next = via === 'direct' ? TRY_RELAY_AFTER : TRY_DIRECT_AFTER;
      if (!next.has(err?.kind)) throw err;
    }
  }
  throw lastError;
}

/** Plain-language message for an imagery failure. */
export function describeImageryError(error) {
  switch (error?.kind) {
    case 'offline': return 'The imagery service could not be reached.';
    case 'timeout': return 'The imagery service took too long to answer.';
    case 'rate_limit': return 'The free imagery service is rate-limiting requests.';
    case 'bad_data': return 'The imagery service returned data that could not be used.';
    default: return 'Radar and satellite imagery is unavailable right now.';
  }
}
