/**
 * Definitions for the data-point map layers (colour scales, labels, legends).
 * Pure functions only, so they can be unit tested without a browser.
 */

import { formatTemp, convertTemp, unitSymbol } from './units.js';

/**
 * Colour stops are [value, hex]. Temperature stops are in °C regardless of the
 * display unit, so colours stay consistent when the person switches to °F.
 */
export const LAYERS = Object.freeze({
  temperature: {
    label: 'Temperature',
    field: 'temperature',
    stops: [[-30, '#6a5acd'], [-15, '#4a7bd8'], [0, '#4fb3e8'], [10, '#58c7a8'], [20, '#9ad35b'], [27, '#f2d24b'], [33, '#f39a3d'], [40, '#e0452d'], [48, '#8e1f3a']],
    ticks: [-20, 0, 20, 40],
  },
  wind: {
    label: 'Wind',
    field: 'wind',
    stops: [[0, '#7fd0c8'], [15, '#61b8e0'], [30, '#5a8fe0'], [50, '#8a63d8'], [75, '#c154b8'], [110, '#e0453a']],
    ticks: [0, 25, 50, 75, 100],
    unit: 'km/h',
  },
  rain: {
    label: 'Rain',
    field: 'rain',
    stops: [[0, '#cfd8de'], [0.1, '#8fd0f0'], [1, '#4ea3e8'], [4, '#2f6fd0'], [10, '#6a45c8'], [25, '#c33cb0']],
    ticks: [0, 1, 4, 10, 25],
    unit: 'mm',
  },
  clouds: {
    label: 'Clouds',
    field: 'clouds',
    stops: [[0, '#f6f1d0'], [25, '#d9e0e6'], [60, '#a9b6c2'], [100, '#6f7f8d']],
    ticks: [0, 25, 50, 75, 100],
    unit: '%',
  },
  humidity: {
    label: 'Humidity',
    field: 'humidity',
    stops: [[0, '#d9b26f'], [30, '#e8dfa0'], [55, '#a6d6a0'], [75, '#5cbfb0'], [100, '#2f7fcf']],
    ticks: [0, 25, 50, 75, 100],
    unit: '%',
  },
  pressure: {
    label: 'Pressure',
    field: 'pressure',
    stops: [[970, '#7a52c9'], [995, '#4f86e0'], [1010, '#5cc3a5'], [1020, '#e8d86a'], [1035, '#f08a3c'], [1050, '#d03a3a']],
    ticks: [980, 1000, 1020, 1040],
    unit: 'hPa',
  },
});

export const LAYER_IDS = Object.freeze(Object.keys(LAYERS));

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/**
 * Interpolated colour for a value on a layer's scale (clamped to its range).
 * @returns {string} hex colour
 */
export function colorFor(layerId, value) {
  const stops = LAYERS[layerId]?.stops;
  if (!stops || !Number.isFinite(value)) return '#9aa7b1';
  if (value <= stops[0][0]) return stops[0][1];
  const last = stops[stops.length - 1];
  if (value >= last[0]) return last[1];
  const i = stops.findIndex(([v]) => v > value);
  const [v0, c0] = stops[i - 1];
  const [v1, c1] = stops[i];
  const t = (value - v0) / (v1 - v0);
  const a = hexToRgb(c0);
  const b = hexToRgb(c1);
  return rgbToHex(a.map((x, k) => x + (b[k] - x) * t));
}

/** Black or white text, whichever reads better on the given hex background. */
export function textColorOn(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.38 ? '#10202b' : '#ffffff';
}

/** Short text printed inside each map bubble. */
export function formatLayerValue(layerId, value, tempUnit) {
  if (!Number.isFinite(value)) return '–';
  switch (layerId) {
    case 'temperature': return formatTemp(value, tempUnit);
    case 'rain': return value < 0.05 ? '0' : value.toFixed(1);
    case 'clouds':
    case 'humidity': return `${Math.round(value)}%`;
    default: return String(Math.round(value));
  }
}

/**
 * Legend data: a CSS gradient plus tick labels positioned by percentage.
 * @returns {{ title: string, gradient: string, ticks: { at: number, label: string }[] } | null}
 */
export function legendFor(layerId, tempUnit) {
  const layer = LAYERS[layerId];
  if (!layer) return null;
  const min = layer.stops[0][0];
  const max = layer.stops[layer.stops.length - 1][0];
  const pct = (v) => ((v - min) / (max - min)) * 100;
  const gradient = `linear-gradient(90deg, ${layer.stops.map(([v, c]) => `${c} ${pct(v).toFixed(1)}%`).join(', ')})`;
  const ticks = layer.ticks
    .filter((v) => v >= min && v <= max)
    .map((v) => ({
      at: pct(v),
      label: layerId === 'temperature' ? String(Math.round(convertTemp(v, tempUnit))) : String(v),
    }));
  const unit = layerId === 'temperature' ? unitSymbol(tempUnit) : layer.unit;
  return { title: `${layer.label} (${unit})`, gradient, ticks };
}
