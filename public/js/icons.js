/**
 * Inline SVG weather icons. Colours come from CSS variables (see style.css) so
 * they adapt to the light and dark themes. No external image files are used.
 */

const SUN = (cx, cy, r, ray0, ray1) => {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    const x1 = (cx + Math.cos(a) * ray0).toFixed(1);
    const y1 = (cy + Math.sin(a) * ray0).toFixed(1);
    const x2 = (cx + Math.cos(a) * ray1).toFixed(1);
    const y2 = (cy + Math.sin(a) * ray1).toFixed(1);
    return `M${x1} ${y1}L${x2} ${y2}`;
  }).join('');
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--ic-sun)"/><path d="${rays}" stroke="var(--ic-sun)" stroke-width="3" stroke-linecap="round"/>`;
};

const MOON = (tx = 0, ty = 0, s = 1) =>
  `<path transform="translate(${tx} ${ty}) scale(${s})" d="M38 10a22 22 0 1 0 16 36A18 18 0 0 1 38 10z" fill="var(--ic-moon)"/>`;

const CLOUD = (tx = 0, ty = 0, s = 1, fill = 'var(--ic-cloud)') =>
  `<path transform="translate(${tx} ${ty}) scale(${s})" d="M18 46a9 9 0 0 1-1.2-17.9A14 14 0 0 1 43.6 24.5 10.5 10.5 0 0 1 46 46z" fill="${fill}"/>`;

const DROPS = (color, xs, y0 = 50) =>
  `<path d="${xs.map((x) => `M${x} ${y0}l-3 8`).join('')}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;

const BODY = {
  'clear-day': SUN(32, 32, 10, 16, 23),
  'clear-night': MOON(),
  'partly-day': `<g transform="translate(-6 -6)">${SUN(26, 26, 7, 11.5, 16.5)}</g>${CLOUD(6, 4)}`,
  'partly-night': `${MOON(-6, -8, 0.7)}${CLOUD(6, 4)}`,
  cloudy: `${CLOUD(-6, -6, 0.8, 'var(--ic-cloud-dark)')}${CLOUD(8, 4)}`,
  fog: `${CLOUD(0, -6)}<path d="M14 52h36M20 58h28" stroke="var(--ic-cloud-dark)" stroke-width="3" stroke-linecap="round"/>`,
  drizzle: `${CLOUD(0, -4)}${DROPS('var(--ic-rain)', [24, 34, 44], 52)}`,
  rain: `${CLOUD(0, -6, 1, 'var(--ic-cloud-dark)')}${DROPS('var(--ic-rain)', [24, 33, 42], 48)}`,
  freezing: `${CLOUD(0, -6, 1, 'var(--ic-cloud-dark)')}${DROPS('var(--ic-ice)', [24, 42], 48)}<circle cx="33" cy="55" r="2.4" fill="var(--ic-ice)"/>`,
  snow: `${CLOUD(0, -6)}<g fill="var(--ic-ice)"><circle cx="23" cy="51" r="2.6"/><circle cx="33" cy="57" r="2.6"/><circle cx="43" cy="51" r="2.6"/></g>`,
  thunder: `${CLOUD(0, -8, 1, 'var(--ic-cloud-dark)')}<path d="M35 38l-9 13h7l-3 10 12-15h-7z" fill="var(--ic-sun)"/>`,
};

/**
 * @param {import('./weather.js').IconKind} kind
 * @param {boolean} isDay
 * @param {{ size?: number, label?: string }} [opts]
 * @returns {string} SVG markup
 */
export function weatherIcon(kind, isDay = true, { size = 48, label = '' } = {}) {
  let key = kind;
  if (kind === 'clear') key = isDay ? 'clear-day' : 'clear-night';
  if (kind === 'partly') key = isDay ? 'partly-day' : 'partly-night';
  const body = BODY[key] ?? BODY.cloudy;
  const a11y = label ? `role="img" aria-label="${label.replace(/"/g, '&quot;')}"` : 'aria-hidden="true"';
  return `<svg class="wx-icon" viewBox="0 0 64 64" width="${size}" height="${size}" ${a11y} focusable="false">${body}</svg>`;
}
