/**
 * Minimal static file server with no dependencies.
 *
 *  - Serves only the `public/` folder, so `.env` and source files outside it
 *    can never be requested.
 *  - Generates `/config.js` from environment variables (or `.env`), so the
 *    Google Maps key is not committed to the source tree.
 *  - Offers a tiny cached relay for LibreWXR's imagery list
 *    (/api/radar/weather-maps.json), used only if the browser cannot reach
 *    LibreWXR directly. Image tiles are never relayed.
 *
 * Run with:  npm start        (then open http://localhost:8080)
 */

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

/** Reads KEY=value lines from a .env file without overriding real environment variables. */
export function loadEnvFile(file = path.join(ROOT, '.env'), env = process.env) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (env[m[1]] === undefined) env[m[1]] = value;
  }
}

export const DEFAULT_LIBREWXR_URL = 'https://api.librewxr.net';
export const RELAY_PATH = '/api/radar/weather-maps.json';
const RELAY_TTL_MS = 30_000;
const RELAY_MAX_BYTES = 1_000_000;

/** LibreWXR address from the environment; anything that is not an http(s) URL falls back to the public instance. */
export function resolveLibreWxrUrl(env = process.env) {
  try {
    const url = new URL((env.LIBREWXR_URL ?? '').trim());
    if (['https:', 'http:'].includes(url.protocol)) return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch { /* use the default */ }
  return DEFAULT_LIBREWXR_URL;
}

/** The browser-side configuration, built from the environment. */
export function buildClientConfig(env = process.env) {
  const refresh = Number(env.REFRESH_MINUTES);
  const config = {
    googleMapsApiKey: (env.GOOGLE_MAPS_API_KEY ?? '').trim(),
    refreshMinutes: Number.isFinite(refresh) && refresh >= 5 ? refresh : 10,
    defaultCenter: { lat: 20, lng: 0, zoom: 2 },
    radarApiUrl: resolveLibreWxrUrl(env),
    radarRelay: true,
  };
  return `window.ISOBAR_CONFIG = ${JSON.stringify(config)};\n`;
}

/**
 * Fetches LibreWXR's imagery list on behalf of browsers that cannot reach it
 * directly. Responses are cached for 30 seconds so many visitors cost one
 * upstream request; if LibreWXR fails, the failure is passed on, and an old
 * list is never served in its place.
 */
function createRelay(env) {
  let cached = null; // { at, body }
  let inflight = null;
  return async function relay() {
    if (cached && Date.now() - cached.at < RELAY_TTL_MS) return cached.body;
    if (!inflight) {
      inflight = (async () => {
        const res = await fetch(`${resolveLibreWxrUrl(env)}/public/weather-maps.json`, {
          signal: AbortSignal.timeout(8000),
          headers: { Accept: 'application/json', 'User-Agent': 'ISOBAR/1.1 (weather dashboard)' },
        });
        if (!res.ok) throw Object.assign(new Error(`LibreWXR answered HTTP ${res.status}`), { status: res.status });
        const text = await res.text();
        if (text.length > RELAY_MAX_BYTES) throw new Error('LibreWXR response was unexpectedly large');
        JSON.parse(text); // refuse to pass on anything that is not JSON
        cached = { at: Date.now(), body: text };
        return text;
      })().finally(() => { inflight = null; });
    }
    return inflight;
  };
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(self)',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

/** Maps a URL path to a file inside public/, or null if it would escape it. */
export function resolvePublicPath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const parts = decoded.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part.startsWith('.'))) return null;
  const target = path.join(PUBLIC_DIR, ...parts);
  return target === PUBLIC_DIR || target.startsWith(PUBLIC_DIR + path.sep) ? target : null;
}

export function createAppServer({ env = process.env } = {}) {
  const relay = createRelay(env);
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      return;
    }
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');

    try {
      if (pathname === RELAY_PATH) {
        try {
          const body = await relay();
          send(res, 200, req.method === 'HEAD' ? undefined : body, {
            'Content-Type': MIME['.json'],
            'Cache-Control': 'public, max-age=30',
          });
        } catch (err) {
          send(res, 502, JSON.stringify({ error: true, reason: String(err?.message ?? err) }), {
            'Content-Type': MIME['.json'],
            'Cache-Control': 'no-store',
          });
        }
        return;
      }

      if (pathname === '/config.js') {
        const body = buildClientConfig(env);
        send(res, 200, req.method === 'HEAD' ? undefined : body, {
          'Content-Type': MIME['.js'],
          'Cache-Control': 'no-store',
        });
        return;
      }

      let file = resolvePublicPath(pathname);
      if (!file) {
        send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
        return;
      }
      if ((await stat(file).catch(() => null))?.isDirectory()) file = path.join(file, 'index.html');

      const data = await readFile(file);
      const ext = path.extname(file).toLowerCase();
      send(res, 200, req.method === 'HEAD' ? undefined : data, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'EISDIR') {
        send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
      } else {
        console.error(err);
        send(res, 500, 'Server error', { 'Content-Type': 'text/plain; charset=utf-8' });
      }
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvFile();
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '127.0.0.1';
  createAppServer().listen(port, host, () => {
    const hasKey = Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim());
    console.log(`ISOBAR running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    if (!hasKey) {
      console.log('GOOGLE_MAPS_API_KEY is not set: the dashboard works, but the map will show setup instructions.');
      console.log('Copy .env.example to .env and add your key (see README.md).');
    }
  });
}
