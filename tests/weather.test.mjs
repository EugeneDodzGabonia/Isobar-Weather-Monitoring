import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  cToF, fToC, formatTemp, formatTempWithUnit, degToCompass, formatClock, formatHour,
  weekdayName, daylightLength, uvInfo, windDescriptor, formatVisibility, formatMm, formatAge,
} from '../public/js/units.js';
import {
  buildForecastUrl, parseForecast, describeWeather, deriveAdvisories, advisoryDetail,
  buildGridPoints, buildGridUrl, parseGrid, fetchJson, fetchForecast,
  WeatherError, describeError, THRESHOLDS,
} from '../public/js/weather.js';
import { makeForecast, makeGridResponse, jsonResponse } from './fixtures.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('units', () => {
  test('Celsius and Fahrenheit conversion', () => {
    assert.equal(cToF(0), 32);
    assert.equal(cToF(100), 212);
    assert.equal(cToF(-40), -40);
    assert.ok(Math.abs(fToC(98.6) - 37) < 1e-9);
  });

  test('formatTemp rounds, converts and handles missing values', () => {
    assert.equal(formatTemp(29.4, 'C'), '29°');
    assert.equal(formatTemp(29.4, 'F'), '85°');
    assert.equal(formatTemp(-0.2, 'C'), '0°');
    assert.equal(formatTemp(null, 'C'), '–');
    assert.equal(formatTemp(undefined, 'F'), '–');
    assert.equal(formatTempWithUnit(21, 'F'), '70°F');
    assert.equal(formatTemp(21, 'C', { degree: false }), '21');
  });

  test('compass directions wrap correctly', () => {
    assert.equal(degToCompass(0), 'N');
    assert.equal(degToCompass(360), 'N');
    assert.equal(degToCompass(95), 'E');
    assert.equal(degToCompass(225), 'SW');
    assert.equal(degToCompass(-90), 'W');
    assert.equal(degToCompass(NaN), '–');
  });

  test('local time strings are never shifted by the browser timezone', () => {
    assert.equal(formatClock('2026-12-07T00:05'), '12:05 AM');
    assert.equal(formatClock('2026-12-07T12:00'), '12:00 PM');
    assert.equal(formatClock('2026-12-07T17:36'), '5:36 PM');
    assert.equal(formatHour('2026-12-07T15:00'), '3 PM');
    assert.equal(formatClock(null), '–');
    assert.equal(weekdayName('2026-12-07'), 'Mon');
    assert.equal(weekdayName('2026-12-07', { long: true }), 'Monday');
    assert.equal(daylightLength('2026-12-07T05:42', '2026-12-07T17:36'), '11h 54m');
    assert.equal(daylightLength(null, null), '–');
  });

  test('UV, wind, visibility and rain labels', () => {
    assert.equal(uvInfo(2.9).level, 'low');
    assert.equal(uvInfo(3).level, 'moderate');
    assert.equal(uvInfo(8).label, 'Very high');
    assert.equal(uvInfo(11).level, 'extreme');
    assert.equal(uvInfo(null), null);
    assert.equal(windDescriptor(0), 'Calm');
    assert.equal(windDescriptor(30), 'Fresh breeze');
    assert.equal(windDescriptor(150), 'Hurricane force');
    assert.equal(formatVisibility(24140), '24 km');
    assert.equal(formatVisibility(3500), '3.5 km');
    assert.equal(formatMm(0), '0 mm');
    assert.equal(formatMm(2.345), '2.3 mm');
    assert.equal(formatMm(14.6), '15 mm');
  });

  test('relative age wording', () => {
    const now = new Date('2026-12-07T10:00:00Z');
    assert.equal(formatAge(new Date('2026-12-07T09:59:40Z'), now), 'just now');
    assert.equal(formatAge(new Date('2026-12-07T09:57:00Z'), now), '3 min ago');
    assert.equal(formatAge(new Date('2026-12-07T07:00:00Z'), now), '3 h ago');
  });
});

describe('forecast request', () => {
  test('uses documented endpoint and parameters', () => {
    const url = new URL(buildForecastUrl(8.4822, 124.6472));
    assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
    assert.equal(url.searchParams.get('latitude'), '8.4822');
    assert.equal(url.searchParams.get('longitude'), '124.6472');
    assert.equal(url.searchParams.get('timezone'), 'auto');
    assert.equal(url.searchParams.get('forecast_days'), '7');
    assert.equal(url.searchParams.get('wind_speed_unit'), 'kmh');
    for (const v of ['temperature_2m', 'apparent_temperature', 'pressure_msl', 'cloud_cover', 'wind_gusts_10m']) {
      assert.ok(url.searchParams.get('current').split(',').includes(v), `current has ${v}`);
    }
    for (const v of ['visibility', 'uv_index', 'precipitation_probability']) {
      assert.ok(url.searchParams.get('hourly').split(',').includes(v), `hourly has ${v}`);
    }
    for (const v of ['sunrise', 'sunset', 'precipitation_sum', 'uv_index_max']) {
      assert.ok(url.searchParams.get('daily').split(',').includes(v), `daily has ${v}`);
    }
  });

  test('handles negative coordinates', () => {
    const url = new URL(buildForecastUrl(-33.8688, -70.6693));
    assert.equal(url.searchParams.get('latitude'), '-33.8688');
    assert.equal(url.searchParams.get('longitude'), '-70.6693');
  });
});

describe('parseForecast', () => {
  const model = parseForecast(makeForecast(), new Date('2026-12-07T06:15:00Z'));

  test('maps current conditions', () => {
    assert.equal(model.current.temp, 29.4);
    assert.equal(model.current.feelsLike, 33.1);
    assert.equal(model.current.humidity, 74);
    assert.equal(model.current.pressure, 1009.6);
    assert.equal(model.current.windDir, 95);
    assert.equal(model.current.cloudCover, 88);
    assert.equal(model.current.isDay, true);
  });

  test('hourly list covers the next 24 hours starting at the current hour', () => {
    assert.equal(model.hourly.length, 24);
    assert.equal(model.hourly[0].time, '2026-12-07T14:00');
    assert.equal(model.hourly[23].time, '2026-12-08T13:00');
  });

  test('visibility and UV are read from the current hour', () => {
    assert.equal(model.current.visibility, 24140);
    assert.equal(model.current.uv, model.hourly[0].uv);
  });

  test('daily list has seven days with today first', () => {
    assert.equal(model.daily.length, 7);
    assert.equal(model.today.date, '2026-12-07');
    assert.equal(model.today.min, 24);
    assert.equal(model.today.max, 31);
    assert.equal(model.today.sunrise, '2026-12-07T05:42');
    assert.equal(model.today.sunset, '2026-12-07T17:36');
  });

  test('null values stay null instead of being invented', () => {
    const json = makeForecast({ hour: (i) => (i === 14 ? { visibility: null, uv_index: null } : {}) });
    const m = parseForecast(json);
    assert.equal(m.current.visibility, null);
    assert.equal(m.current.uv, null);
  });

  test('rejects responses without usable data', () => {
    assert.throws(() => parseForecast({}), (e) => e.kind === 'bad_data');
    assert.throws(() => parseForecast({ current: { temperature_2m: null }, hourly: { time: [] }, daily: { time: [] } }), (e) => e.kind === 'bad_data');
    const noDaily = makeForecast();
    delete noDaily.daily;
    assert.throws(() => parseForecast(noDaily), (e) => e.kind === 'bad_data');
  });

  test('weather codes map to labels and icons', () => {
    assert.deepEqual(describeWeather(0), { label: 'Clear sky', icon: 'clear', isDay: true });
    assert.equal(describeWeather(63).icon, 'rain');
    assert.equal(describeWeather(95).icon, 'thunder');
    assert.equal(describeWeather(75).label, 'Heavy snow');
    assert.equal(describeWeather(1234).label, 'Conditions unavailable');
    assert.equal(describeWeather(null).icon, 'cloudy');
  });
});

describe('forecast notices (derived, not official warnings)', () => {
  test('calm forecast produces no notices', () => {
    assert.deepEqual(deriveAdvisories(parseForecast(makeForecast())), []);
  });

  test('heavy rain, gusts and thunderstorms are detected with strongest hour', () => {
    const json = makeForecast({
      hour: (i) => {
        if (i === 16) return { precipitation: 12.4, weather_code: 65 };
        if (i === 18) return { wind_gusts_10m: 95 };
        if (i === 20) return { weather_code: 95 };
        return {};
      },
    });
    const notices = deriveAdvisories(parseForecast(json));
    const byId = Object.fromEntries(notices.map((n) => [n.id, n]));
    assert.equal(byId['heavy-rain'].level, 'advisory');
    assert.equal(byId['heavy-rain'].metric.value, 12.4);
    assert.equal(byId['strong-wind'].level, 'warning');
    assert.equal(byId.thunderstorm.level, 'advisory');
    assert.equal(notices[0].level, 'warning', 'warnings sort first');
    assert.match(advisoryDetail(byId['heavy-rain'], 'C'), /12 mm per hour around 4 PM/);
    assert.match(advisoryDetail(byId['strong-wind'], 'C'), /95 km\/h around 6 PM/);
  });

  test('heat notices follow the temperature unit', () => {
    const json = makeForecast({ hour: (i) => (i === 15 ? { apparent_temperature: 42 } : {}) });
    const [heat] = deriveAdvisories(parseForecast(json));
    assert.equal(heat.id, 'heat');
    assert.equal(heat.level, 'warning');
    assert.match(advisoryDetail(heat, 'C'), /42°C/);
    assert.match(advisoryDetail(heat, 'F'), /108°F/);
  });

  test('values just under thresholds do not trigger', () => {
    const json = makeForecast({
      hour: (i) => (i === 15 ? { precipitation: THRESHOLDS.heavyRainMmH - 0.1, wind_gusts_10m: THRESHOLDS.gustAdvisoryKmh - 1 } : {}),
    });
    assert.deepEqual(deriveAdvisories(parseForecast(json)), []);
  });

  test('daily rainfall total and low visibility', () => {
    const json = makeForecast({
      daily: { precipitation_sum: [120, 0, 0, 0, 0, 0, 0] },
      hour: (i) => (i === 15 ? { visibility: 400 } : {}),
    });
    const ids = deriveAdvisories(parseForecast(json)).map((n) => n.id);
    assert.ok(ids.includes('rain-total'));
    assert.ok(ids.includes('visibility'));
  });
});

describe('map data layer sampling', () => {
  test('grid points are cell centres inside the bounds', () => {
    const pts = buildGridPoints({ south: 0, north: 10, west: 100, east: 130 }, 3, 2);
    assert.equal(pts.length, 6);
    assert.deepEqual(pts[0], { lat: 7.5, lon: 105 });
    assert.deepEqual(pts[5], { lat: 2.5, lon: 125 });
  });

  test('antimeridian crossing keeps points contiguous and URL longitudes normalised', () => {
    const pts = buildGridPoints({ south: -10, north: 10, west: 170, east: -170 }, 2, 1);
    assert.deepEqual(pts.map((p) => p.lon), [175, 185]);
    const url = new URL(buildGridUrl(pts));
    assert.equal(url.searchParams.get('longitude'), '175.00,-175.00');
  });

  test('latitudes are clamped away from the poles', () => {
    const pts = buildGridPoints({ south: -90, north: 90, west: -180, east: 180 }, 1, 1);
    assert.equal(pts[0].lat, 0);
    assert.ok(buildGridPoints({ south: -90, north: 90, west: 0, east: 10 }, 1, 2).every((p) => Math.abs(p.lat) < 85));
  });

  test('multi-point response maps back onto requested points', () => {
    const pts = buildGridPoints({ south: 0, north: 10, west: 0, east: 10 }, 2, 2);
    const grid = parseGrid(makeGridResponse(4), pts);
    assert.equal(grid.length, 4);
    assert.equal(grid[2].lat, pts[2].lat);
    assert.equal(grid[3].temperature, 23);
    assert.equal(grid[1].windDir, 45);
  });

  test('single-point response (object, not array) is accepted; size mismatch is rejected', () => {
    const one = parseGrid(makeGridResponse(1)[0], [{ lat: 1, lon: 1 }]);
    assert.equal(one.length, 1);
    assert.throws(() => parseGrid(makeGridResponse(3), [{ lat: 1, lon: 1 }]), (e) => e.kind === 'bad_data');
  });
});

describe('fetchJson error handling', () => {
  test('returns parsed JSON on success', async () => {
    globalThis.fetch = async () => jsonResponse({ ok: 1 });
    assert.deepEqual(await fetchJson('https://example.test'), { ok: 1 });
  });

  test('HTTP 429 is a rate_limit error and is not retried', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return jsonResponse({}, { status: 429 }); };
    await assert.rejects(fetchJson('https://example.test'), (e) => e.kind === 'rate_limit' && e.status === 429);
    assert.equal(calls, 1);
    assert.match(describeError({ kind: 'rate_limit' }), /rate-limiting/);
  });

  test('HTTP 400 surfaces the API reason and is not retried', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return jsonResponse({ error: true, reason: 'bad variable' }, { status: 400 }); };
    await assert.rejects(fetchJson('https://example.test'), (e) => e.kind === 'client' && /bad variable/.test(e.message));
    assert.equal(calls, 1);
  });

  test('server errors are retried once, then reported', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return jsonResponse({}, { status: 503 }); };
    await assert.rejects(fetchJson('https://example.test'), (e) => e.kind === 'server');
    assert.equal(calls, 2);
  });

  test('a transient failure followed by success recovers', async () => {
    let calls = 0;
    globalThis.fetch = async () => (++calls === 1 ? jsonResponse({}, { status: 502 }) : jsonResponse({ ok: true }));
    assert.deepEqual(await fetchJson('https://example.test'), { ok: true });
  });

  test('network failure is reported as offline', async () => {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(fetchJson('https://example.test', { retries: 0 }), (e) => e.kind === 'offline');
  });

  test('caller abort is reported as aborted and never retried', async () => {
    const ctrl = new AbortController();
    let calls = 0;
    globalThis.fetch = async (_url, { signal }) => {
      calls++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const pending = fetchJson('https://example.test', { signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(pending, (e) => e.kind === 'aborted');
    assert.equal(calls, 1);
  });

  test('timeout is reported as timeout', async () => {
    globalThis.fetch = async (_url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    // AbortSignal.timeout() uses an unref'd timer in Node, so keep the loop alive for the test.
    const keepAlive = setTimeout(() => {}, 500);
    await assert.rejects(fetchJson('https://example.test', { timeoutMs: 20, retries: 0 }), (e) => e.kind === 'timeout');
    clearTimeout(keepAlive);
  });

  test('fetchForecast end to end with a fixture response', async () => {
    let requested = '';
    globalThis.fetch = async (url) => { requested = String(url); return jsonResponse(makeForecast()); };
    const model = await fetchForecast(8.5, 124.6);
    assert.match(requested, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    assert.equal(model.hourly.length, 24);
  });

  test('every error kind has a message', () => {
    for (const kind of ['offline', 'timeout', 'rate_limit', 'server', 'client', 'bad_data', 'other']) {
      assert.ok(describeError(new WeatherError(kind === 'other' ? 'aborted' : kind, 'x')).length > 10);
    }
  });
});
