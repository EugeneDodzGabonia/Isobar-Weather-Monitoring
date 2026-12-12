/**
 * ISOBAR - application controller.
 *
 * Owns the state, wires the UI to the weather, map and location modules, and
 * schedules refreshes. Rules it follows:
 *   - Location is only read through the browser's permission prompt.
 *   - Responses for a place the person has already left are discarded.
 *   - If a refresh fails, the last good data stays on screen with its time.
 */

import { clamp, formatBrowserClock } from './units.js';
import {
  fetchForecast, deriveAdvisories, advisoryDetail, describeError, fetchGrid, buildGridPoints,
  WeatherError,
} from './weather.js';
import {
  getBrowserPosition, geolocationPermission, describeLocationError, searchOpenMeteo,
} from './location.js';
import {
  DEFAULT_API_BASE, MAX_NATIVE_ZOOM, MAX_OVERZOOM, MODES, fetchWeatherMaps, buildTimeline, buildTileUrl,
  buildCoverageUrl, freshness, describeImageryError, formatFrameTime,
} from './imagery.js';
import { loadCities, selectVisibleCities, nearestCity, cityToPlace, cityDetail } from './cities.js';
import { LAYER_IDS } from './layers.js';
import {
  loadPrefs, savePrefs, getFavorites, toggleFavorite, removeFavorite, isFavorite,
  getRecents, pushRecent, clearRecents, getLastPlace, setLastPlace, placeId,
} from './storage.js';
import { MapController, onMapsAuthFailure } from './map.js';
import { WeatherCharts } from './charts.js';
import * as ui from './ui.js';

const { $ } = ui;

const CFG = {
  googleMapsApiKey: '',
  refreshMinutes: 10,
  defaultCenter: { lat: 20, lng: 0, zoom: 2 },
  radarApiUrl: DEFAULT_API_BASE,
  radarRelay: false,
  ...(globalThis.ISOBAR_CONFIG ?? {}),
};

/** LibreWXR address: the configured one if it is a valid http(s) URL, else the public instance. */
function resolveApiBase(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol)) return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch { /* fall through */ }
  return DEFAULT_API_BASE;
}
const API_BASE = resolveApiBase(CFG.radarApiUrl);
const RELAY_URL = CFG.radarRelay ? '/api/radar/weather-maps.json' : null;
/** A geocoder's centre for a city can differ from the bundled list's by several km; within this distance the pin stands in for the city marker. */
const SELECTED_CITY_KM = 8;
const IMAGERY_REFRESH_MS = 5 * 60_000; // LibreWXR's own examples refresh their catalogue every 5 minutes
const REFRESH_MS = Math.max(5, Number(CFG.refreshMinutes) || 10) * 60_000;
const RETRY_MS = 2 * 60_000;
const RATE_LIMIT_RETRY_MS = 5 * 60_000;
const GRID_TTL_MS = 10 * 60_000;

const prefs = loadPrefs();

/** @type {{ [k: string]: any }} */
const state = {
  unit: prefs.unit,
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  layer: LAYER_IDS.includes(prefs.layer) ? prefs.layer : 'off',
  satellite: Boolean(prefs.satellite), // Google's aerial base map
  notify: false,
  place: null,
  model: null,
  lastSuccess: null,
  map: null,
  mapStatus: CFG.googleMapsApiKey ? 'pending' : 'unavailable', // 'pending' | 'ready' | 'unavailable'
  pendingName: null,
  weatherSeq: 0,
  placeSeq: 0,
  controller: null,
  refreshTimer: null,
  refreshDue: false,
  gridCache: new Map(),
  gridController: null,
  gridTimer: null,
  gridCells: [],
  gridUpdated: null,
  cities: [],
  citiesPromise: null,
  citiesTimer: null,
  selectedCityId: null,
  chipOwner: null,
  imagery: {
    mode: MODES.includes(prefs.imagery) ? prefs.imagery : 'off',
    coverage: Boolean(prefs.coverage),
    maps: null,
    loadedAt: null,
    preferRelay: false,
    timeline: null,
    index: 0,
    playing: false,
    playRun: 0,
    frameToken: 0,
    loadToken: 0,
    loadController: null,
    refreshTimer: null,
    scrubTimer: null,
    chipTimer: null,
    offline: false,
    refreshDue: false,
    zoomNotice: false,
  },
  notified: new Set(),
  warnedGeocoder: false,
  userPosition: null,
};

const charts = new WeatherCharts({
  temp: $('chart-temp'), rain: $('chart-rain'), wind: $('chart-wind'), week: $('chart-week'),
});

/** One status chip is shared on the map; each feature clears only the message it set. */
function chipSet(owner, text, kind = 'info') {
  state.chipOwner = owner;
  ui.setChip(text, kind);
}
function chipClear(owner) {
  if (state.chipOwner !== owner) return;
  state.chipOwner = null;
  ui.setChip('');
}

// ---------------------------------------------------------------------------
// Theme and units
// ---------------------------------------------------------------------------

function applyTheme(theme, { persist = false } = {}) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const next = theme === 'dark' ? 'light' : 'dark';
  $('theme-btn').setAttribute('aria-label', `Switch to ${next} theme`);
  $('theme-btn').title = `Switch to ${next} theme`;
  state.map?.setTheme(theme);
  charts.refreshTheme();
  if (persist) savePrefs({ theme });
}

function setUnit(unit) {
  if (unit !== 'C' && unit !== 'F') return;
  state.unit = unit;
  savePrefs({ unit });
  for (const button of document.querySelectorAll('#unit-group button')) {
    button.setAttribute('aria-pressed', String(button.dataset.unit === unit));
  }
  renderAll(); // conversion only, no new API request
  renderGridCells();
  ui.renderLegend(state.layer, state.unit);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll() {
  const { model, place } = state;
  if (!model || !place) return;
  ui.renderCurrent(model, place, state.unit);
  ui.renderNotices(deriveAdvisories(model), state.unit);
  ui.renderHourly(model, state.unit);
  ui.renderDaily(model, state.unit);
  ui.renderStats(model, state.unit);
  charts.render(model, state.unit);
  ui.renderUpdated(state.lastSuccess);
  state.map?.setSelected(place, { html: ui.pinHtml(model, state.unit) });
  document.title = `${$('temp-num').textContent}${state.unit === 'F' ? '°F' : '°C'} ${place.name} - ISOBAR`;
  updateFavButton();
}

function renderSavedLists() {
  ui.renderSaved(getFavorites(), getRecents());
}

function updateFavButton() {
  const saved = state.place ? isFavorite(state.place) : false;
  const button = $('fav-btn');
  button.setAttribute('aria-pressed', String(saved));
  const label = saved ? 'Remove this place from favorites' : 'Save this place to favorites';
  button.setAttribute('aria-label', label);
  button.title = saved ? 'Remove from favorites' : 'Save to favorites';
}

// ---------------------------------------------------------------------------
// Weather loading and refresh
// ---------------------------------------------------------------------------

function scheduleRefresh(ms) {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    if (document.hidden) { state.refreshDue = true; return; }
    loadWeather();
  }, ms);
}

async function loadWeather() {
  const place = state.place;
  if (!place) return;
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  const seq = ++state.weatherSeq;
  clearTimeout(state.refreshTimer);
  state.refreshDue = false;
  ui.setLoading(true);

  try {
    const model = await fetchForecast(place.lat, place.lon, { signal: controller.signal });
    if (seq !== state.weatherSeq) return;
    state.model = model;
    state.lastSuccess = new Date();
    ui.hideBanner();
    renderAll();
    notifyAboutAdvisories(model);
    scheduleRefresh(REFRESH_MS);
  } catch (err) {
    if (err?.kind === 'aborted' || seq !== state.weatherSeq) return;
    console.warn('Weather request failed:', err);
    const retryIn = err?.kind === 'rate_limit' ? RATE_LIMIT_RETRY_MS : RETRY_MS;
    if (state.model) {
      ui.showBanner(`${describeError(err)} Showing data from ${formatBrowserClock(state.lastSuccess)}.`, 'error');
    } else {
      ui.renderError(place, describeError(err));
    }
    scheduleRefresh(retryIn);
  } finally {
    if (seq === state.weatherSeq) ui.setLoading(false);
  }
}

// ---------------------------------------------------------------------------
// Choosing a place
// ---------------------------------------------------------------------------

/**
 * @param {{ lat: number, lon: number, name: string, detail?: string, viewport?: object | null }} place
 * @param {{ pan?: boolean, resolveName?: boolean, remember?: boolean, recent?: boolean }} [opts]
 */
async function selectPlace(place, { pan = true, resolveName = false, remember = true, recent = true } = {}) {
  state.controller?.abort();
  const placeSeq = ++state.placeSeq;
  state.place = { ...place, detail: place.detail ?? '' };
  state.model = null;
  state.lastSuccess = null;
  state.selectedCityId = nearestCity(state.cities, place.lat, place.lon, SELECTED_CITY_KM)?.city.id ?? null;
  ui.hideBanner();
  ui.renderLoadingPlace(state.place);
  $('sidebar').scrollTo({ top: 0, behavior: 'instant' }); // a new place starts at the top of the details
  updateFavButton();
  document.title = `${place.name} - ISOBAR`;

  if (state.map) {
    state.map.setSelected(state.place, { html: '<span>…</span>' });
    if (pan) state.map.showPlace(state.place);
    refreshCities();
  }

  if (resolveName) {
    resolvePlaceName(placeSeq, { remember, recent });
  } else if (remember) {
    commitPlace({ recent });
  }
  await loadWeather();
}

function commitPlace({ recent = true } = {}) {
  if (!state.place) return;
  setLastPlace(state.place);
  if (recent) pushRecent(state.place);
  renderSavedLists();
}

/**
 * Names a detected location. Google's reverse geocoder is used when the map is
 * available; otherwise (or if it finds nothing) the nearest bundled city names
 * it. Coordinates are never shown. If the map is still loading, the lookup
 * waits for it.
 */
async function resolvePlaceName(placeSeq, { remember, recent }) {
  if (state.mapStatus === 'pending') {
    state.pendingName = { placeSeq, remember, recent };
    return;
  }
  let found = null;
  try {
    if (state.mapStatus === 'ready') found = await state.map.reverseGeocode(state.place.lat, state.place.lon);
  } catch (err) {
    console.warn('Reverse geocoding failed:', err);
    if (!state.warnedGeocoder) {
      state.warnedGeocoder = true;
      ui.toast('Google could not name your location (the Geocoding API may be off). Using the nearest listed city.');
    }
  }
  if (placeSeq !== state.placeSeq) return;
  if (!found) {
    await state.citiesPromise;
    if (placeSeq !== state.placeSeq) return;
    const near = nearestCity(state.cities, state.place.lat, state.place.lon, 60);
    if (near) found = { name: near.city.name, detail: `${cityDetail(near.city)}, near your location` };
  }
  if (found) {
    state.place.name = found.name;
    state.place.detail = found.detail;
    ui.renderPlaceHeader(state.place);
    document.title = `${found.name} - ISOBAR`;
    if (state.model) renderAll();
  }
  if (remember) commitPlace({ recent });
}

/** Finishes a name lookup that was waiting for the map to become ready or fail. */
function flushPendingName() {
  const pending = state.pendingName;
  state.pendingName = null;
  if (pending && pending.placeSeq === state.placeSeq) resolvePlaceName(pending.placeSeq, pending);
}

async function useMyLocation() {
  chipSet('location', 'Finding your location');
  ui.showEmptyMessage('');
  try {
    const position = await getBrowserPosition();
    state.map?.setUserLocation(position.lat, position.lon);
    state.userPosition = position;
    chipClear('location');
    await selectPlace(
      { lat: position.lat, lon: position.lon, name: 'Your location', detail: '' },
      { pan: true, resolveName: true, recent: false },
    );
  } catch (err) {
    chipClear('location');
    const message = describeLocationError(err);
    if (state.place) ui.toast(message, 'error', 7000);
    else { ui.showView('empty'); ui.showEmptyMessage(message); }
  }
}

async function bootLocation() {
  const permission = await geolocationPermission();
  if (permission === 'granted') {
    await useMyLocation();
    return;
  }
  const last = getLastPlace();
  if (last) {
    await selectPlace(last, { pan: true, remember: false });
    return;
  }
  ui.showView('empty');
  if (permission === 'denied') ui.showEmptyMessage(describeLocationError({ kind: 'denied' }));
}

/** A city marker was clicked on the map: the only way the map selects a place. */
function pickCity(city) {
  selectPlace(cityToPlace(city), { pan: false });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

async function geocodeQuery(query) {
  if (state.map) {
    try {
      return await state.map.geocode(query);
    } catch (err) {
      console.warn('Google geocoding failed, using Open-Meteo search instead:', err);
    }
  }
  return searchOpenMeteo(query);
}

async function handleSearch(raw) {
  const query = raw.trim();
  if (!query) return;
  const button = document.querySelector('.search__go');
  button.disabled = true; // only while the place is being looked up, so Enter works again right after
  chipSet('search', 'Searching');
  let results;
  try {
    results = await geocodeQuery(query);
  } catch (err) {
    console.warn('Search failed:', err);
    ui.toast(err instanceof WeatherError ? describeError(err) : 'Search failed. Check your connection and try again.', 'error');
    return;
  } finally {
    button.disabled = false;
    chipClear('search');
  }
  if (!results.length) {
    ui.toast(`No place found for “${query}”. Check the spelling or try a larger nearby city.`, 'error');
    return;
  }
  $('search-input').blur();
  await selectPlace(results[0]);
}

// ---------------------------------------------------------------------------
// Map, layers and radar
// ---------------------------------------------------------------------------

function showMapFallback(kind, message = '') {
  const copy = {
    no_key: ['The map needs a Google Maps key', 'Weather search and the dashboard below still work. To show the map, add your key to .env and restart the server. The README explains each step.'],
    auth: ['Google did not accept the Maps key', 'Check that the Maps JavaScript API is enabled, billing is active on the project, and the key’s website restrictions include this address. Search and the dashboard still work.'],
    load: ['The map could not be loaded', `${message || 'Check your connection and any content blockers.'} Search and the dashboard still work.`],
  }[kind] ?? ['The map is unavailable', message];
  $('map-fallback-title').textContent = copy[0];
  $('map-fallback-text').textContent = copy[1];
  $('map-retry').hidden = kind === 'no_key';
  $('map-fallback').hidden = false;
  $('stage').classList.add('no-map');
}

async function initMap() {
  if (!CFG.googleMapsApiKey) {
    showMapFallback('no_key');
    return;
  }
  state.mapStatus = 'pending';
  try {
    const map = await MapController.create($('map'), {
      apiKey: CFG.googleMapsApiKey,
      theme: state.theme,
      center: CFG.defaultCenter,
    });
    state.map = map;
    state.mapStatus = 'ready';
    $('map-fallback').hidden = true;
    $('stage').classList.remove('no-map');

    // No handler for clicks on the map itself: only city markers (see pickCity) select a place.
    map.on('idle', () => {
      updateZoomNotice();
      clearTimeout(state.citiesTimer);
      state.citiesTimer = setTimeout(refreshCities, 150);
      if (state.layer === 'off') return;
      clearTimeout(state.gridTimer);
      state.gridTimer = setTimeout(() => refreshGrid(), 700);
    });
    map.setSatellite(state.satellite);

    if (state.userPosition) map.setUserLocation(state.userPosition.lat, state.userPosition.lon);
    if (state.place) {
      map.setSelected(state.place, { html: ui.pinHtml(state.model, state.unit) });
      map.showPlace(state.place);
    }
    updateCoverageLayer();
    refreshCities();
    if (imagery.mode !== 'off') loadImagery();
    // The map's first 'idle' event loads the data layer, so nothing more to do here.
    flushPendingName();
  } catch (err) {
    console.warn('Map failed to start:', err);
    state.mapStatus = 'unavailable';
    showMapFallback(err?.kind === 'no_key' ? 'no_key' : 'load', err?.message);
    flushPendingName();
  }
}

function gridSize() {
  const box = $('map').getBoundingClientRect();
  let cols = clamp(Math.round(box.width / 140), 3, 8);
  const rows = clamp(Math.round(box.height / 110), 3, 5);
  while (cols * rows > 30) cols -= 1;
  return { cols, rows };
}

function renderGridCells() {
  if (!state.map) return;
  if (state.layer === 'off') { state.map.clearCells(); return; }
  state.map.setCells(state.gridCells, (cell) => ui.buildCell(cell, state.layer, state.unit));
}

function setLayerMeta(text, isError = false) {
  const el = $('layer-meta');
  el.hidden = !text;
  el.textContent = text ?? '';
  el.classList.toggle('layers__meta--error', isError);
}

/** Samples Open-Meteo on a grid over the visible map (cached for 10 minutes). */
async function refreshGrid({ force = false } = {}) {
  const map = state.map;
  if (!map || state.layer === 'off') return;
  const bounds = map.getBounds();
  if (!bounds) return;

  const { cols, rows } = gridSize();
  const key = `${cols}x${rows}:${Object.values(bounds).map((v) => v.toFixed(1)).join(',')}`;
  const cached = state.gridCache.get(key);
  if (cached && !force && Date.now() - cached.at < GRID_TTL_MS) {
    state.gridCells = cached.cells;
    state.gridUpdated = new Date(cached.at);
    renderGridCells();
    setLayerMeta(`Values at ${cached.cells.length} points in view. Updated ${formatBrowserClock(state.gridUpdated)}.`);
    return;
  }

  state.gridController?.abort();
  const controller = new AbortController();
  state.gridController = controller;
  chipSet('grid', 'Updating map values');
  try {
    const points = buildGridPoints(bounds, cols, rows);
    const cells = await fetchGrid(points, { signal: controller.signal });
    state.gridCache.set(key, { at: Date.now(), cells });
    if (state.gridCache.size > 20) state.gridCache.delete(state.gridCache.keys().next().value);
    state.gridCells = cells;
    state.gridUpdated = new Date();
    renderGridCells();
    setLayerMeta(`Values at ${cells.length} points in view. Updated ${formatBrowserClock(state.gridUpdated)}.`);
    chipClear('grid');
  } catch (err) {
    if (err?.kind === 'aborted') return;
    console.warn('Map values failed:', err);
    chipSet('grid', `Map values unavailable. ${describeError(err)}`, 'error');
    setLayerMeta('Could not load values for this view.', true);
    setTimeout(() => chipClear('grid'), 8000);
  }
}

function setLayer(id) {
  state.layer = LAYER_IDS.includes(id) ? id : 'off';
  savePrefs({ layer: state.layer });
  ui.renderLegend(state.layer, state.unit);
  if (state.layer === 'off') {
    state.gridController?.abort();
    state.map?.clearCells();
    setLayerMeta('');
    chipClear('grid');
  } else if (state.gridCells.length && state.map) {
    renderGridCells(); // same samples, different variable: no new request
    refreshGrid();
  } else {
    refreshGrid();
  }
}

// ---------------------------------------------------------------------------
// Cities (the only clickable things on the map)
// ---------------------------------------------------------------------------

/** Shows labelled markers for the cities that fit the current view. */
function refreshCities() {
  const map = state.map;
  if (!map || !state.cities.length) return;
  const view = map.getView();
  if (!view) return;
  map.setCities(selectVisibleCities(state.cities, view, { excludeId: state.selectedCityId }), pickCity);
}

function startCities() {
  state.citiesPromise = loadCities()
    .then(({ cities }) => {
      state.cities = cities;
      if (state.place) state.selectedCityId = nearestCity(cities, state.place.lat, state.place.lon, SELECTED_CITY_KM)?.city.id ?? null;
      refreshCities();
    })
    .catch((err) => {
      console.warn('City list failed to load:', err);
      ui.toast('The city list could not be loaded, so city markers are unavailable. Search still works.', 'error', 7000);
    });
}

// ---------------------------------------------------------------------------
// Radar and satellite imagery (LibreWXR)
//
// Imagery is observed (radar, satellite) or forecast (nowcast). Every frame
// carries its kind, the timeline says which one is on screen, and a failed or
// out-of-date feed is reported rather than left on the map as if it were current.
// ---------------------------------------------------------------------------

const imagery = state.imagery;
const MODE_LABEL = { radar: 'Rain radar', satellite: 'Satellite clouds' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function imageryNote(t, stale) {
  const frame = t.frames[imagery.index];
  const noun = t.mode === 'radar' ? 'radar' : 'satellite';
  const parts = [];
  if (stale) {
    const age = Math.round(freshness(t.mode, t.frames[t.nowIndex]).ageMin);
    parts.push(`The newest ${noun} image is ${age} min old and may not show current conditions.`);
  } else if (frame?.kind === 'nowcast') {
    parts.push('Forecast frame: an experimental prediction, not observed radar.');
  } else if (t.mode === 'radar') {
    parts.push('Observed radar where national radar exists, otherwise a satellite-based estimate.');
  } else {
    parts.push('Clouds, not rain. Hourly composite: visible light by day, infrared at night.');
  }
  if (imagery.offline) parts.push('The list could not be refreshed, so these frames may be out of date.');
  return parts.join(' ');
}

function renderImageryTimeline() {
  const t = imagery.timeline;
  if (!t) return;
  const stale = freshness(t.mode, t.frames[t.nowIndex]).state === 'stale';
  ui.renderTimeline({
    frames: t.frames, index: imagery.index, nowIndex: t.nowIndex, playing: imagery.playing,
    stale, note: imageryNote(t, stale),
  });
  $('timeline').classList.toggle('is-stale', stale || imagery.offline);
}

/**
 * Draws one frame. Resolves with the tile outcome; if the frame's tiles fail,
 * nothing is left on the map and the person is told.
 */
async function showFrame(index) {
  const t = imagery.timeline;
  const map = state.map;
  if (!t || !map || !imagery.maps) return null;
  imagery.index = clamp(index, 0, t.frames.length - 1);
  renderImageryTimeline();

  const frame = t.frames[imagery.index];
  const { base, color } = imagery.maps;
  const mode = t.mode;
  const token = ++imagery.frameToken;
  clearTimeout(imagery.chipTimer);
  imagery.chipTimer = setTimeout(() => chipSet('imagery', 'Loading imagery'), 450); // only if it is slow

  const result = await map.showImagery({
    urlFor: (z, x, y) => buildTileUrl(base, frame, mode, { z, x, y, colorId: color.id }),
    maxNativeZoom: MAX_NATIVE_ZOOM,
    maxOverzoom: MAX_OVERZOOM,
    opacity: mode === 'radar' ? 0.8 : 0.9,
  });
  if (token !== imagery.frameToken) return { ...result, superseded: true };

  clearTimeout(imagery.chipTimer);
  if (!result.ok) {
    chipSet('imagery', `Imagery for ${formatFrameTime(frame.time)} could not be loaded. The imagery service may be unavailable.`, 'error');
  } else {
    chipClear('imagery');
  }
  return result;
}

/** Builds the timeline for the current mode from the loaded list and shows the right frame. */
function applyTimeline() {
  const t = buildTimeline(imagery.maps, imagery.mode);
  const previous = imagery.timeline;
  if (!t) {
    imagery.timeline = null;
    state.map?.clearImagery();
    ui.hideTimeline();
    ui.setRadarLegend(false);
    ui.setImageryMeta(`${MODE_LABEL[imagery.mode]} is not available from the service right now.`, true);
    chipClear('imagery');
    return;
  }
  // Keep following the newest observed frame; if the person is looking at an older one, stay on it.
  let index = t.nowIndex;
  if (previous && previous.mode === t.mode && imagery.index !== previous.nowIndex) {
    const same = t.frames.findIndex((f) => f.ts === previous.frames[imagery.index]?.ts);
    if (same >= 0) index = same;
  }
  imagery.timeline = t;
  updateZoomNotice();
  ui.setRadarLegend(t.mode === 'radar' && imagery.maps.color.legendMatches);
  ui.setImageryMeta(`${MODE_LABEL[t.mode]} from LibreWXR (librewxr.net). List updated ${formatBrowserClock(imagery.loadedAt)}.`);
  showFrame(index);
}

async function loadImagery() {
  const mode = imagery.mode;
  if (mode === 'off' || !state.map) return;
  imagery.loadController?.abort();
  const controller = new AbortController();
  imagery.loadController = controller;
  const token = ++imagery.loadToken;
  clearTimeout(imagery.refreshTimer);
  imagery.refreshDue = false;
  if (!imagery.timeline) chipSet('imagery', 'Loading imagery list');

  try {
    const { maps, via } = await fetchWeatherMaps({
      signal: controller.signal, apiBase: API_BASE, proxyUrl: RELAY_URL, preferProxy: imagery.preferRelay,
    });
    if (token !== imagery.loadToken || imagery.mode !== mode) return;
    imagery.preferRelay = via === 'relay';
    imagery.maps = maps;
    imagery.loadedAt = new Date();
    imagery.offline = false;
    chipClear('imagery');
    applyTimeline();
    imagery.refreshTimer = setTimeout(() => {
      if (document.hidden) imagery.refreshDue = true;
      else loadImagery();
    }, IMAGERY_REFRESH_MS);
  } catch (err) {
    if (err?.kind === 'aborted' || token !== imagery.loadToken) return;
    console.warn('Imagery list failed:', err);
    const message = describeImageryError(err);
    if (imagery.timeline) { // keep what was loaded, but say it may be old
      imagery.offline = true;
      renderImageryTimeline();
      chipSet('imagery', `${message} Frames shown may be out of date.`, 'error');
    } else {
      state.map?.clearImagery();
      ui.hideTimeline();
      ui.setRadarLegend(false);
      ui.setImageryMeta(message, true);
      chipSet('imagery', `${message} Radar and satellite imagery is unavailable.`, 'error');
    }
    imagery.refreshTimer = setTimeout(loadImagery, err?.kind === 'rate_limit' ? RATE_LIMIT_RETRY_MS : RETRY_MS);
  }
}

function setImageryMode(mode) {
  const next = MODES.includes(mode) ? mode : 'off';
  pauseImagery();
  clearTimeout(imagery.refreshTimer);
  imagery.loadController?.abort();
  imagery.loadToken += 1;
  imagery.frameToken += 1;
  clearTimeout(imagery.chipTimer);
  imagery.mode = next;
  savePrefs({ imagery: next });
  imagery.timeline = null;
  imagery.index = 0;
  imagery.offline = false;
  updateZoomNotice(); // clears the notice when imagery is switched off
  state.map?.clearImagery();
  ui.hideTimeline();
  ui.setRadarLegend(false);
  ui.setImageryMeta('');
  chipClear('imagery');
  if (next === 'off') return;
  if (!state.map) {
    ui.setImageryMeta('Radar and satellite imagery needs the map. Add a Google Maps key to show it.', true);
    return;
  }
  const fresh = imagery.maps && imagery.loadedAt && Date.now() - imagery.loadedAt.getTime() < IMAGERY_REFRESH_MS;
  if (fresh) {
    applyTimeline(); // switching radar <-> satellite reuses the list we already have
    imagery.refreshTimer = setTimeout(loadImagery, IMAGERY_REFRESH_MS - (Date.now() - imagery.loadedAt.getTime()));
  } else {
    loadImagery();
  }
}

/**
 * Imagery is only meaningful up to a few zoom levels past its native detail.
 * Closer than that nothing is drawn, so say why, and say it whenever the map
 * is zoomed in or out (not only when a frame loads).
 */
function updateZoomNotice() {
  const tooClose = Boolean(imagery.timeline && state.map && state.map.getZoom() > MAX_NATIVE_ZOOM + MAX_OVERZOOM);
  if (tooClose && !imagery.zoomNotice) {
    imagery.zoomNotice = true;
    chipSet('imagery-zoom', 'Zoom out to see imagery. It is too coarse to show this close.');
  } else if (!tooClose && imagery.zoomNotice) {
    imagery.zoomNotice = false;
    chipClear('imagery-zoom');
  }
}

// --- animation ---------------------------------------------------------------

function pauseImagery() {
  imagery.playing = false;
  imagery.playRun += 1;
  renderImageryTimeline();
}

/** Plays through the frames (past, then forecast) and loops. Each frame is loaded invisibly first, so it does not flicker. */
async function playImagery() {
  if (!imagery.timeline || imagery.playing) return;
  imagery.playing = true;
  const run = ++imagery.playRun;
  renderImageryTimeline();
  while (imagery.playing && imagery.playRun === run && imagery.timeline) {
    const t = imagery.timeline;
    const next = (imagery.index + 1) % t.frames.length;
    const result = await showFrame(next);
    if (!imagery.playing || imagery.playRun !== run) return;
    if (!result || result.ok === false) { pauseImagery(); return; } // never keep animating over a failed frame
    await sleep(next === t.frames.length - 1 ? 1400 : t.frames[next].kind === 'nowcast' ? 650 : 500);
  }
}

function stepImagery(delta) {
  if (!imagery.timeline) return;
  pauseImagery();
  showFrame(imagery.index + delta);
}

function scrubImagery(value) {
  if (!imagery.timeline) return;
  pauseImagery();
  imagery.index = clamp(value, 0, imagery.timeline.frames.length - 1);
  renderImageryTimeline(); // the label follows the slider immediately
  clearTimeout(imagery.scrubTimer);
  imagery.scrubTimer = setTimeout(() => showFrame(imagery.index), 70);
}

/** "Where does radar exist" overlay; independent of the radar/satellite choice. */
function updateCoverageLayer() {
  const map = state.map;
  if (!map) return;
  if (!imagery.coverage) { map.setCoverage(null); return; }
  map.setCoverage({
    urlFor: (z, x, y) => buildCoverageUrl(API_BASE, { z, x, y }),
    maxNativeZoom: MAX_NATIVE_ZOOM,
    maxOverzoom: MAX_OVERZOOM,
  });
}

function setCoverage(on) {
  imagery.coverage = on;
  savePrefs({ coverage: on });
  updateCoverageLayer();
}

function setSatellite(on) {
  state.satellite = on;
  savePrefs({ satellite: on });
  state.map?.setSatellite(on);
}

// ---------------------------------------------------------------------------
// Notifications (browser Notification API, optional)
// ---------------------------------------------------------------------------

async function setNotify(on) {
  const box = $('notify-toggle');
  if (on) {
    if (!('Notification' in globalThis)) {
      box.checked = false;
      ui.toast('This browser does not support notifications.', 'error');
      return;
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') {
      box.checked = false;
      savePrefs({ notifications: false });
      ui.toast('Notifications are blocked for this site. Allow them in your browser settings to turn this on.', 'error', 7000);
      return;
    }
  }
  state.notify = on;
  savePrefs({ notifications: on });
  if (on && state.model) notifyAboutAdvisories(state.model);
}

function notifyAboutAdvisories(model) {
  if (!state.notify || !('Notification' in globalThis) || Notification.permission !== 'granted') return;
  for (const advisory of deriveAdvisories(model)) {
    const key = `${placeId(state.place)}:${advisory.id}:${model.current.time.slice(0, 10)}`;
    if (state.notified.has(key)) continue;
    state.notified.add(key);
    try {
      new Notification(`${advisory.title} near ${state.place.name}`, {
        body: advisoryDetail(advisory, state.unit),
        tag: key,
      });
    } catch (err) {
      console.warn('Notification could not be shown:', err); // e.g. mobile browsers that need a service worker
    }
  }
}

// ---------------------------------------------------------------------------
// Panels, fullscreen and events
// ---------------------------------------------------------------------------

function bindToggle(buttonId, panelId, { onOpen } = {}) {
  const button = $(buttonId);
  const panel = $(panelId);
  const setOpen = (open) => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) onOpen?.();
  };
  button.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('click', (e) => {
    // composedPath() is captured at dispatch, so it still works after a handler re-rendered the clicked node.
    const path = e.composedPath();
    if (!panel.hidden && !path.includes(panel) && !path.includes(button)) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) { setOpen(false); button.focus(); }
  });
  return setOpen;
}

let fullscreenRequest = null;

/**
 * Expands the map to fill the window, using real browser fullscreen where
 * available and a CSS full-window layout otherwise (e.g. iPhone Safari).
 * requestFullscreen() is asynchronous, so leaving while it is still pending
 * waits for it to settle before exiting; otherwise the page could end up in
 * fullscreen while the app believes it is not.
 */
async function setExpanded(expanded) {
  const stage = $('stage');
  const button = $('fullscreen-btn');
  stage.classList.toggle('is-full', expanded);
  document.body.style.overflow = expanded ? 'hidden' : '';
  button.setAttribute('aria-pressed', String(expanded));
  const label = expanded ? 'Exit expanded map' : 'Expand the map';
  button.setAttribute('aria-label', label);
  button.title = label;

  if (expanded) {
    if (stage.requestFullscreen && !document.fullscreenElement) {
      fullscreenRequest = stage.requestFullscreen().catch(() => { /* the CSS expanded layout still applies */ });
      await fullscreenRequest;
      // The person left while the request was pending.
      if (!stage.classList.contains('is-full') && document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
    }
  } else {
    await fullscreenRequest;
    fullscreenRequest = null;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  }
  setTimeout(() => state.map?.resize(), 60);
}

function bindEvents() {
  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleSearch($('search-input').value);
  });

  $('unit-group').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-unit]');
    if (button) setUnit(button.dataset.unit);
  });

  $('theme-btn').addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true }));
  globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (loadPrefs().theme === null) applyTheme(e.matches ? 'dark' : 'light');
  });

  $('locate-btn').addEventListener('click', useMyLocation);
  $('empty-locate').addEventListener('click', useMyLocation);
  $('refresh-btn').addEventListener('click', loadWeather);
  $('retry-btn').addEventListener('click', loadWeather);
  $('map-retry').addEventListener('click', initMap);

  $('fav-btn').addEventListener('click', () => {
    if (!state.place) return;
    const { added } = toggleFavorite(state.place);
    updateFavButton();
    renderSavedLists();
    ui.toast(added ? `Saved ${state.place.name} to favorites.` : `Removed ${state.place.name} from favorites.`);
  });

  $('collapse-btn').addEventListener('click', () => {
    const collapsed = $('now').classList.toggle('is-collapsed');
    $('collapse-btn').setAttribute('aria-expanded', String(!collapsed));
    $('collapse-btn').setAttribute('aria-label', collapsed ? 'Expand the weather panel' : 'Collapse the weather panel');
  });

  const closeSaved = bindToggle('saved-btn', 'saved-panel', { onOpen: renderSavedLists });
  $('saved-panel').addEventListener('click', (e) => {
    const remove = e.target.closest('.place-remove');
    if (remove) {
      removeFavorite(ui.placeFromDataset(remove));
      renderSavedLists();
      updateFavButton();
      return;
    }
    const pick = e.target.closest('.place-pick');
    if (pick) {
      closeSaved(false);
      selectPlace(ui.placeFromDataset(pick));
    }
  });
  $('clear-recents').addEventListener('click', () => { clearRecents(); renderSavedLists(); });

  bindToggle('layers-btn', 'layers-panel');
  $('imagery-radios').addEventListener('change', (e) => {
    if (e.target.name === 'imagery') setImageryMode(e.target.value);
  });
  $('coverage-toggle').addEventListener('change', (e) => setCoverage(e.target.checked));
  $('tl-prev').addEventListener('click', () => stepImagery(-1));
  $('tl-next').addEventListener('click', () => stepImagery(1));
  $('tl-play').addEventListener('click', () => (imagery.playing ? pauseImagery() : playImagery()));
  $('tl-range').addEventListener('input', (e) => scrubImagery(Number(e.target.value)));
  $('sat-toggle').addEventListener('change', (e) => setSatellite(e.target.checked));
  $('layer-radios').addEventListener('change', (e) => {
    if (e.target.name === 'layer') setLayer(e.target.value);
  });
  $('notify-toggle').addEventListener('change', (e) => setNotify(e.target.checked));

  $('fullscreen-btn').addEventListener('click', () => setExpanded(!$('stage').classList.contains('is-full')));
  document.addEventListener('fullscreenchange', () => {
    const inFullscreen = document.fullscreenElement === $('stage');
    const expanded = $('stage').classList.contains('is-full');
    if (!inFullscreen && expanded) setExpanded(false); // left fullscreen with the browser's own Escape/back
    else if (inFullscreen && !expanded) document.exitFullscreen().catch(() => {}); // state mismatch: never stay stuck
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('stage').classList.contains('is-full')) setExpanded(false);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { // do not animate (and fetch tiles) in a background tab
      if (imagery.playing) pauseImagery();
      return;
    }
    const listAge = imagery.loadedAt ? Date.now() - imagery.loadedAt.getTime() : Infinity;
    if (imagery.mode !== 'off' && state.map && (imagery.refreshDue || listAge > IMAGERY_REFRESH_MS)) loadImagery();
    if (!state.place) return;
    const stale = !state.lastSuccess || Date.now() - state.lastSuccess.getTime() > REFRESH_MS;
    if (state.refreshDue || stale) loadWeather();
  });
  globalThis.addEventListener('online', () => {
    if (state.place && !state.model) loadWeather();
    if (imagery.mode !== 'off' && (imagery.offline || !imagery.timeline)) loadImagery();
  });

  setInterval(() => { if (state.lastSuccess) ui.renderUpdated(state.lastSuccess); }, 30_000);
  setInterval(() => { if (imagery.timeline) renderImageryTimeline(); }, 30_000); // keeps "12 min ago" and the outdated warning honest
  setInterval(() => {
    if (!document.hidden && state.layer !== 'off') refreshGrid({ force: true });
  }, REFRESH_MS);

  onMapsAuthFailure(() => {
    state.map = null;
    state.mapStatus = 'unavailable';
    showMapFallback('auth');
    flushPendingName();
  });
}

function syncControlsFromPrefs() {
  for (const button of document.querySelectorAll('#unit-group button')) {
    button.setAttribute('aria-pressed', String(button.dataset.unit === state.unit));
  }
  const radio = document.querySelector(`input[name="layer"][value="${state.layer}"]`);
  if (radio) radio.checked = true;
  const imageryRadio = document.querySelector(`input[name="imagery"][value="${imagery.mode}"]`);
  if (imageryRadio) imageryRadio.checked = true;
  $('coverage-toggle').checked = imagery.coverage;
  if (imagery.mode !== 'off' && !CFG.googleMapsApiKey) {
    ui.setImageryMeta('Radar and satellite imagery needs the map. Add a Google Maps key to show it.', true);
  }
  $('sat-toggle').checked = state.satellite;
  state.notify = Boolean(prefs.notifications) && 'Notification' in globalThis && Notification.permission === 'granted';
  $('notify-toggle').checked = state.notify;
  ui.renderLegend(state.layer, state.unit);
  applyTheme(state.theme);
  renderSavedLists();
}

function init() {
  syncControlsFromPrefs();
  bindEvents();
  startCities();
  initMap();
  bootLocation().catch((err) => console.error('Could not start:', err));
}

init();
