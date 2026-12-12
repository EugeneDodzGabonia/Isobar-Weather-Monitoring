/**
 * Slippy-map (XYZ / web-mercator) tile maths.
 *
 * Google Maps asks custom tile layers for tiles in exactly this scheme
 * (x = 0 at longitude -180, y = 0 at the north edge), and LibreWXR serves
 * "standard slippy map tile coordinates", so a Google tile (z, x, y) maps
 * straight onto the same (z, x, y) tile of the imagery: no re-projection.
 */

export const TILE_SIZE = 256;

/** Fractional tile coordinates of a point. */
export function lonLatToTile(lat, lon, z) {
  const n = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n,
  };
}

/** Latitude/longitude of a (possibly fractional) tile position; (0,0) is the north-west corner. */
export function tileToLonLat(x, y, z) {
  const n = 2 ** z;
  return {
    lon: (x / n) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
  };
}

/** Wraps tile x into [0, 2^z), because the map repeats horizontally. */
export const wrapTileX = (x, z) => ((x % 2 ** z) + 2 ** z) % 2 ** z;

/**
 * Which published tile to draw for a requested map tile.
 *
 * Imagery only exists up to `maxNativeZoom`. A closer map zoom is drawn by
 * enlarging the matching region of the parent tile (up to `maxOverzoom`
 * levels, beyond which the picture would be meaninglessly blurry).
 *
 * @returns {null | { z: number, x: number, y: number, scale: number, offsetX: number, offsetY: number }}
 *   `scale` is the enlargement factor; `offsetX/Y` is where the requested tile
 *   starts inside the enlarged parent image, in pixels.
 */
export function sourceTile(zoom, x, y, maxNativeZoom, maxOverzoom = 3) {
  if (![zoom, x, y].every(Number.isInteger) || zoom < 0) return null;
  const n = 2 ** zoom;
  if (y < 0 || y >= n) return null; // above or below the world
  if (zoom > maxNativeZoom + maxOverzoom) return null;
  const wrapped = wrapTileX(x, zoom);
  const over = Math.max(0, zoom - maxNativeZoom);
  const scale = 2 ** over;
  return {
    z: zoom - over,
    x: Math.floor(wrapped / scale),
    y: Math.floor(y / scale),
    scale,
    offsetX: (wrapped % scale) * TILE_SIZE,
    offsetY: (y % scale) * TILE_SIZE,
  };
}
