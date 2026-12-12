/**
 * Unit conversion and formatting helpers.
 *
 * All weather data is stored in metric units (°C, km/h, mm, hPa, metres).
 * Temperatures are converted only for display, so switching °C/°F never needs
 * a new API request.
 */

/** @typedef {'C' | 'F'} TempUnit */

export const cToF = (c) => (c * 9) / 5 + 32;
export const fToC = (f) => ((f - 32) * 5) / 9;

/**
 * @param {number} celsius
 * @param {TempUnit} unit
 */
export const convertTemp = (celsius, unit) => (unit === 'F' ? cToF(celsius) : celsius);

/**
 * Rounded temperature with an optional degree sign, e.g. "28°".
 * @param {number | null | undefined} celsius
 * @param {TempUnit} unit
 */
export function formatTemp(celsius, unit, { degree = true } = {}) {
  if (!Number.isFinite(celsius)) return '–';
  const rounded = Math.round(convertTemp(celsius, unit));
  return `${rounded}${degree ? '°' : ''}`;
}

/** e.g. "28°C" */
export function formatTempWithUnit(celsius, unit) {
  return Number.isFinite(celsius) ? `${formatTemp(celsius, unit)}${unit}` : '–';
}

export const unitSymbol = (unit) => (unit === 'F' ? '°F' : '°C');

const COMPASS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

/** Converts degrees (direction the wind blows FROM) to a 16-point compass label. */
export function degToCompass(deg) {
  if (!Number.isFinite(deg)) return '–';
  const normalised = ((deg % 360) + 360) % 360;
  return COMPASS[Math.round(normalised / 22.5) % 16];
}

/** Visibility arrives in metres. */
export function formatVisibility(metres) {
  if (!Number.isFinite(metres)) return '–';
  const km = metres / 1000;
  return `${km >= 10 ? km.toFixed(0) : km.toFixed(1)} km`;
}

/** Rainfall in millimetres, keeping small amounts readable. */
export function formatMm(mm) {
  if (!Number.isFinite(mm)) return '–';
  if (mm === 0) return '0 mm';
  return `${mm < 10 ? mm.toFixed(1) : mm.toFixed(0)} mm`;
}

/**
 * WHO UV index categories.
 * @returns {{ label: string, level: 'low' | 'moderate' | 'high' | 'very-high' | 'extreme' } | null}
 */
export function uvInfo(uv) {
  if (!Number.isFinite(uv)) return null;
  if (uv < 3) return { label: 'Low', level: 'low' };
  if (uv < 6) return { label: 'Moderate', level: 'moderate' };
  if (uv < 8) return { label: 'High', level: 'high' };
  if (uv < 11) return { label: 'Very high', level: 'very-high' };
  return { label: 'Extreme', level: 'extreme' };
}

/** Beaufort-style wording for a wind speed in km/h. */
export function windDescriptor(kmh) {
  if (!Number.isFinite(kmh)) return '–';
  const steps = [
    [1, 'Calm'], [6, 'Light air'], [12, 'Light breeze'], [20, 'Gentle breeze'],
    [29, 'Moderate breeze'], [39, 'Fresh breeze'], [50, 'Strong breeze'],
    [62, 'Near gale'], [75, 'Gale'], [89, 'Strong gale'], [103, 'Storm'],
    [118, 'Violent storm'],
  ];
  return steps.find(([limit]) => kmh < limit)?.[1] ?? 'Hurricane force';
}

// ---------------------------------------------------------------------------
// Local-time strings
//
// Open-Meteo (timezone=auto) returns local wall-clock strings such as
// "2026-12-07T14:00" without an offset. They are parsed as plain text so the
// browser's own timezone can never shift them.
// ---------------------------------------------------------------------------

/** @returns {{ y: number, mo: number, d: number, h: number, mi: number } | null} */
export function parseLocalIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso ?? '');
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], h: m[4] == null ? 0 : +m[4], mi: m[5] == null ? 0 : +m[5] };
}

/** "2:05 PM" */
export function formatClock(iso) {
  const t = parseLocalIso(iso);
  if (!t) return '–';
  return `${t.h % 12 || 12}:${String(t.mi).padStart(2, '0')} ${t.h < 12 ? 'AM' : 'PM'}`;
}

/** "2 PM" */
export function formatHour(iso) {
  const t = parseLocalIso(iso);
  if (!t) return '–';
  return `${t.h % 12 || 12} ${t.h < 12 ? 'AM' : 'PM'}`;
}

/** "Mon" or "Monday" for a "YYYY-MM-DD" string. */
export function weekdayName(dateIso, { long = false } = {}) {
  const t = parseLocalIso(dateIso);
  if (!t) return '–';
  const date = new Date(Date.UTC(t.y, t.mo - 1, t.d));
  return new Intl.DateTimeFormat('en-US', { weekday: long ? 'long' : 'short', timeZone: 'UTC' }).format(date);
}

/** "Dec 7" */
export function formatMonthDay(dateIso) {
  const t = parseLocalIso(dateIso);
  if (!t) return '–';
  const date = new Date(Date.UTC(t.y, t.mo - 1, t.d));
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
}

/** "11h 52m" between two local ISO strings of the same day. */
export function daylightLength(sunriseIso, sunsetIso) {
  const a = parseLocalIso(sunriseIso);
  const b = parseLocalIso(sunsetIso);
  if (!a || !b) return '–';
  const minutes = b.h * 60 + b.mi - (a.h * 60 + a.mi);
  if (minutes <= 0) return '–';
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** Wall-clock time in the browser's timezone, e.g. "2:14 PM". */
export function formatBrowserClock(date) {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(date);
}

/** "just now", "3 min ago", "2 h ago". */
export function formatAge(date, now = new Date()) {
  const seconds = Math.max(0, Math.round((now - date) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
