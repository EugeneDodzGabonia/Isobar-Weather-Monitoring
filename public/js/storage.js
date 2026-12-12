/**
 * Preferences, favourite places and recent searches, kept in localStorage.
 *
 * Every access is wrapped in try/catch because storage can be unavailable
 * (private mode, blocked cookies, quota exceeded). The app keeps working in
 * memory when that happens.
 */

const PREFIX = 'isobar:';
const MAX_FAVORITES = 20;
const MAX_RECENTS = 8;

/**
 * @typedef {object} Place
 * @property {number} lat
 * @property {number} lon
 * @property {string} name
 * @property {string} [detail]
 */

/** @returns {unknown} */
function read(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    globalThis.localStorage?.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * Earlier versions let the map pick any point and named it by its coordinates
 * ("8.45°N, 124.63°E"). Places saved like that are dropped, and coordinate-style
 * detail lines are blanked, so no coordinates are ever shown.
 */
const COORDINATE_LABEL = /^-?\d{1,3}(?:\.\d+)?\s*°?\s*[NS]?\s*[,;]\s*-?\d{1,3}(?:\.\d+)?\s*°?\s*[EW]?$/i;
export const isCoordinateLabel = (text) => typeof text === 'string' && COORDINATE_LABEL.test(text.trim());

/** @returns {place is Place} */
export function isPlace(place) {
  return (
    typeof place === 'object' && place !== null &&
    Number.isFinite(place.lat) && Number.isFinite(place.lon) &&
    Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180 &&
    typeof place.name === 'string' && place.name.length > 0
  );
}

/** Two places within ~1 km share an id. */
export const placeId = (place) => `${place.lat.toFixed(2)},${place.lon.toFixed(2)}`;

/** @param {Place} place */
function clean(place) {
  return {
    lat: Number(place.lat.toFixed(4)),
    lon: Number(place.lon.toFixed(4)),
    name: String(place.name).slice(0, 120),
    detail: typeof place.detail === 'string' ? place.detail.slice(0, 160) : '',
  };
}

function readPlaces(key) {
  const list = read(key, []);
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => isPlace(p) && !isCoordinateLabel(p.name))
    .map((p) => (isCoordinateLabel(p.detail) ? { ...p, detail: '' } : p));
}

export const DEFAULT_PREFS = Object.freeze({
  unit: 'C',
  theme: null,
  notifications: false,
  layer: 'off',
  imagery: 'off', // 'off' | 'radar' | 'satellite'  (LibreWXR imagery)
  coverage: false, // show where radar data exists
  satellite: false, // Google's aerial base map (not weather imagery)
});

export function loadPrefs() {
  const saved = read('prefs', {});
  const source = typeof saved === 'object' && saved ? saved : {};
  const prefs = { ...DEFAULT_PREFS, ...source };
  if (prefs.unit !== 'C' && prefs.unit !== 'F') prefs.unit = 'C';
  if (prefs.theme !== 'light' && prefs.theme !== 'dark') prefs.theme = null;
  // Settings saved before imagery modes existed used a boolean `radar`.
  if (!['off', 'radar', 'satellite'].includes(source.imagery)) prefs.imagery = source.radar === true ? 'radar' : 'off';
  delete prefs.radar;
  prefs.coverage = prefs.coverage === true;
  return prefs;
}

export function savePrefs(patch) {
  const next = { ...loadPrefs(), ...patch };
  write('prefs', next);
  return next;
}

export const getFavorites = () => readPlaces('favorites');

/**
 * Adds the place to favourites, or removes it if already saved.
 * @param {Place} place
 */
export function toggleFavorite(place) {
  const id = placeId(place);
  const current = getFavorites();
  const exists = current.some((p) => placeId(p) === id);
  const next = exists
    ? current.filter((p) => placeId(p) !== id)
    : [clean(place), ...current].slice(0, MAX_FAVORITES);
  write('favorites', next);
  return { favorites: next, added: !exists };
}

export const removeFavorite = (place) => {
  const next = getFavorites().filter((p) => placeId(p) !== placeId(place));
  write('favorites', next);
  return next;
};

export const isFavorite = (place) => getFavorites().some((p) => placeId(p) === placeId(place));

export const getRecents = () => readPlaces('recents');

/** Most recent first, de-duplicated by place id. */
export function pushRecent(place) {
  const id = placeId(place);
  const next = [clean(place), ...getRecents().filter((p) => placeId(p) !== id)].slice(0, MAX_RECENTS);
  write('recents', next);
  return next;
}

export const clearRecents = () => {
  write('recents', []);
  return [];
};

/** The last place the person chose themselves (never a guessed location). */
export function getLastPlace() {
  const place = read('last-place', null);
  if (!isPlace(place) || isCoordinateLabel(place.name)) return null;
  return isCoordinateLabel(place.detail) ? { ...place, detail: '' } : place;
}

export const setLastPlace = (place) => write('last-place', clean(place));
