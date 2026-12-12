/**
 * Builders for API responses shaped exactly like the documented Open-Meteo
 * forecast response (https://open-meteo.com/en/docs#json_return_object).
 * Used by unit tests only; the app itself never ships fixture data.
 */

const pad = (n) => String(n).padStart(2, '0');

/**
 * @param {object} [o]
 * @param {string} [o.now]  local "now", e.g. "2026-12-07T14:15"
 * @param {(hourIndex: number) => object} [o.hour] per-hour overrides (0..167)
 */
export function makeForecast({ now = '2026-12-07T14:15', lat = 8.5, lon = 124.625, hour = () => ({}), current = {}, daily = {} } = {}) {
  const [date] = now.split('T');
  const [y, m, d] = date.split('-').map(Number);

  const times = [];
  const days = [];
  for (let day = 0; day < 7; day++) {
    const dt = new Date(Date.UTC(y, m - 1, d + day));
    const ds = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
    days.push(ds);
    for (let h = 0; h < 24; h++) times.push(`${ds}T${pad(h)}:00`);
  }

  const series = (fn) => times.map((_, i) => ({ ...fn(i), ...hour(i) }));
  const rows = series((i) => {
    const h = i % 24;
    return {
      temperature_2m: Math.round((27 + 5 * Math.sin(((h - 9) / 24) * 2 * Math.PI)) * 10) / 10,
      apparent_temperature: Math.round((28 + 5 * Math.sin(((h - 9) / 24) * 2 * Math.PI)) * 10) / 10,
      precipitation_probability: (h * 7) % 90,
      precipitation: h % 6 === 0 ? 0.4 : 0,
      weather_code: h % 6 === 0 ? 61 : 3,
      wind_speed_10m: 8 + (h % 5),
      wind_gusts_10m: 15 + (h % 7),
      visibility: 24140,
      uv_index: h >= 6 && h <= 17 ? Math.round(7 * Math.sin(((h - 6) / 12) * Math.PI)) : 0,
      is_day: h >= 6 && h < 18 ? 1 : 0,
    };
  });
  const col = (name) => rows.map((r) => r[name]);

  return {
    latitude: lat,
    longitude: lon,
    generationtime_ms: 0.4,
    utc_offset_seconds: 28_800,
    timezone: 'Asia/Manila',
    timezone_abbreviation: 'PST',
    elevation: 12,
    current_units: { temperature_2m: '°C' },
    current: {
      time: now,
      interval: 900,
      temperature_2m: 29.4,
      relative_humidity_2m: 74,
      apparent_temperature: 33.1,
      is_day: 1,
      precipitation: 0,
      weather_code: 3,
      cloud_cover: 88,
      pressure_msl: 1009.6,
      wind_speed_10m: 11.2,
      wind_direction_10m: 95,
      wind_gusts_10m: 22.7,
      ...current,
    },
    hourly_units: { temperature_2m: '°C' },
    hourly: {
      time: times,
      temperature_2m: col('temperature_2m'),
      apparent_temperature: col('apparent_temperature'),
      precipitation_probability: col('precipitation_probability'),
      precipitation: col('precipitation'),
      weather_code: col('weather_code'),
      wind_speed_10m: col('wind_speed_10m'),
      wind_gusts_10m: col('wind_gusts_10m'),
      visibility: col('visibility'),
      uv_index: col('uv_index'),
      is_day: col('is_day'),
    },
    daily_units: { temperature_2m_max: '°C' },
    daily: {
      time: days,
      weather_code: days.map((_, i) => [3, 61, 80, 3, 2, 1, 95][i]),
      temperature_2m_max: days.map((_, i) => 31 + (i % 3)),
      temperature_2m_min: days.map((_, i) => 24 + (i % 2)),
      sunrise: days.map((ds) => `${ds}T05:42`),
      sunset: days.map((ds) => `${ds}T17:36`),
      uv_index_max: days.map(() => 9.4),
      precipitation_sum: days.map((_, i) => [0.4, 6.2, 18.5, 0, 0, 0, 3][i]),
      precipitation_probability_max: days.map((_, i) => [30, 70, 90, 20, 10, 10, 60][i]),
      wind_speed_10m_max: days.map(() => 19),
      wind_gusts_10m_max: days.map(() => 34),
      ...daily,
    },
  };
}

/** Multi-location response: Open-Meteo returns an array when several points are requested. */
export function makeGridResponse(count) {
  return Array.from({ length: count }, (_, i) => ({
    latitude: 10 + i,
    longitude: 120 + i,
    utc_offset_seconds: 0,
    current: {
      time: '2026-12-07T06:15',
      interval: 900,
      temperature_2m: 20 + i,
      relative_humidity_2m: 60 + i,
      pressure_msl: 1008 + i,
      cloud_cover: 10 * i,
      wind_speed_10m: 5 + i,
      wind_direction_10m: (45 * i) % 360,
      precipitation: i % 3 === 0 ? 1.2 : 0,
    },
  }));
}

/** Minimal Response-like object for stubbing fetch. */
export function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}
