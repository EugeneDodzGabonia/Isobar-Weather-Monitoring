/**
 * Open-Meteo client and weather model.
 *
 * Docs: https://open-meteo.com/en/docs
 * Free tier: non-commercial use, no API key, attribution required (CC BY 4.0).
 *
 * Nothing in this module invents data. If a value is missing from the API
 * response it stays `null` and the UI shows a dash.
 */

import { clamp, formatHour, formatMm, formatTemp } from './units.js';

export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

const CURRENT_VARS = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day',
  'precipitation', 'weather_code', 'cloud_cover', 'pressure_msl',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
];
// visibility and uv_index are read from the hourly series at the current hour.
const HOURLY_VARS = [
  'temperature_2m', 'apparent_temperature', 'precipitation_probability',
  'precipitation', 'weather_code', 'wind_speed_10m', 'wind_gusts_10m',
  'visibility', 'uv_index', 'is_day',
];
const DAILY_VARS = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min',
  'sunrise', 'sunset', 'uv_index_max', 'precipitation_sum',
  'precipitation_probability_max', 'wind_speed_10m_max', 'wind_gusts_10m_max',
];
const GRID_VARS = [
  'temperature_2m', 'relative_humidity_2m', 'pressure_msl', 'cloud_cover',
  'wind_speed_10m', 'wind_direction_10m', 'precipitation',
];

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** @typedef {'offline' | 'timeout' | 'rate_limit' | 'server' | 'client' | 'bad_data' | 'aborted'} ErrorKind */

export class WeatherError extends Error {
  /**
   * @param {ErrorKind} kind
   * @param {string} message
   * @param {{ status?: number, cause?: unknown }} [extra]
   */
  constructor(kind, message, { status, cause } = {}) {
    super(message, { cause });
    this.name = 'WeatherError';
    this.kind = kind;
    this.status = status;
  }
}

/** Plain-language text for each failure, with what the person can do next. */
export function describeError(error) {
  switch (error?.kind) {
    case 'offline':
      return 'You appear to be offline. Weather will refresh when the connection returns.';
    case 'timeout':
      return 'The weather service took too long to answer. Trying again shortly.';
    case 'rate_limit':
      return 'The free weather service is rate-limiting requests. Trying again in a few minutes.';
    case 'server':
      return 'The weather service is having problems right now. Trying again shortly.';
    case 'client':
      return `The weather service rejected the request${error.message ? `: ${error.message}` : '.'}`;
    case 'bad_data':
      return 'The weather service returned data this app could not read.';
    default:
      return 'Weather could not be loaded.';
  }
}

function toWeatherError(err, signal) {
  if (err instanceof WeatherError) return err;
  if (signal?.aborted) return new WeatherError('aborted', 'Request cancelled', { cause: err });
  if (err?.name === 'TimeoutError') return new WeatherError('timeout', 'Request timed out', { cause: err });
  if (err?.name === 'AbortError') return new WeatherError('aborted', 'Request cancelled', { cause: err });
  if (globalThis.navigator?.onLine === false || err instanceof TypeError) {
    return new WeatherError('offline', 'Network request failed', { cause: err });
  }
  return new WeatherError('server', String(err?.message ?? err), { cause: err });
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new WeatherError('aborted', 'Request cancelled'));
    }, { once: true });
  });

/**
 * GET JSON with a timeout and one retry for transient failures.
 * Rate limits (HTTP 429) and client errors are never retried.
 */
export async function fetchJson(url, { signal, timeoutMs = 12_000, retries = 1 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.status === 429) throw new WeatherError('rate_limit', 'Too many requests', { status: 429 });
      if (!res.ok) {
        let reason = '';
        try { reason = (await res.json())?.reason ?? ''; } catch { /* body was not JSON */ }
        throw new WeatherError(res.status >= 500 ? 'server' : 'client', reason || `HTTP ${res.status}`, { status: res.status });
      }
      return await res.json();
    } catch (err) {
      const error = toWeatherError(err, signal);
      const transient = ['server', 'timeout', 'offline'].includes(error.kind);
      if (!transient || attempt >= retries) throw error;
      await sleep(700 * 2 ** attempt, signal);
    }
  }
}

// ---------------------------------------------------------------------------
// WMO weather codes
// ---------------------------------------------------------------------------

/** @typedef {'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'freezing' | 'snow' | 'thunder'} IconKind */

/** @type {Record<number, [string, IconKind]>} */
const WMO = {
  0: ['Clear sky', 'clear'], 1: ['Mainly clear', 'clear'], 2: ['Partly cloudy', 'partly'],
  3: ['Overcast', 'cloudy'], 45: ['Fog', 'fog'], 48: ['Freezing fog', 'fog'],
  51: ['Light drizzle', 'drizzle'], 53: ['Moderate drizzle', 'drizzle'], 55: ['Dense drizzle', 'drizzle'],
  56: ['Light freezing drizzle', 'freezing'], 57: ['Dense freezing drizzle', 'freezing'],
  61: ['Light rain', 'rain'], 63: ['Moderate rain', 'rain'], 65: ['Heavy rain', 'rain'],
  66: ['Light freezing rain', 'freezing'], 67: ['Heavy freezing rain', 'freezing'],
  71: ['Light snow', 'snow'], 73: ['Moderate snow', 'snow'], 75: ['Heavy snow', 'snow'], 77: ['Snow grains', 'snow'],
  80: ['Light rain showers', 'rain'], 81: ['Moderate rain showers', 'rain'], 82: ['Violent rain showers', 'rain'],
  85: ['Light snow showers', 'snow'], 86: ['Heavy snow showers', 'snow'],
  95: ['Thunderstorm', 'thunder'], 96: ['Thunderstorm with hail', 'thunder'],
  97: ['Heavy thunderstorm', 'thunder'], 99: ['Thunderstorm with heavy hail', 'thunder'],
};

/**
 * @param {number | null} code WMO weather interpretation code
 * @param {boolean} [isDay]
 * @returns {{ label: string, icon: IconKind, isDay: boolean }}
 */
export function describeWeather(code, isDay = true) {
  const [label, icon] = WMO[code] ?? ['Conditions unavailable', 'cloudy'];
  return { label, icon, isDay };
}

// ---------------------------------------------------------------------------
// Forecast request and parsing
// ---------------------------------------------------------------------------

/**
 * @param {number} lat
 * @param {number} lon
 */
export function buildForecastUrl(lat, lon) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    current: CURRENT_VARS.join(','),
    hourly: HOURLY_VARS.join(','),
    daily: DAILY_VARS.join(','),
    timezone: 'auto',
    forecast_days: '7',
    temperature_unit: 'celsius',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
  });
  return `${FORECAST_URL}?${params}`;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * @typedef {object} WeatherModel
 * @property {{ lat: number, lon: number, elevation: number | null, timezone: string, utcOffsetSeconds: number }} meta
 * @property {Date} fetchedAt
 * @property {object} current
 * @property {object} today
 * @property {object[]} hourly next 24 hours, starting at the current hour
 * @property {object[]} daily seven days, starting today
 */

/**
 * Validates and normalises an Open-Meteo forecast response.
 * @param {any} json
 * @param {Date} [now]
 * @returns {WeatherModel}
 */
export function parseForecast(json, now = new Date()) {
  const c = json?.current;
  const h = json?.hourly;
  const d = json?.daily;
  if (!c || !Array.isArray(h?.time) || !Array.isArray(d?.time) || num(c.temperature_2m) === null) {
    throw new WeatherError('bad_data', 'Response is missing current, hourly or daily data');
  }

  const hourKey = String(c.time ?? '').slice(0, 13);
  const found = h.time.findIndex((t) => t.startsWith(hourKey));
  const start = found === -1 ? 0 : found;
  const isDay = c.is_day !== 0;

  const hourly = h.time.slice(start, start + 24).map((time, i) => {
    const at = start + i;
    return {
      time,
      temp: num(h.temperature_2m?.[at]),
      feelsLike: num(h.apparent_temperature?.[at]),
      precipProb: num(h.precipitation_probability?.[at]),
      precip: num(h.precipitation?.[at]),
      code: num(h.weather_code?.[at]),
      windSpeed: num(h.wind_speed_10m?.[at]),
      windGust: num(h.wind_gusts_10m?.[at]),
      visibility: num(h.visibility?.[at]),
      uv: num(h.uv_index?.[at]),
      isDay: h.is_day?.[at] !== 0,
    };
  });

  const daily = d.time.map((date, i) => ({
    date,
    code: num(d.weather_code?.[i]),
    max: num(d.temperature_2m_max?.[i]),
    min: num(d.temperature_2m_min?.[i]),
    sunrise: d.sunrise?.[i] ?? null,
    sunset: d.sunset?.[i] ?? null,
    uvMax: num(d.uv_index_max?.[i]),
    precipSum: num(d.precipitation_sum?.[i]),
    precipProbMax: num(d.precipitation_probability_max?.[i]),
    windMax: num(d.wind_speed_10m_max?.[i]),
    gustMax: num(d.wind_gusts_10m_max?.[i]),
  }));

  const today = daily.find((day) => day.date === String(c.time).slice(0, 10)) ?? daily[0] ?? {};
  const nowHour = hourly[0] ?? {};

  return {
    meta: {
      lat: num(json.latitude) ?? 0,
      lon: num(json.longitude) ?? 0,
      elevation: num(json.elevation),
      timezone: json.timezone ?? 'GMT',
      utcOffsetSeconds: num(json.utc_offset_seconds) ?? 0,
    },
    fetchedAt: now,
    current: {
      time: c.time,
      temp: num(c.temperature_2m),
      feelsLike: num(c.apparent_temperature),
      humidity: num(c.relative_humidity_2m),
      pressure: num(c.pressure_msl),
      windSpeed: num(c.wind_speed_10m),
      windDir: num(c.wind_direction_10m),
      windGust: num(c.wind_gusts_10m),
      cloudCover: num(c.cloud_cover),
      precip: num(c.precipitation),
      code: num(c.weather_code),
      isDay,
      visibility: nowHour.visibility ?? null,
      uv: nowHour.uv ?? null,
    },
    today,
    hourly,
    daily,
  };
}

/**
 * Fetches and parses the forecast for one location.
 * @param {number} lat
 * @param {number} lon
 * @param {{ signal?: AbortSignal }} [opts]
 */
export async function fetchForecast(lat, lon, { signal } = {}) {
  const json = await fetchJson(buildForecastUrl(lat, lon), { signal });
  return parseForecast(json);
}

// ---------------------------------------------------------------------------
// Forecast notices
//
// Open-Meteo does not provide official government warnings. These notices are
// computed from the real hourly forecast using fixed thresholds, and the UI
// labels them as forecast-based, not official.
// ---------------------------------------------------------------------------

export const THRESHOLDS = Object.freeze({
  heavyRainMmH: 7.6,       // "heavy" rain rate (AMS)
  violentRainMmH: 50,
  gustAdvisoryKmh: 60,
  gustWarningKmh: 90,
  heatAdvisoryC: 35,       // apparent temperature
  heatWarningC: 41,
  coldAdvisoryC: -10,
  coldWarningC: -20,
  uvAdvisory: 8,
  uvWarning: 11,
  lowVisibilityM: 1000,
  dailyRainAdvisoryMm: 50,
  dailyRainWarningMm: 100,
});

const THUNDER = new Set([95, 96, 97, 99]);
const HAIL_OR_HEAVY_THUNDER = new Set([96, 97, 99]);
const FREEZING = new Set([56, 57, 66, 67]);
const SNOW = new Set([71, 73, 75, 77, 85, 86]);

/**
 * @typedef {object} Advisory
 * @property {string} id
 * @property {'advisory' | 'warning'} level
 * @property {string} title
 * @property {{ kind: string, value?: number, time?: string }} metric
 */

/** Strongest hour for a metric, or null. */
function peak(hourly, pick, { min = false } = {}) {
  let best = null;
  for (const hour of hourly) {
    const value = pick(hour);
    if (value == null) continue;
    if (best === null || (min ? value < best.value : value > best.value)) best = { value, time: hour.time };
  }
  return best;
}

/**
 * @param {WeatherModel} model
 * @returns {Advisory[]} warnings first
 */
export function deriveAdvisories(model) {
  const T = THRESHOLDS;
  const hours = model?.hourly ?? [];
  /** @type {Advisory[]} */
  const out = [];
  const add = (id, level, title, metric) => out.push({ id, level, title, metric });

  const rain = peak(hours, (h) => h.precip);
  if (rain && rain.value >= T.heavyRainMmH) {
    add('heavy-rain', rain.value >= T.violentRainMmH ? 'warning' : 'advisory', 'Heavy rain', { kind: 'rain', ...rain });
  }

  const gust = peak(hours, (h) => h.windGust);
  if (gust && gust.value >= T.gustAdvisoryKmh) {
    add('strong-wind', gust.value >= T.gustWarningKmh ? 'warning' : 'advisory', 'Strong wind gusts', { kind: 'gust', ...gust });
  }

  const thunder = hours.find((h) => THUNDER.has(h.code));
  if (thunder) {
    const severe = hours.some((h) => HAIL_OR_HEAVY_THUNDER.has(h.code));
    add('thunderstorm', severe ? 'warning' : 'advisory', 'Thunderstorms', { kind: 'time', time: thunder.time });
  }

  const freezing = hours.find((h) => FREEZING.has(h.code));
  if (freezing) add('freezing-rain', 'warning', 'Freezing rain or drizzle', { kind: 'time', time: freezing.time });

  const snow = hours.find((h) => SNOW.has(h.code));
  if (snow) add('snow', 'advisory', 'Snow', { kind: 'time', time: snow.time });

  const heat = peak(hours, (h) => h.feelsLike);
  if (heat && heat.value >= T.heatAdvisoryC) {
    add('heat', heat.value >= T.heatWarningC ? 'warning' : 'advisory', 'High heat', { kind: 'heat', ...heat });
  }

  const cold = peak(hours, (h) => h.feelsLike, { min: true });
  if (cold && cold.value <= T.coldAdvisoryC) {
    add('cold', cold.value <= T.coldWarningC ? 'warning' : 'advisory', 'Severe cold', { kind: 'cold', ...cold });
  }

  const uv = peak(hours, (h) => h.uv);
  if (uv && uv.value >= T.uvAdvisory) {
    add('uv', uv.value >= T.uvWarning ? 'warning' : 'advisory', 'Very high UV', { kind: 'uv', ...uv });
  }

  const vis = peak(hours, (h) => h.visibility, { min: true });
  if (vis && vis.value < T.lowVisibilityM) {
    add('visibility', 'advisory', 'Low visibility', { kind: 'visibility', ...vis });
  }

  const total = model?.today?.precipSum;
  if (Number.isFinite(total) && total >= T.dailyRainAdvisoryMm) {
    add('rain-total', total >= T.dailyRainWarningMm ? 'warning' : 'advisory', 'High rainfall total today', { kind: 'total', value: total });
  }

  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'warning' ? -1 : 1));
}

/**
 * Human-readable detail line for a notice, in the person's temperature unit.
 * @param {Advisory} advisory
 * @param {'C' | 'F'} unit
 */
export function advisoryDetail(advisory, unit) {
  const { kind, value, time } = advisory.metric;
  const at = time ? ` around ${formatHour(time)}` : '';
  switch (kind) {
    case 'rain': return `Up to ${formatMm(value)} per hour${at}.`;
    case 'gust': return `Gusts up to ${Math.round(value)} km/h${at}.`;
    case 'heat': return `Feels like ${formatTemp(value, unit)}${unit}${at}.`;
    case 'cold': return `Feels like ${formatTemp(value, unit)}${unit}${at}.`;
    case 'uv': return `UV index up to ${Math.round(value)}${at}. Cover up outdoors.`;
    case 'visibility': return `Visibility drops to ${Math.round(value)} m${at}.`;
    case 'total': return `${formatMm(value)} forecast for the full day.`;
    default: return `Expected${at}.`;
  }
}

// ---------------------------------------------------------------------------
// Map data layers (Open-Meteo sampled on a grid over the map viewport)
// ---------------------------------------------------------------------------

const normaliseLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Cell-centre sample points for the visible map area.
 * `lon` may exceed ±180 so markers stay in the visible copy of the world.
 * @param {{ south: number, west: number, north: number, east: number }} bounds
 */
export function buildGridPoints(bounds, cols, rows) {
  const south = clamp(bounds.south, -85, 85);
  const north = clamp(bounds.north, -85, 85);
  const west = bounds.west;
  let east = bounds.east;
  if (east <= west) east += 360;
  east = Math.min(east, west + 360);
  const points = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      points.push({
        lat: north - ((r + 0.5) * (north - south)) / rows,
        lon: west + ((c + 0.5) * (east - west)) / cols,
      });
    }
  }
  return points;
}

/** @param {{ lat: number, lon: number }[]} points */
export function buildGridUrl(points) {
  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(2)).join(','),
    longitude: points.map((p) => normaliseLon(p.lon).toFixed(2)).join(','),
    current: GRID_VARS.join(','),
    timezone: 'GMT',
    wind_speed_unit: 'kmh',
    precipitation_unit: 'mm',
  });
  return `${FORECAST_URL}?${params}`;
}

/**
 * @param {any} json single object (one point) or array (several points)
 * @param {{ lat: number, lon: number }[]} points
 */
export function parseGrid(json, points) {
  const list = Array.isArray(json) ? json : [json];
  if (list.length !== points.length) {
    throw new WeatherError('bad_data', 'Grid response size does not match the request');
  }
  return list.map((entry, i) => {
    const c = entry?.current ?? {};
    return {
      lat: points[i].lat,
      lon: points[i].lon,
      temperature: num(c.temperature_2m),
      humidity: num(c.relative_humidity_2m),
      pressure: num(c.pressure_msl),
      clouds: num(c.cloud_cover),
      wind: num(c.wind_speed_10m),
      windDir: num(c.wind_direction_10m),
      rain: num(c.precipitation),
    };
  });
}

/** @returns {Promise<{ lat: number, lon: number }[]>} */
export async function fetchGrid(points, { signal } = {}) {
  const json = await fetchJson(buildGridUrl(points), { signal });
  return parseGrid(json, points);
}
