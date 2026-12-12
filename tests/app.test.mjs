import { test, describe, afterEach, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { colorFor, textColorOn, formatLayerValue, legendFor, LAYERS, LAYER_IDS } from '../public/js/layers.js';
import { nameFromGeocoderResults, searchOpenMeteo, describeLocationError } from '../public/js/location.js';
import http from 'node:http';
import { createAppServer, buildClientConfig, resolvePublicPath, loadEnvFile, resolveLibreWxrUrl, RELAY_PATH } from '../server.mjs';
import { jsonResponse } from './fixtures.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe('map layer scales', () => {
  test('colours interpolate between stops and clamp outside the range', () => {
    assert.equal(colorFor('temperature', -100), LAYERS.temperature.stops[0][1]);
    assert.equal(colorFor('temperature', 100), LAYERS.temperature.stops.at(-1)[1]);
    assert.equal(colorFor('temperature', 0), '#4fb3e8');
    const mid = colorFor('humidity', 15);
    assert.match(mid, /^#[0-9a-f]{6}$/);
    assert.notEqual(mid, colorFor('humidity', 0));
    assert.equal(colorFor('temperature', null), '#9aa7b1');
  });

  test('every layer has valid, ascending stops and in-range ticks', () => {
    for (const id of LAYER_IDS) {
      const { stops, ticks } = LAYERS[id];
      assert.ok(stops.every(([v], i) => i === 0 || v > stops[i - 1][0]), `${id} ascending`);
      assert.ok(stops.every(([, c]) => /^#[0-9a-f]{6}$/i.test(c)), `${id} hex`);
      assert.ok(ticks.every((t) => t >= stops[0][0] && t <= stops.at(-1)[0]), `${id} ticks`);
    }
  });

  test('label text contrasts with its background', () => {
    assert.equal(textColorOn('#f6f1d0'), '#10202b');
    assert.equal(textColorOn('#6a45c8'), '#ffffff');
  });

  test('bubble text and legends follow the temperature unit', () => {
    assert.equal(formatLayerValue('temperature', 30, 'C'), '30°');
    assert.equal(formatLayerValue('temperature', 30, 'F'), '86°');
    assert.equal(formatLayerValue('rain', 0.01, 'C'), '0');
    assert.equal(formatLayerValue('rain', 2.26, 'C'), '2.3');
    assert.equal(formatLayerValue('humidity', 73.6, 'C'), '74%');
    assert.equal(formatLayerValue('wind', null, 'C'), '–');
    const c = legendFor('temperature', 'C');
    const f = legendFor('temperature', 'F');
    assert.equal(c.title, 'Temperature (°C)');
    assert.equal(f.title, 'Temperature (°F)');
    assert.deepEqual(c.ticks.map((t) => t.label), ['-20', '0', '20', '40']);
    assert.deepEqual(f.ticks.map((t) => t.label), ['-4', '32', '68', '104']);
    assert.ok(c.ticks.every((t) => t.at >= 0 && t.at <= 100));
    assert.match(c.gradient, /^linear-gradient\(90deg, #6a5acd 0\.0%/);
    assert.equal(legendFor('nope', 'C'), null);
  });
});

describe('location helpers', () => {
  test('Google geocoder results become a short name and a detail line', () => {
    const results = [
      { address_components: [{ long_name: '12', types: ['street_number'] }, { long_name: 'Corrales Ave', types: ['route'] }] },
      { address_components: [
        { long_name: 'Cagayan de Oro', types: ['locality', 'political'] },
        { long_name: 'Misamis Oriental', types: ['administrative_area_level_2'] },
        { long_name: 'Northern Mindanao', types: ['administrative_area_level_1'] },
        { long_name: 'Philippines', types: ['country'] },
      ] },
    ];
    assert.deepEqual(nameFromGeocoderResults(results), { name: 'Cagayan de Oro', detail: 'Northern Mindanao, Philippines' });
  });

  test('falls back through the hierarchy when there is no city', () => {
    const ocean = [{ address_components: [{ long_name: 'Pacific Ocean', types: ['establishment'] }] }];
    assert.equal(nameFromGeocoderResults(ocean), null);
    const country = [{ address_components: [{ long_name: 'Mongolia', types: ['country'] }] }];
    assert.deepEqual(nameFromGeocoderResults(country), { name: 'Mongolia', detail: '' });
    assert.equal(nameFromGeocoderResults([]), null);
    assert.equal(nameFromGeocoderResults(undefined), null);
  });

  test('Open-Meteo geocoding responses are normalised; empty responses give no results', async () => {
    let requested = '';
    globalThis.fetch = async (url) => {
      requested = String(url);
      return jsonResponse({ results: [
        { name: 'Cagayan de Oro', latitude: 8.48, longitude: 124.65, admin1: 'Northern Mindanao', country: 'Philippines' },
        { name: 'Broken', latitude: null, longitude: 1 },
      ] });
    };
    const found = await searchOpenMeteo('Cagayan de Oro');
    assert.deepEqual(found, [{ lat: 8.48, lon: 124.65, name: 'Cagayan de Oro', detail: 'Northern Mindanao, Philippines' }]);
    assert.match(requested, /^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?/);
    assert.match(requested, /name=Cagayan\+de\+Oro/);

    globalThis.fetch = async () => jsonResponse({ generationtime_ms: 0.2 });
    assert.deepEqual(await searchOpenMeteo('zzzzzz'), []);
  });

  test('each location failure has guidance', () => {
    for (const kind of ['denied', 'timeout', 'insecure', 'unsupported', 'unavailable']) {
      assert.match(describeLocationError({ kind }), /search|click|try/i);
    }
  });
});

describe('storage', () => {
  class MemoryStorage {
    #d = new Map();
    getItem(k) { return this.#d.has(k) ? this.#d.get(k) : null; }
    setItem(k, v) { this.#d.set(k, String(v)); }
  }
  let storage;
  const load = async () => import(`../public/js/storage.js?${Math.random()}`);
  const place = (n, lat = 10, lon = 20) => ({ name: n, lat, lon, detail: 'X' });

  before(() => { storage = new MemoryStorage(); globalThis.localStorage = storage; });
  after(() => { delete globalThis.localStorage; });

  test('preferences default sanely and reject junk', async () => {
    const s = await load();
    assert.equal(s.loadPrefs().unit, 'C');
    s.savePrefs({ unit: 'F', theme: 'dark', layer: 'wind' });
    assert.deepEqual({ ...s.loadPrefs() }, { ...s.DEFAULT_PREFS, unit: 'F', theme: 'dark', layer: 'wind' });
    storage.setItem('isobar:prefs', JSON.stringify({ unit: 'K', theme: 'neon' }));
    assert.equal(s.loadPrefs().unit, 'C');
    assert.equal(s.loadPrefs().theme, null);
    storage.setItem('isobar:prefs', '{not json');
    assert.equal(s.loadPrefs().unit, 'C');
  });

  test('favourites toggle on and off, dedupe by ~1 km, and cap at 20', async () => {
    const s = await load();
    storage.setItem('isobar:favorites', '[]');
    assert.equal(s.toggleFavorite(place('A')).added, true);
    assert.equal(s.isFavorite(place('A', 10.001, 20.001)), true);
    assert.equal(s.toggleFavorite(place('A')).added, false);
    assert.equal(s.getFavorites().length, 0);
    for (let i = 0; i < 25; i++) s.toggleFavorite(place(`P${i}`, i, i));
    assert.equal(s.getFavorites().length, 20);
    assert.equal(s.getFavorites()[0].name, 'P24');
  });

  test('recents keep newest first, no duplicates, max 8', async () => {
    const s = await load();
    storage.setItem('isobar:recents', '[]');
    for (let i = 0; i < 12; i++) s.pushRecent(place(`R${i}`, i, i));
    s.pushRecent(place('R5 again', 5, 5));
    const names = s.getRecents().map((p) => p.name);
    assert.equal(names.length, 8);
    assert.equal(names[0], 'R5 again');
    assert.equal(names.filter((n) => n.startsWith('R5')).length, 1);
    assert.deepEqual(s.clearRecents(), []);
  });

  test('corrupt or invalid saved places are ignored', async () => {
    const s = await load();
    storage.setItem('isobar:favorites', JSON.stringify([place('ok'), { name: 'bad', lat: 'x', lon: 1 }, { name: '', lat: 1, lon: 1 }, { name: 'far', lat: 95, lon: 0 }]));
    assert.deepEqual(s.getFavorites().map((p) => p.name), ['ok']);
    storage.setItem('isobar:favorites', '"not a list"');
    assert.deepEqual(s.getFavorites(), []);
    storage.setItem('isobar:last-place', '{"lat":1}');
    assert.equal(s.getLastPlace(), null);
    s.setLastPlace(place('Home'));
    assert.equal(s.getLastPlace().name, 'Home');
  });

  test('places saved by the old click-anywhere feature (named by coordinates) are not shown', async () => {
    const s = await load();
    storage.setItem('isobar:favorites', JSON.stringify([
      place('Davao'), place('8.45°N, 124.63°E'), place('14.60, 120.98'), { ...place('Your location'), detail: '8.48°N, 124.65°E' }, { ...place('Iligan'), detail: 'Lanao del Norte, Philippines' },
    ]));
    const favs = s.getFavorites();
    assert.deepEqual(favs.map((p) => p.name), ['Davao', 'Your location', 'Iligan']);
    assert.equal(favs[1].detail, '', 'a coordinate detail line is blanked');
    assert.equal(favs[2].detail, 'Lanao del Norte, Philippines');
    storage.setItem('isobar:last-place', JSON.stringify(place('8.45°N, 124.63°E')));
    assert.equal(s.getLastPlace(), null);
    storage.setItem('isobar:last-place', JSON.stringify({ ...place('Your location'), detail: '8.48°N, 124.65°E' }));
    assert.deepEqual(s.getLastPlace(), { ...place('Your location'), detail: '' });
    assert.equal(s.isCoordinateLabel('Cagayan de Oro'), false);
    assert.equal(s.isCoordinateLabel('2026-12'), false);
    assert.equal(s.isCoordinateLabel('52.5, 13.4'), true);
  });

  test('imagery preference defaults to off and migrates the old radar flag', async () => {
    const s = await load();
    storage.setItem('isobar:prefs', '{}');
    assert.equal(s.loadPrefs().imagery, 'off');
    storage.setItem('isobar:prefs', JSON.stringify({ radar: true }));
    assert.equal(s.loadPrefs().imagery, 'radar');
    assert.equal('radar' in s.loadPrefs(), false);
    storage.setItem('isobar:prefs', JSON.stringify({ imagery: 'satellite', radar: true }));
    assert.equal(s.loadPrefs().imagery, 'satellite');
    storage.setItem('isobar:prefs', JSON.stringify({ imagery: 'weird' }));
    assert.equal(s.loadPrefs().imagery, 'off');
    assert.equal(s.loadPrefs().coverage, false);
  });

  test('unavailable storage never throws', async () => {
    const s = await load();
    globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); } };
    assert.equal(s.loadPrefs().unit, 'C');
    assert.deepEqual(s.getFavorites(), []);
    assert.doesNotThrow(() => s.toggleFavorite(place('x')));
    assert.doesNotThrow(() => s.pushRecent(place('x')));
    globalThis.localStorage = storage;
  });
});

describe('static server', () => {
  let server;
  let base;
  before(async () => {
    server = createAppServer({ env: { GOOGLE_MAPS_API_KEY: ' test-key-123 ', REFRESH_MINUTES: '15' } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  test('serves the app shell with security headers', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await res.text(), /<title>/);
  });

  test('serves modules with a JavaScript content type', async () => {
    const res = await fetch(`${base}/js/weather.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
  });

  test('injects configuration from the environment and never caches it', async () => {
    const res = await fetch(`${base}/config.js`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.text();
    assert.match(body, /"googleMapsApiKey":"test-key-123"/);
    assert.match(body, /"refreshMinutes":15/);
  });

  test('config falls back to safe defaults', () => {
    const body = buildClientConfig({ REFRESH_MINUTES: '1' });
    assert.match(body, /"googleMapsApiKey":""/);
    assert.match(body, /"refreshMinutes":10/);
  });

  test('files outside public/ cannot be reached', async () => {
    for (const p of ['/.env', '/../.env', '/..%2f.env', '/%2e%2e/server.mjs', '/js/../../server.mjs', '/package.json', '/%00', '/js/%E0%A4%A']) {
      const res = await fetch(`${base}${p}`);
      assert.ok([400, 404].includes(res.status), `${p} -> ${res.status}`);
      assert.doesNotMatch(await res.text(), /createAppServer|GOOGLE_MAPS_API_KEY=/);
    }
    assert.equal(resolvePublicPath('/../server.mjs'), null);
    assert.equal(resolvePublicPath('/a/%2e%2e/b'), null);
    assert.ok(resolvePublicPath('/js/app.js').endsWith('app.js'));
  });

  test('only GET and HEAD are allowed; missing files give 404', async () => {
    assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/`, { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(`${base}/nope.js`)).status, 404);
  });

  test('.env parsing does not override real environment variables', async () => {
    const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'isobar-'));
    const file = join(dir, '.env');
    writeFileSync(file, '# comment\nGOOGLE_MAPS_API_KEY="from-file"\nPORT=9000\nEMPTY=\n');
    const env = { PORT: '1234' };
    loadEnvFile(file, env);
    assert.equal(env.GOOGLE_MAPS_API_KEY, 'from-file');
    assert.equal(env.PORT, '1234');
    assert.equal(env.EMPTY, '');
    rmSync(dir, { recursive: true });
  });
});

describe('LibreWXR metadata relay', () => {
  let upstream; let upstreamUrl; let hits = 0; let mode = 'ok'; let relayServer; let base;
  const LIVE = readFileSync(new URL('./fixtures/librewxr-live-weather-maps.json', import.meta.url), 'utf8');

  before(async () => {
    upstream = http.createServer((req, res) => {
      hits++;
      if (req.url !== '/public/weather-maps.json') { res.writeHead(404); res.end(); return; }
      if (mode === 'down') { res.writeHead(503); res.end('down'); return; }
      if (mode === 'html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>not json</html>'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(LIVE);
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
    relayServer = createAppServer({ env: { LIBREWXR_URL: upstreamUrl } });
    await new Promise((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${relayServer.address().port}`;
  });
  after(async () => {
    await new Promise((resolve) => relayServer.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  });

  test('passes the imagery list through and caches it briefly (one upstream request for many visitors)', async () => {
    hits = 0; mode = 'ok';
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => fetch(`${base}${RELAY_PATH}`)));
    assert.equal(a.status, 200);
    assert.match(a.headers.get('content-type'), /json/);
    assert.equal(a.headers.get('cache-control'), 'public, max-age=30');
    const json = await a.json();
    assert.equal(json.radar.past.length, 12);
    assert.equal((await b.json()).radar.nowcast.length, 6);
    assert.equal(c.status, 200);
    await fetch(`${base}${RELAY_PATH}`);
    assert.equal(hits, 1, 'cached within 30 s');
  });

  test('config tells the browser where LibreWXR is and that a relay exists', () => {
    const body = buildClientConfig({ LIBREWXR_URL: 'https://radar.example.org/' });
    assert.match(body, /"radarApiUrl":"https:\/\/radar\.example\.org"/);
    assert.match(body, /"radarRelay":true/);
    assert.equal(resolveLibreWxrUrl({}), 'https://api.librewxr.net');
    assert.equal(resolveLibreWxrUrl({ LIBREWXR_URL: 'javascript:alert(1)' }), 'https://api.librewxr.net');
    assert.equal(resolveLibreWxrUrl({ LIBREWXR_URL: 'not a url' }), 'https://api.librewxr.net');
  });

  test('upstream failure is reported as 502 and never papered over with an old list', async () => {
    const failing = createAppServer({ env: { LIBREWXR_URL: upstreamUrl } });
    await new Promise((resolve) => failing.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${failing.address().port}${RELAY_PATH}`;
    mode = 'down';
    const down = await fetch(url);
    assert.equal(down.status, 502);
    assert.equal(down.headers.get('cache-control'), 'no-store');
    assert.equal((await down.json()).error, true);
    mode = 'html';
    assert.equal((await fetch(url)).status, 502, 'non-JSON from upstream is refused');
    mode = 'ok';
    assert.equal((await fetch(url)).status, 200, 'recovers when upstream recovers');
    await new Promise((resolve) => failing.close(resolve));
  });

  test('unreachable upstream gives 502 too', async () => {
    const lonely = createAppServer({ env: { LIBREWXR_URL: 'http://127.0.0.1:9' } });
    await new Promise((resolve) => lonely.listen(0, '127.0.0.1', resolve));
    const res = await fetch(`http://127.0.0.1:${lonely.address().port}${RELAY_PATH}`);
    assert.equal(res.status, 502);
    await new Promise((resolve) => lonely.close(resolve));
  });

  test('only the metadata path is relayed: other /api paths are not', async () => {
    assert.equal((await fetch(`${base}/api/radar/other.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/radar/..%2f..%2fserver.mjs`)).status, 404);
  });
});
