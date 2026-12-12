/**
 * Google Maps JavaScript API wrapper.
 *
 * Uses the documented direct script tag with `loading=async` and a callback,
 * then `google.maps.importLibrary()` for the `maps` and `geocoding` libraries.
 *
 * Markers are custom HTML overlays (google.maps.OverlayView) so they can show
 * live weather values and follow the app theme.
 */

import { nameFromGeocoderResults } from './location.js';
import { sourceTile } from './tiles.js';

export class MapsError extends Error {
  /** @param {'no_key' | 'load' | 'auth' | 'geocode'} kind */
  constructor(kind, message) {
    super(message);
    this.name = 'MapsError';
    this.kind = kind;
  }
}

const authListeners = new Set();
let loadPromise = null;

/** Called when Google rejects the API key after the script has loaded. */
export const onMapsAuthFailure = (fn) => authListeners.add(fn);

/**
 * Loads the Maps JavaScript API once.
 * @param {string} apiKey
 */
export function loadGoogleMaps(apiKey) {
  if (!apiKey) return Promise.reject(new MapsError('no_key', 'No Google Maps API key is configured.'));
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new MapsError('load', 'Google Maps took too long to load.')), 20_000);

    window.gm_authFailure = () => authListeners.forEach((fn) => fn());
    window.__isobarMapsReady = async () => {
      try {
        await Promise.all([google.maps.importLibrary('maps'), google.maps.importLibrary('geocoding')]);
        clearTimeout(timer);
        resolve();
      } catch (err) {
        clearTimeout(timer);
        reject(new MapsError('load', err?.message ?? 'Google Maps libraries failed to load.'));
      }
    };

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=__isobarMapsReady`;
    script.onerror = () => {
      clearTimeout(timer);
      reject(new MapsError('load', 'The Google Maps script could not be loaded. Check your connection and any ad blockers.'));
    };
    document.head.append(script);
  }).catch((err) => {
    loadPromise = null; // allow a retry
    document.querySelector('script[src*="maps.googleapis.com/maps/api/js"]')?.remove();
    throw err;
  });
  return loadPromise;
}

// Quiet base maps so weather data stays the focus. Satellite view ignores styles.
const BASE_STYLES = [
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'labels', stylers: [{ visibility: 'simplified' }] },
];
const DARK_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#1b2a36' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8fa5b5' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0f1a23' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#3a5164' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#263847' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0b141c' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#4d6579' }] },
  ...BASE_STYLES,
];

function createHtmlMarkerClass(g) {
  return class HtmlMarker extends g.OverlayView {
    /**
     * @param {{ lat: number, lon: number }} position
     * @param {HTMLElement} el
     * @param {'center' | 'bottom' | 'city'} anchor
     * @param {'floatPane' | 'overlayLayer' | 'overlayMouseTarget'} pane
     * @param {boolean} interactive receives clicks (city markers); all others let the map handle the pointer
     */
    constructor(position, el, { anchor = 'center', pane = 'floatPane', interactive = false } = {}) {
      super();
      this.position = new g.LatLng(position.lat, position.lon);
      this.el = el;
      this.paneName = interactive ? 'overlayMouseTarget' : pane;
      el.classList.add('hmarker', `hmarker--${anchor}`);
      el.classList.toggle('is-interactive', interactive);
    }

    onAdd() { this.getPanes()[this.paneName].appendChild(this.el); }

    draw() {
      const point = this.getProjection()?.fromLatLngToDivPixel(this.position);
      if (!point) return;
      this.el.style.left = `${point.x}px`;
      this.el.style.top = `${point.y}px`;
    }

    onRemove() { this.el.remove(); }

    moveTo(lat, lon) {
      this.position = new g.LatLng(lat, lon);
      this.draw();
    }
  };
}

/**
 * A tile layer for LibreWXR imagery (radar, satellite or coverage).
 *
 * Besides drawing, it counts how many tiles loaded or failed so the app can
 * tell "no rain here" (transparent tile, loads fine) from "the service is
 * down" (tiles error), and so a new frame can be loaded invisibly and only
 * revealed once it is ready. Failed tiles are removed, never replaced by
 * anything invented.
 */
class ImageryTiles {
  /**
   * @param {typeof google.maps} g
   * @param {{ urlFor: (z: number, x: number, y: number) => string, maxNativeZoom: number, maxOverzoom?: number, opacity?: number }} opts
   */
  constructor(g, { urlFor, maxNativeZoom, maxOverzoom = 3, opacity = 0 }) {
    this.tileSize = new g.Size(256, 256);
    this.urlFor = urlFor;
    this.maxNativeZoom = maxNativeZoom;
    this.maxOverzoom = maxOverzoom;
    this.opacity = opacity;
    this.tiles = new Set();
    this.loaded = 0;
    this.failed = 0;
    this.pending = 0;
    this.requested = 0;
    this.created = Date.now();
    this.waiters = [];
    this.timer = null;
    this.disposed = false;
  }

  getTile(coord, zoom, doc) {
    const tile = doc.createElement('div');
    tile.style.cssText = `width:256px;height:256px;overflow:hidden;position:relative;pointer-events:none;opacity:${this.opacity}`;
    this.tiles.add(tile);
    const src = sourceTile(zoom, coord.x, coord.y, this.maxNativeZoom, this.maxOverzoom);
    if (!src) return tile; // above/below the world, or too far beyond the imagery's resolution

    const img = doc.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.style.cssText = `position:absolute;width:${256 * src.scale}px;height:${256 * src.scale}px;left:${-src.offsetX}px;top:${-src.offsetY}px`;
    const finish = (ok) => {
      if (img.dataset.done) return;
      img.dataset.done = '1';
      this.pending -= 1;
      if (ok) this.loaded += 1;
      else { this.failed += 1; img.remove(); }
      this.#schedule();
    };
    this.requested += 1;
    this.pending += 1;
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = this.urlFor(src.z, src.x, src.y);
    tile.append(img);
    return tile;
  }

  releaseTile(tile) {
    this.tiles.delete(tile);
    const img = tile.firstChild;
    if (img && !img.dataset.done) { // scrolled out of view before it finished: neither a success nor a failure
      img.dataset.done = '1';
      this.pending -= 1;
      img.removeAttribute('src');
      this.#schedule();
    }
  }

  setOpacity(opacity) {
    this.opacity = opacity;
    for (const tile of this.tiles) tile.style.opacity = String(opacity);
  }

  /**
   * Resolves once every tile asked for so far has finished (or after
   * `timeoutMs`). `ok` is false when at least half of the tiles failed.
   * @returns {Promise<{ ok: boolean, total: number, failed: number, failedRatio: number, timedOut: boolean }>}
   */
  whenReady({ timeoutMs = 5000 } = {}) {
    return new Promise((resolve) => {
      const waiter = { resolve, timeout: setTimeout(() => this.#resolveAll(true), timeoutMs) };
      this.waiters.push(waiter);
      this.#schedule();
    });
  }

  #schedule() {
    clearTimeout(this.timer);
    if (this.pending > 0 || !this.waiters.length) return;
    // Google asks for tiles shortly after a layer is added, so give it a moment before concluding "nothing to load".
    const wait = Math.max(60, 150 - (Date.now() - this.created));
    this.timer = setTimeout(() => { if (this.pending === 0) this.#resolveAll(false); }, wait);
  }

  #resolveAll(timedOut) {
    const total = this.loaded + this.failed;
    const failedRatio = total ? this.failed / total : 0;
    const result = { ok: total === 0 || failedRatio < 0.5, total, failed: this.failed, failedRatio, timedOut };
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timeout);
      waiter.resolve(result);
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.#resolveAll(false);
  }
}

export class MapController {
  /**
   * @param {HTMLElement} container
   * @param {{ apiKey: string, theme: 'light' | 'dark', center: { lat: number, lng: number, zoom: number } }} opts
   */
  static async create(container, opts) {
    await loadGoogleMaps(opts.apiKey);
    return new MapController(container, opts);
  }

  constructor(container, { theme, center }) {
    const g = google.maps;
    this.g = g;
    this.HtmlMarker = createHtmlMarkerClass(g);
    this.handlers = { idle: [] };
    this.cells = [];
    this.cityMarkers = new Map();
    this.selected = null;
    this.user = null;
    this.imagery = null;
    this.imageryToken = 0;
    this.coverage = null;
    this.geocoder = new g.Geocoder();

    this.map = new g.Map(container, {
      center: { lat: center.lat, lng: center.lng },
      zoom: center.zoom,
      minZoom: 2,
      gestureHandling: 'greedy',
      disableDefaultUI: true,
      zoomControl: true,
      zoomControlOptions: { position: g.ControlPosition.RIGHT_BOTTOM },
      clickableIcons: false,
      styles: theme === 'dark' ? DARK_STYLES : BASE_STYLES,
      backgroundColor: theme === 'dark' ? '#0c161e' : '#e9eef1',
    });

    // There is deliberately no map 'click' handler: only city markers select a place.
    this.map.addListener('idle', () => this.handlers.idle.forEach((fn) => fn()));
  }

  /** @param {'idle'} type */
  on(type, fn) { this.handlers[type].push(fn); }

  setTheme(theme) {
    this.map.setOptions({
      styles: theme === 'dark' ? DARK_STYLES : BASE_STYLES,
      backgroundColor: theme === 'dark' ? '#0c161e' : '#e9eef1',
    });
  }

  setSatellite(on) { this.map.setMapTypeId(on ? 'hybrid' : 'roadmap'); }

  /** Re-measures the map after its container changes size (e.g. fullscreen). */
  resize() { this.g.event.trigger(this.map, 'resize'); }

  getZoom() { return this.map.getZoom() ?? 2; }

  /** @returns {{ south: number, west: number, north: number, east: number } | null} */
  getBounds() {
    const b = this.map.getBounds();
    if (!b) return null;
    const ne = b.getNorthEast();
    const sw = b.getSouthWest();
    return { south: sw.lat(), west: sw.lng(), north: ne.lat(), east: ne.lng() };
  }

  /** Visible area plus the size in pixels, for placing labels. */
  getView() {
    const bounds = this.getBounds();
    const box = this.map.getDiv().getBoundingClientRect();
    if (!bounds || !box.width || !box.height) return null;
    return { ...bounds, width: box.width, height: box.height, zoom: this.getZoom() };
  }

  /** Pans to a place, using the result's viewport when it has one. */
  showPlace({ lat, lon, viewport = null }, { minZoom = 8 } = {}) {
    if (viewport) {
      this.map.fitBounds(viewport, 40);
    } else {
      this.map.panTo({ lat, lng: lon });
      if (this.getZoom() < minZoom) this.map.setZoom(minZoom);
    }
  }

  /**
   * Drops (or moves) the pin for the selected place.
   * @param {{ lat: number, lon: number, name: string }} place
   * @param {{ html: string }} content trusted markup built by the app (icons and numbers only)
   */
  setSelected(place, { html }) {
    if (!this.selected) {
      const el = document.createElement('div');
      this.selected = new this.HtmlMarker(place, el, { anchor: 'bottom' });
      this.selected.setMap(this.map);
    }
    this.selected.el.className = 'hmarker hmarker--bottom pin';
    this.selected.el.innerHTML = html;
    this.selected.el.title = place.name;
    this.selected.moveTo(place.lat, place.lon);
  }

  clearSelected() {
    this.selected?.setMap(null);
    this.selected = null;
  }

  /** Marks the position the browser reported (only after permission is granted). */
  setUserLocation(lat, lon) {
    if (!this.user) {
      const el = document.createElement('div');
      el.className = 'user-dot';
      el.title = 'Your location';
      this.user = new this.HtmlMarker({ lat, lon }, el, { pane: 'overlayLayer' });
      this.user.setMap(this.map);
    }
    this.user.moveTo(lat, lon);
  }

  #removeLayer(layer) {
    if (!layer) return;
    const layers = this.map.overlayMapTypes;
    for (let i = layers.getLength() - 1; i >= 0; i--) {
      if (layers.getAt(i) === layer) layers.removeAt(i);
    }
  }

  /**
   * Shows one imagery frame (radar or satellite).
   *
   * The new frame loads invisibly on top of the current one and replaces it
   * only once its tiles are in, so animation does not flicker. If the new
   * frame's tiles fail, NOTHING is left on the map: an older frame is never
   * left up while the timeline says a different time.
   *
   * @param {{ urlFor: (z: number, x: number, y: number) => string, maxNativeZoom: number, maxOverzoom?: number, opacity: number }} spec
   * @returns {Promise<{ ok: boolean, total: number, failed: number, failedRatio: number, timedOut: boolean, superseded?: boolean }>}
   */
  async showImagery(spec) {
    const token = ++this.imageryToken;
    const next = new ImageryTiles(this.g, { ...spec, opacity: 0 });
    this.map.overlayMapTypes.push(next);
    const result = await next.whenReady();

    if (token !== this.imageryToken) { // a newer frame was requested meanwhile
      this.#removeLayer(next);
      next.dispose();
      return { ...result, superseded: true };
    }
    const previous = this.imagery;
    if (!result.ok) {
      this.#removeLayer(next);
      next.dispose();
      this.#removeLayer(previous);
      previous?.dispose();
      this.imagery = null;
      return result;
    }
    next.setOpacity(spec.opacity);
    this.#removeLayer(previous);
    previous?.dispose();
    this.imagery = next;
    return result;
  }

  /** Removes radar/satellite imagery and cancels any frame still loading. */
  clearImagery() {
    this.imageryToken += 1;
    this.#removeLayer(this.imagery);
    this.imagery?.dispose();
    this.imagery = null;
  }

  /**
   * Shows or hides the "where does radar exist" overlay.
   * @param {{ urlFor: (z: number, x: number, y: number) => string, maxNativeZoom: number } | null} spec
   */
  setCoverage(spec) {
    this.#removeLayer(this.coverage);
    this.coverage?.dispose();
    this.coverage = null;
    if (!spec) return;
    this.coverage = new ImageryTiles(this.g, { ...spec, opacity: 0.7 });
    this.map.overlayMapTypes.insertAt(0, this.coverage); // beneath radar
  }

  /**
   * Shows clickable markers for the given cities, keeping markers that are
   * still wanted so panning does not rebuild them.
   * @param {{ city: import('./cities.js').City, lon: number }[]} items
   * @param {(city: import('./cities.js').City) => void} onPick
   */
  setCities(items, onPick) {
    const wanted = new Map(items.map((item) => [item.city.id, item]));
    for (const [id, marker] of this.cityMarkers) {
      if (!wanted.has(id)) { marker.setMap(null); this.cityMarkers.delete(id); }
    }
    for (const [id, { city, lon }] of wanted) {
      const existing = this.cityMarkers.get(id);
      if (existing) { existing.moveTo(city.lat, lon); continue; } // same city, possibly a different copy of the world after a pan
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'city';
      el.tabIndex = -1; // keyboard users pick a city with the search box
      el.dataset.cityId = String(id);
      el.setAttribute('aria-label', `Show weather for ${city.name}, ${city.country}`);
      const dot = document.createElement('span');
      dot.className = 'city__dot';
      const label = document.createElement('span');
      label.className = 'city__name';
      label.textContent = city.name;
      el.append(dot, label);
      el.addEventListener('click', (e) => { e.stopPropagation(); onPick(city); });
      this.g.OverlayView.preventMapHitsFrom?.(el);
      const marker = new this.HtmlMarker({ lat: city.lat, lon }, el, { anchor: 'city', interactive: true });
      marker.setMap(this.map);
      this.cityMarkers.set(id, marker);
    }
  }

  clearCities() {
    for (const marker of this.cityMarkers.values()) marker.setMap(null);
    this.cityMarkers.clear();
  }

  /**
   * Replaces the data-point bubbles.
   * @param {object[]} cells grid samples
   * @param {(cell: object) => HTMLElement | null} render
   */
  setCells(cells, render) {
    this.clearCells();
    for (const cell of cells) {
      const el = render(cell);
      if (!el) continue; // no value for this point
      const marker = new this.HtmlMarker(cell, el, { pane: 'overlayLayer' });
      marker.setMap(this.map);
      this.cells.push(marker);
    }
  }

  clearCells() {
    this.cells.forEach((m) => m.setMap(null));
    this.cells = [];
  }

  /**
   * Forward geocoding with Google's Geocoder (needs the Geocoding API enabled).
   * @returns {Promise<{ lat: number, lon: number, name: string, detail: string, viewport: object | null }[]>}
   */
  async geocode(query) {
    try {
      const { results } = await this.geocoder.geocode({ address: query });
      return results.slice(0, 5).map((r) => {
        const v = r.geometry.viewport;
        const label = nameFromGeocoderResults([r]) ?? { name: r.formatted_address, detail: '' };
        return {
          lat: r.geometry.location.lat(),
          lon: r.geometry.location.lng(),
          ...label,
          viewport: v ? v.toJSON() : null,
        };
      });
    } catch (err) {
      if (err?.code === 'ZERO_RESULTS') return [];
      throw new MapsError('geocode', err?.code ?? err?.message ?? 'Geocoding failed');
    }
  }

  /** @returns {Promise<{ name: string, detail: string } | null>} */
  async reverseGeocode(lat, lon) {
    try {
      const { results } = await this.geocoder.geocode({ location: { lat, lng: lon } });
      return nameFromGeocoderResults(results);
    } catch (err) {
      if (err?.code === 'ZERO_RESULTS') return null;
      throw new MapsError('geocode', err?.code ?? err?.message ?? 'Reverse geocoding failed');
    }
  }
}
