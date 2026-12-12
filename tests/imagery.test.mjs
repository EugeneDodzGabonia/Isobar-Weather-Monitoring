import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parseWeatherMaps, buildTimeline, buildTileUrl, buildCoverageUrl, describeFrame, freshness,
  fetchWeatherMaps, formatFrameTime, DEFAULT_API_BASE, STALE_AFTER_MIN, describeImageryError, MAX_NATIVE_ZOOM,
} from '../public/js/imagery.js';
import { lonLatToTile, tileToLonLat, sourceTile, wrapTileX, TILE_SIZE } from '../public/js/tiles.js';
import { parseCities, nearestCity, selectVisibleCities, cityToPlace, haversineKm, minPopulationForZoom, labelBox } from '../public/js/cities.js';
import { jsonResponse } from './fixtures.mjs';

const LIVE = JSON.parse(readFileSync(new URL('./fixtures/librewxr-live-weather-maps.json', import.meta.url), 'utf8'));
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// "now" a few minutes after the captured response was generated (1796772870)
const NOW = new Date(1796773000 * 1000);

describe('LibreWXR metadata (real response captured from api.librewxr.net)', () => {
  const maps = parseWeatherMaps(LIVE);

  test('parses 12 observed radar frames at 10 minute steps', () => {
    assert.equal(maps.radar.past.length, 12);
    assert.ok(maps.radar.past.every((f) => f.kind === 'observed'));
    const steps = maps.radar.past.slice(1).map((f, i) => f.ts - maps.radar.past[i].ts);
    assert.ok(steps.every((s) => s === 600));
  });

  test('nowcast frames are labelled as forecasts and lie after the newest observation', () => {
    assert.equal(maps.radar.nowcast.length, 6);
    assert.ok(maps.radar.nowcast.every((f) => f.kind === 'nowcast'));
    assert.ok(maps.radar.nowcast[0].ts > maps.radar.past.at(-1).ts);
  });

  test('satellite frames are observed and hourly', () => {
    assert.equal(maps.satellite.length, 12);
    assert.ok(maps.satellite.every((f) => f.kind === 'observed' && f.path.startsWith('/v2/satellite/')));
    assert.equal(maps.satellite[1].ts - maps.satellite[0].ts, 3600);
  });

  test('NEXRAD Level III colour scheme is chosen by name', () => {
    assert.deepEqual({ id: maps.color.id, name: maps.color.name, ok: maps.color.legendMatches }, { id: 6, name: 'NEXRAD Level III', ok: true });
  });

  test('colour scheme follows the NAME when ids are redefined, and flags a legend mismatch otherwise', () => {
    const moved = structuredClone(LIVE);
    moved.radar.colorSchemes = [{ id: 3, name: 'Something Else' }, { id: 9, name: 'NEXRAD Level III' }];
    assert.equal(parseWeatherMaps(moved).color.id, 9);
    moved.radar.colorSchemes = [{ id: 3, name: 'Something Else' }];
    const other = parseWeatherMaps(moved).color;
    assert.equal(other.id, 3);
    assert.equal(other.legendMatches, false);
    delete moved.radar.colorSchemes;
    assert.equal(parseWeatherMaps(moved).color.id, 6);
  });

  test('generated time and tile base come from the response', () => {
    assert.equal(maps.generated.getTime(), 1796772870 * 1000);
    assert.equal(maps.base, 'https://api.librewxr.net');
    assert.equal(maps.hostIgnored, false);
  });
});

describe('metadata validation', () => {
  test('rejects responses with nothing usable', () => {
    for (const bad of [null, 'x', 42, {}, { radar: {}, satellite: {} }, { radar: { past: [], nowcast: [] } }]) {
      assert.throws(() => parseWeatherMaps(bad), (e) => e.kind === 'bad_data', JSON.stringify(bad));
    }
  });

  test('malformed frames are dropped, duplicates removed, order fixed', () => {
    const json = {
      host: DEFAULT_API_BASE,
      radar: {
        past: [
          { time: 200, path: '/v2/radar/200' }, { time: 100, path: '/v2/radar/100' }, { time: 100, path: '/v2/radar/100' },
          { time: 'x', path: '/v2/radar/1' }, { time: 300, path: 42 }, { time: -5, path: '/v2/radar/5' },
          { time: 400, path: '/v2/radar/../../etc' }, { time: 500, path: 'https://evil.test/x' }, { time: 600, path: '/v2/satellite/600' },
          { time: 700, path: '/v2/radar/7?x=1' }, null,
        ],
      },
    };
    assert.deepEqual(parseWeatherMaps(json).radar.past.map((f) => f.ts), [100, 200]);
  });

  test('nowcast frames that are not after the newest observation are dropped (never invented, never mislabelled)', () => {
    const json = { host: DEFAULT_API_BASE, radar: { past: [{ time: 1000, path: '/v2/radar/1000' }], nowcast: [{ time: 900, path: '/v2/radar/900' }, { time: 1600, path: '/v2/radar/1600' }] } };
    assert.deepEqual(parseWeatherMaps(json).radar.nowcast.map((f) => f.ts), [1600]);
  });

  test('tiles are only requested from the configured origin, even if the response says otherwise', () => {
    const tampered = { ...LIVE, host: 'https://evil.example' };
    const m = parseWeatherMaps(tampered);
    assert.equal(m.base, 'https://api.librewxr.net');
    assert.equal(m.hostIgnored, true);
    assert.equal(parseWeatherMaps({ ...LIVE, host: 'javascript:alert(1)' }).base, 'https://api.librewxr.net');
    assert.equal(parseWeatherMaps({ ...LIVE, host: undefined }).base, 'https://api.librewxr.net');
  });

  test('a self-hosted instance works when its host matches the configured address', () => {
    const m = parseWeatherMaps({ ...LIVE, host: 'http://localhost:8080/' }, { apiBase: 'http://localhost:8080' });
    assert.equal(m.base, 'http://localhost:8080');
    assert.equal(m.hostIgnored, false);
  });
});

describe('timeline', () => {
  const maps = parseWeatherMaps(LIVE);

  test('radar timeline = observed then nowcast; "now" is the newest observed frame', () => {
    const t = buildTimeline(maps, 'radar');
    assert.equal(t.frames.length, 18);
    assert.equal(t.nowIndex, 11);
    assert.equal(t.frames[11].kind, 'observed');
    assert.equal(t.frames[12].kind, 'nowcast');
  });

  test('satellite timeline contains only observed frames', () => {
    const t = buildTimeline(maps, 'satellite');
    assert.equal(t.frames.length, 12);
    assert.equal(t.nowIndex, 11);
    assert.ok(t.frames.every((f) => f.kind === 'observed'));
  });

  test('forecast-only radar is never presented as radar', () => {
    const forecastOnly = { ...maps, radar: { past: [], nowcast: maps.radar.nowcast } };
    assert.equal(buildTimeline(forecastOnly, 'radar'), null);
    assert.equal(buildTimeline({ ...maps, satellite: [] }, 'satellite'), null);
    assert.equal(buildTimeline(maps, 'off'), null);
    assert.equal(buildTimeline(null, 'radar'), null);
  });
});

describe('frame labels and freshness', () => {
  const maps = parseWeatherMaps(LIVE);
  const t = buildTimeline(maps, 'radar');

  test('observed vs forecast wording and relative time', () => {
    const observed = describeFrame(t.frames[11], NOW);
    assert.equal(observed.label, 'Observed');
    assert.equal(observed.isForecast, false);
    assert.match(observed.relative, /min ago|just now/);
    const forecast = describeFrame(t.frames[15], NOW);
    assert.equal(forecast.label, 'Forecast (nowcast)');
    assert.equal(forecast.isForecast, true);
    assert.match(forecast.relative, /^in \d+ min$/);
    assert.match(observed.time, /\d{1,2}:\d{2}\s?[AP]M/);
  });

  test('frame times are shown in a stated timezone', () => {
    assert.match(formatFrameTime(new Date('2026-12-08T22:00:00Z')), /(UTC|GMT|[A-Z]{2,5})/);
  });

  test('fresh when recent, stale when old, none when absent', () => {
    const newest = maps.radar.past.at(-1);
    assert.equal(freshness('radar', newest, NOW).state, 'fresh');
    const later = new Date(newest.time.getTime() + (STALE_AFTER_MIN.radar + 1) * 60_000);
    assert.equal(freshness('radar', newest, later).state, 'stale');
    assert.equal(freshness('radar', undefined, NOW).state, 'none');
  });

  test('live satellite lag (~95 min) still counts as current; 3+ hours does not', () => {
    const newest = maps.satellite.at(-1);
    const generated = maps.generated;
    assert.equal(freshness('satellite', newest, generated).state, 'fresh');
    assert.equal(freshness('satellite', newest, new Date(newest.time.getTime() + 181 * 60_000)).state, 'stale');
  });
});

describe('tile URLs', () => {
  const maps = parseWeatherMaps(LIVE);
  const frame = maps.radar.past.at(-1);

  test('radar tile follows the documented template with colour 6 and 1_1 options', () => {
    assert.equal(
      buildTileUrl(maps.base, frame, 'radar', { z: 5, x: 27, y: 15, colorId: 6 }),
      'https://api.librewxr.net/v2/radar/1796772600/256/5/27/15/6/1_1.png',
    );
  });

  test('satellite tile uses colour 0 and 0_0', () => {
    assert.equal(
      buildTileUrl(maps.base, maps.satellite.at(-1), 'satellite', { z: 3, x: 6, y: 3 }),
      'https://api.librewxr.net/v2/satellite/1796767200/256/3/6/3/0/0_0.png',
    );
  });

  test('coverage tile URL', () => {
    assert.equal(buildCoverageUrl(maps.base, { z: 4, x: 13, y: 7 }), 'https://api.librewxr.net/v2/coverage/0/256/4/13/7/0/0_0.png');
  });

  test('invalid coordinates are refused rather than sent', () => {
    for (const bad of [{ z: -1, x: 0, y: 0 }, { z: 3, x: 1.5, y: 0 }, { z: 3, x: 0, y: NaN }, { z: 3, x: '1/../2', y: 0 }]) {
      assert.throws(() => buildTileUrl(maps.base, frame, 'radar', bad), RangeError, JSON.stringify(bad));
    }
  });
});

describe('tile geometry and geographic alignment', () => {
  test('lon/lat <-> tile round trip', () => {
    for (const [lat, lon] of [[8.48, 124.65], [14.6, 120.98], [-33.87, 151.21], [60, -150], [0, 0]]) {
      for (const z of [2, 7, 12]) {
        const t = lonLatToTile(lat, lon, z);
        const back = tileToLonLat(t.x, t.y, z);
        assert.ok(Math.abs(back.lat - lat) < 1e-9 && Math.abs(back.lon - lon) < 1e-9, `${lat},${lon} z${z}`);
      }
    }
  });

  test('Cagayan de Oro falls in the expected tile at zoom 5', () => {
    const t = lonLatToTile(8.48, 124.65, 5);
    assert.deepEqual([Math.floor(t.x), Math.floor(t.y)], [27, 15]);
  });

  test('Manila at zoom 8 and the north-west corner of tile (0,0)', () => {
    const t = lonLatToTile(14.5995, 120.9842, 8);
    assert.deepEqual([Math.floor(t.x), Math.floor(t.y)], [214, 117]); // checked against the OSM slippy-map formula
    const nw = tileToLonLat(0, 0, 3);
    assert.equal(nw.lon, -180);
    assert.ok(Math.abs(nw.lat - 85.0511) < 1e-3);
  });

  test('x wraps horizontally; y outside the world is rejected', () => {
    assert.equal(wrapTileX(-1, 3), 7);
    assert.equal(wrapTileX(8, 3), 0);
    assert.equal(sourceTile(3, -1, 2, 12).x, 7);
    assert.equal(sourceTile(3, 0, -1, 12), null);
    assert.equal(sourceTile(3, 0, 8, 12), null);
  });

  test('up to the native zoom a tile is used as is', () => {
    assert.deepEqual(sourceTile(MAX_NATIVE_ZOOM, 3000, 1800, MAX_NATIVE_ZOOM), { z: 12, x: 3000, y: 1800, scale: 1, offsetX: 0, offsetY: 0 });
  });

  test('over-zoomed tiles sample exactly the matching region of the parent tile (geographically aligned)', () => {
    for (const [zoom, x, y] of [[13, 6001, 3601], [14, 12003, 7203], [15, 24007, 14407]]) {
      const s = sourceTile(zoom, x, y, 12);
      assert.equal(s.z, 12);
      // centre of the requested tile, as a position inside the enlarged parent image
      const parentFracX = s.x + (s.offsetX + TILE_SIZE / 2) / (TILE_SIZE * s.scale);
      const parentFracY = s.y + (s.offsetY + TILE_SIZE / 2) / (TILE_SIZE * s.scale);
      const viaParent = tileToLonLat(parentFracX, parentFracY, 12);
      const direct = tileToLonLat(x + 0.5, y + 0.5, zoom);
      assert.ok(Math.abs(viaParent.lat - direct.lat) < 1e-9 && Math.abs(viaParent.lon - direct.lon) < 1e-9, `z${zoom}`);
    }
  });

  test('beyond three over-zoom levels imagery is not drawn', () => {
    assert.equal(sourceTile(15, 0, 0, 12) !== null, true);
    assert.equal(sourceTile(16, 0, 0, 12), null);
  });
});

describe('fetchWeatherMaps (direct, with relay fallback)', () => {
  test('uses the documented endpoint and returns validated data', async () => {
    let url = '';
    globalThis.fetch = async (u) => { url = String(u); return jsonResponse(LIVE); };
    const { maps, via } = await fetchWeatherMaps();
    assert.equal(url, 'https://api.librewxr.net/public/weather-maps.json');
    assert.equal(via, 'direct');
    assert.equal(maps.radar.past.length, 12);
  });

  test('falls back to this app\'s relay when the direct request cannot be made, and says so', async () => {
    const calls = [];
    globalThis.fetch = async (u) => {
      calls.push(String(u));
      if (String(u).startsWith('https://api.librewxr.net')) throw new TypeError('Failed to fetch');
      return jsonResponse(LIVE);
    };
    const r = await fetchWeatherMaps({ proxyUrl: '/api/radar/weather-maps.json' });
    assert.equal(r.via, 'relay');
    assert.deepEqual(calls, ['https://api.librewxr.net/public/weather-maps.json', '/api/radar/weather-maps.json']);
  });

  test('prefers the relay once it is known to be needed', async () => {
    const calls = [];
    globalThis.fetch = async (u) => { calls.push(String(u)); return jsonResponse(LIVE); };
    await fetchWeatherMaps({ proxyUrl: '/relay', preferProxy: true });
    assert.deepEqual(calls, ['/relay']);
  });

  test('a rate limit is reported immediately and not retried through the relay', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return jsonResponse({}, { status: 429 }); };
    await assert.rejects(fetchWeatherMaps({ proxyUrl: '/relay' }), (e) => e.kind === 'rate_limit');
    assert.equal(calls, 1);
  });

  test('an ANSWER from LibreWXR that is an error or malformed is reported as is, not retried through the relay', async () => {
    for (const [reply, kind] of [[jsonResponse({}, { status: 503 }), 'server'], [jsonResponse({}, { status: 404 }), 'client'], [jsonResponse({ nonsense: 1 }), 'bad_data']]) {
      let calls = 0;
      globalThis.fetch = async () => { calls++; return reply; };
      await assert.rejects(fetchWeatherMaps({ proxyUrl: '/relay' }), (e) => e.kind === kind, kind);
      assert.equal(calls, 1, `${kind}: the relay must not be asked`);
    }
  });

  test('when the relay is preferred and is itself broken, the direct route is tried; bad data is not', async () => {
    const calls = [];
    globalThis.fetch = async (u) => { calls.push(String(u)); return String(u) === '/relay' ? jsonResponse({}, { status: 502 }) : jsonResponse(LIVE); };
    const ok = await fetchWeatherMaps({ proxyUrl: '/relay', preferProxy: true });
    assert.equal(ok.via, 'direct');
    assert.deepEqual(calls, ['/relay', 'https://api.librewxr.net/public/weather-maps.json']);
    calls.length = 0;
    globalThis.fetch = async (u) => { calls.push(String(u)); return jsonResponse({ nonsense: 1 }); };
    await assert.rejects(fetchWeatherMaps({ proxyUrl: '/relay', preferProxy: true }), (e) => e.kind === 'bad_data');
    assert.deepEqual(calls, ['/relay']);
  });

  test('both routes failing reports the failure; garbage is rejected as bad_data', async () => {
    globalThis.fetch = async () => { throw new TypeError('down'); };
    await assert.rejects(fetchWeatherMaps({ proxyUrl: '/relay' }), (e) => e.kind === 'offline');
    globalThis.fetch = async () => jsonResponse({ nonsense: true });
    await assert.rejects(fetchWeatherMaps(), (e) => e.kind === 'bad_data');
    assert.match(describeImageryError({ kind: 'bad_data' }), /could not be used/);
    assert.match(describeImageryError({ kind: 'offline' }), /could not be reached/);
  });
});

describe('cities: parsing and nearest-city lookup', () => {
  const file = JSON.parse(readFileSync(new URL('../public/data/cities.json', import.meta.url), 'utf8'));
  const { cities, source } = parseCities(file);

  test('bundled GeoNames list is valid and complete', () => {
    assert.ok(cities.length > 4000);
    assert.match(source, /GeoNames/);
    assert.ok(cities.every((c) => Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && c.name));
    assert.ok(cities.every((c, i) => c.id === i && (i === 0 || c.pop <= cities[i - 1].pop)));
  });

  test('Philippine cities are present with a country name', () => {
    const cdo = cities.find((c) => c.name === 'Cagayan de Oro');
    assert.equal(cdo.country, 'Philippines');
    assert.equal(cdo.admin, 'Misamis Oriental');
    assert.deepEqual(cityToPlace(cdo), { lat: cdo.lat, lon: cdo.lon, name: 'Cagayan de Oro', detail: 'Misamis Oriental, Philippines' });
    for (const name of ['Manila', 'Davao', 'Cebu City', 'Zamboanga', 'Iloilo', 'General Santos', 'Pasay', 'Angeles City', 'Puerto Princesa', 'Tagum City', 'Naga', 'San Pablo']) {
      assert.ok(cities.some((c) => c.name === name && c.cc === 'PH'), name);
    }
    assert.ok(cities.filter((c) => c.cc === 'PH').length > 1300);
  });

  test('Philippine list holds cities and municipalities, not barangays (neighbourhoods)', () => {
    const ph = new Set(cities.filter((c) => c.cc === 'PH').map((c) => c.name));
    for (const barangay of ['Balulang', 'Budta', 'Malingao', 'Mansilingan', 'Mantampay', 'Magugpo Poblacion', 'NIA Valencia', 'Panalanoy', 'Guyong', 'Muricay', 'Bulaon']) {
      assert.ok(!ph.has(barangay), `${barangay} is a barangay and must not be selectable`);
    }
    const phCities = cities.filter((c) => c.cc === 'PH');
    const withProvince = phCities.filter((c) => c.admin).length;
    assert.ok(withProvince / phCities.length > 0.99, `${withProvince} of ${phCities.length} have a province`); // a few (e.g. independent Cotabato City) legitimately have none
  });

  test('nearest city names a detected position without using coordinates', () => {
    const near = nearestCity(cities, 8.4542, 124.6319); // Google's centre for the city, ~3.5 km from the list's
    assert.equal(near.city.name, 'Cagayan de Oro', 'a point inside the city must not be named after a neighbourhood');
    assert.ok(near.km < 5);
    assert.equal(nearestCity(cities, 0, -140), null, 'open ocean has no city nearby');
    assert.ok(Math.abs(haversineKm(0, 0, 0, 1) - 111.2) < 0.5);
  });

  test('malformed rows are skipped', () => {
    const parsed = parseCities({ cities: [['A', 1, 2, 'XX', 10, 'Prov'], ['', 1, 2, 'XX', 10], ['B', 'x', 2, 'XX', 1], ['C', 95, 0, 'XX', 1], 'junk', ['D', 3, 4, 'XX']], countries: { XX: 'Xland' } });
    assert.deepEqual(parsed.cities.map((c) => [c.name, c.country, c.pop, cityToPlace(c).detail]), [['A', 'Xland', 10, 'Prov, Xland'], ['D', 'Xland', 0, 'Xland']]);
    assert.throws(() => parseCities({}));
  });
});

describe('cities: which markers are shown', () => {
  const { cities } = parseCities(JSON.parse(readFileSync(new URL('../public/data/cities.json', import.meta.url), 'utf8')));
  const view = (o) => ({ south: 5, north: 12, west: 120, east: 128, width: 1000, height: 700, zoom: 7, ...o });

  test('returns only cities inside the view, biggest first, within the cap', () => {
    const shown = selectVisibleCities(cities, view(), { max: 25 });
    assert.ok(shown.length > 0 && shown.length <= 25);
    assert.ok(shown.every(({ city, x, y }) => city.lat >= 5 && city.lat <= 12 && city.lon >= 120 && city.lon <= 128 && x >= 0 && x <= 1000 && y >= 0 && y <= 700));
    assert.ok(shown.some(({ city }) => city.name === 'Cagayan de Oro'));
  });

  test('labels never overlap', () => {
    for (const v of [view({ width: 500, height: 400 }), view({ south: -60, north: 70, west: -253.125, east: 253.125, width: 1440, height: 836, zoom: 2 })]) {
      const shown = selectVisibleCities(cities, v, { max: 100 });
      const boxes = shown.map(({ city, x, y }) => labelBox(x, y, city.name));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]; const b = boxes[j];
          assert.ok(!(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1), `${shown[i].city.name} overlaps ${shown[j].city.name}`);
        }
      }
    }
  });

  test('a view wider than the world draws each city at the copy that was collision-checked', () => {
    // 506 degrees wide: Shanghai exists at lon 121.5 and at -238.5; the marker must be where x says it is.
    const v = { south: -77.46, north: 83.83, west: -253.125, east: 253.125, width: 1440, height: 836, zoom: 2 };
    const shown = selectVisibleCities(cities, v, { max: 60 });
    for (const { city, lon, x } of shown) {
      assert.ok(Math.abs(((lon - v.west) / (v.east - v.west)) * v.width - x) < 1e-6, `${city.name}: marker lon ${lon} disagrees with x ${x}`);
      const turns = (lon - city.lon) / 360;
      assert.ok(Math.abs(turns - Math.round(turns)) < 1e-9, `${city.name}: lon must be the city's longitude plus whole turns`);
    }
    assert.equal(shown.filter((s) => s.city.name === 'Shanghai').length, 1, 'one marker per city');
    const shanghai = shown.find((s) => s.city.name === 'Shanghai');
    assert.ok(Math.abs(shanghai.lon - 121.458) < 1e-9, 'the copy nearest the middle of the view is used');
  });

  test('zooming out hides small cities; the selected city can be excluded', () => {
    const world = selectVisibleCities(cities, view({ south: -60, north: 70, west: -180, east: 180, zoom: 2 }), { max: 500 });
    assert.ok(world.every(({ city }) => city.pop >= minPopulationForZoom(2)));
    const first = selectVisibleCities(cities, view(), { max: 10 })[0].city;
    assert.ok(!selectVisibleCities(cities, view(), { max: 10, excludeId: first.id }).some(({ city }) => city.id === first.id));
  });

  test('works across the antimeridian and with degenerate views', () => {
    const fiji = selectVisibleCities(cities, view({ south: -25, north: -10, west: 170, east: -170, width: 800, height: 500 }), { max: 40 });
    assert.ok(fiji.every(({ x }) => x >= 0 && x <= 800));
    assert.deepEqual(selectVisibleCities(cities, view({ width: 0 })), []);
    assert.deepEqual(selectVisibleCities(cities, view({ south: 12, north: 5 })), []);
    assert.deepEqual(selectVisibleCities([], view()), []);
  });
});
