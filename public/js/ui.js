/**
 * DOM rendering. Every string that comes from outside the app (place names,
 * geocoder output) is escaped before it is placed in markup.
 */

import {
  formatTemp, unitSymbol, formatClock, formatHour, weekdayName, formatMonthDay,
  daylightLength, degToCompass, formatVisibility, formatMm, uvInfo, windDescriptor,
  formatBrowserClock, formatAge,
} from './units.js';
import { describeWeather, advisoryDetail } from './weather.js';
import { describeFrame } from './imagery.js';
import { weatherIcon } from './icons.js';
import { LAYERS, colorFor, textColorOn, formatLayerValue, legendFor } from './layers.js';

export const $ = (id) => document.getElementById(id);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const dash = '–';
const pct = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : dash);

/** Arrow pointing where the wind is going (meteorological direction is where it comes FROM). */
export function windArrow(fromDeg, size = 14) {
  const rotate = Number.isFinite(fromDeg) ? fromDeg + 180 : 0;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false" style="transform:rotate(${rotate}deg)"><path d="M12 21V4M12 3l-6 7M12 3l6 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

// ---------------------------------------------------------------------------
// Panel states
// ---------------------------------------------------------------------------

/** @param {'empty' | 'body' | 'error'} view */
export function showView(view) {
  $('now-empty').hidden = view !== 'empty';
  $('now-body').hidden = view !== 'body';
  $('now-error').hidden = view !== 'error';
}

export function setLoading(loading) {
  $('progress').hidden = !loading;
  $('now').setAttribute('aria-busy', String(loading));
}

export function showEmptyMessage(text) {
  const el = $('empty-msg');
  el.textContent = text ?? '';
  el.hidden = !text;
}

/** Shows the place immediately while its weather is still loading. */
export function renderLoadingPlace(place) {
  showView('body');
  renderPlaceHeader(place);
  $('place-time').textContent = '';
  $('temp-num').textContent = '--';
  $('now-icon').innerHTML = '';
  $('cond-text').textContent = 'Loading weather';
  $('feels-like').textContent = '';
  $('hi-lo').textContent = '';
  for (const id of ['fact-humidity', 'fact-wind', 'fact-rain']) $(id).textContent = dash;
  $('updated').textContent = 'Loading';
  $('content').hidden = true;
}

export function renderPlaceHeader(place) {
  $('place-name').textContent = place.name;
  $('place-detail').textContent = place.detail ?? '';
  $('place-detail').hidden = !place.detail;
}

export function renderError(place, message) {
  showView('error');
  $('error-place').textContent = place?.name ?? 'Weather unavailable';
  $('error-text').textContent = message;
  $('content').hidden = true;
}

export function showBanner(text, kind = 'warn') {
  const el = $('banner');
  el.textContent = text;
  el.classList.toggle('banner--error', kind === 'error');
  el.hidden = false;
}

export const hideBanner = () => { $('banner').hidden = true; };

export function toast(text, kind = 'info', ms = 4800) {
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' toast--error' : ''}`;
  el.textContent = text;
  $('toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

export function setChip(text, kind = 'info') {
  const el = $('status-chip');
  el.hidden = !text;
  el.textContent = text ?? '';
  el.classList.toggle('chip--error', kind === 'error');
}

// ---------------------------------------------------------------------------
// Current conditions
// ---------------------------------------------------------------------------

/**
 * @param {import('./weather.js').WeatherModel} model
 * @param {'C' | 'F'} unit
 */
export function renderCurrent(model, place, unit) {
  const c = model.current;
  const desc = describeWeather(c.code, c.isDay);
  showView('body');
  renderPlaceHeader(place);
  $('place-time').textContent = `Local time ${formatClock(c.time)}`;
  $('temp-num').textContent = formatTemp(c.temp, unit, { degree: false });
  $('temp-unit').textContent = unitSymbol(unit);
  $('now-icon').innerHTML = weatherIcon(desc.icon, desc.isDay, { size: 76, label: desc.label });
  $('cond-text').textContent = desc.label;
  $('feels-like').textContent = `Feels like ${formatTemp(c.feelsLike, unit)}`;
  $('hi-lo').textContent = `High ${formatTemp(model.today.max, unit)}  Low ${formatTemp(model.today.min, unit)}`;
  $('fact-humidity').textContent = pct(c.humidity);
  $('fact-wind').textContent = Number.isFinite(c.windSpeed) ? `${Math.round(c.windSpeed)} km/h ${degToCompass(c.windDir)}` : dash;
  $('fact-rain').textContent = formatMm(model.today.precipSum);
  $('content').hidden = false;
}

/** Text for the pin on the map. */
export function pinHtml(model, unit) {
  return `<span>${escapeHtml(formatTemp(model?.current?.temp, unit))}</span>`;
}

export function renderUpdated(lastSuccess, now = new Date()) {
  $('updated').textContent = lastSuccess
    ? `Updated ${formatBrowserClock(lastSuccess)} (${formatAge(lastSuccess, now)})`
    : 'Loading';
}

// ---------------------------------------------------------------------------
// Notices, hourly, daily, stats
// ---------------------------------------------------------------------------

/** @param {import('./weather.js').Advisory[]} advisories */
export function renderNotices(advisories, unit) {
  $('notice-list').innerHTML = advisories
    .map((a) => `<li class="notice notice--${a.level}">
        <p class="notice__title"><span>${escapeHtml(a.title)}</span><span class="notice__level">${a.level === 'warning' ? 'High severity' : 'Moderate severity'}</span></p>
        <p>${escapeHtml(advisoryDetail(a, unit))}</p>
      </li>`)
    .join('');
  $('notice-none').hidden = advisories.length > 0;
}

export function renderHourly(model, unit) {
  $('hourly-list').innerHTML = model.hourly
    .map((h, i) => {
      const desc = describeWeather(h.code, h.isDay);
      const rain = Number.isFinite(h.precipProb) && h.precipProb >= 10 ? `${Math.round(h.precipProb)}%` : '';
      return `<li>
          <span class="h-time">${i === 0 ? 'Now' : escapeHtml(formatHour(h.time))}</span>
          ${weatherIcon(desc.icon, desc.isDay, { size: 34, label: desc.label })}
          <span class="h-temp">${escapeHtml(formatTemp(h.temp, unit))}</span>
          <span class="h-rain" ${rain ? `aria-label="${rain} chance of rain"` : ''}>${rain}</span>
        </li>`;
    })
    .join('');
}

export function renderDaily(model, unit) {
  const days = model.daily;
  const lows = days.map((d) => d.min).filter(Number.isFinite);
  const highs = days.map((d) => d.max).filter(Number.isFinite);
  const weekMin = Math.min(...lows);
  const weekMax = Math.max(...highs);
  const span = Math.max(1, weekMax - weekMin);

  $('daily-list').innerHTML = days
    .map((d, i) => {
      const desc = describeWeather(d.code, true);
      const left = Number.isFinite(d.min) ? ((d.min - weekMin) / span) * 100 : 0;
      const width = Number.isFinite(d.min) && Number.isFinite(d.max) ? Math.max(6, ((d.max - d.min) / span) * 100) : 0;
      const rain = Number.isFinite(d.precipProbMax) && d.precipProbMax >= 10 ? `${Math.round(d.precipProbMax)}%` : '';
      return `<li>
          <span class="d-name" title="${escapeHtml(formatMonthDay(d.date))}">${i === 0 ? 'Today' : escapeHtml(weekdayName(d.date))}</span>
          ${weatherIcon(desc.icon, true, { size: 30, label: desc.label })}
          <span class="d-rain">${rain}</span>
          <span class="d-range">
            <span class="lo">${escapeHtml(formatTemp(d.min, unit))}</span>
            <span class="d-track"><span class="d-fill" style="left:${left.toFixed(1)}%;width:${Math.min(width, 100 - left).toFixed(1)}%"></span></span>
            <span class="hi">${escapeHtml(formatTemp(d.max, unit))}</span>
          </span>
        </li>`;
    })
    .join('');
}

export function renderStats(model, unit) {
  const c = model.current;
  const t = model.today;
  const uv = uvInfo(c.uv);
  const stat = (label, value, sub = '', unitText = '') =>
    `<div class="stat"><dt>${escapeHtml(label)}</dt><dd><div class="s-val">${value}${unitText ? `<span class="s-unit">${escapeHtml(unitText)}</span>` : ''}</div>${sub ? `<div class="s-sub">${sub}</div>` : ''}</dd></div>`;

  const windValue = Number.isFinite(c.windSpeed)
    ? `${windArrow(c.windDir, 20)}${Math.round(c.windSpeed)}`
    : dash;
  const windSub = [
    Number.isFinite(c.windDir) ? `From the ${degToCompass(c.windDir)}` : '',
    Number.isFinite(c.windGust) ? `gusts ${Math.round(c.windGust)} km/h` : '',
  ].filter(Boolean).join(', ');

  const items = [
    stat('Feels like', escapeHtml(formatTemp(c.feelsLike, unit, { degree: false })), `Actual ${escapeHtml(formatTemp(c.temp, unit))}`, unitSymbol(unit)),
    stat("Today's range", `${escapeHtml(formatTemp(t.min, unit, { degree: false }))} to ${escapeHtml(formatTemp(t.max, unit, { degree: false }))}`, '', unitSymbol(unit)),
    stat('Humidity', escapeHtml(pct(c.humidity))),
    stat('Wind', windValue, escapeHtml([windDescriptor(c.windSpeed), windSub].filter((s) => s && s !== dash).join('. ')), 'km/h'),
    stat('Pressure', Number.isFinite(c.pressure) ? String(Math.round(c.pressure)) : dash, 'At sea level', 'hPa'),
    stat('Visibility', escapeHtml(formatVisibility(c.visibility))),
    stat('Cloud cover', escapeHtml(pct(c.cloudCover))),
    stat('UV index', Number.isFinite(c.uv) ? String(Math.round(c.uv)) : dash, uv ? `${uv.label}${Number.isFinite(t.uvMax) ? `, peak ${Math.round(t.uvMax)} today` : ''}` : ''),
    stat('Precipitation', escapeHtml(formatMm(c.precip)), `Today ${escapeHtml(formatMm(t.precipSum))}${Number.isFinite(t.precipProbMax) ? `, up to ${Math.round(t.precipProbMax)}% chance` : ''}`),
    stat('Sunrise', escapeHtml(formatClock(t.sunrise))),
    stat('Sunset', escapeHtml(formatClock(t.sunset)), `Daylight ${escapeHtml(daylightLength(t.sunrise, t.sunset))}`),
  ];
  $('stats-grid').innerHTML = items.join('');
}

// ---------------------------------------------------------------------------
// Saved places
// ---------------------------------------------------------------------------

function placeItem(place, { removable }) {
  const attrs = `data-lat="${place.lat}" data-lon="${place.lon}" data-name="${escapeHtml(place.name)}" data-detail="${escapeHtml(place.detail ?? '')}"`;
  return `<li>
      <button class="place-pick" type="button" ${attrs}><strong>${escapeHtml(place.name)}</strong><span>${escapeHtml(place.detail ?? '')}</span></button>
      ${removable ? `<button class="place-remove" type="button" aria-label="Remove ${escapeHtml(place.name)} from favorites" ${attrs}>×</button>` : ''}
    </li>`;
}

export function renderSaved(favorites, recents) {
  $('fav-list').innerHTML = favorites.map((p) => placeItem(p, { removable: true })).join('');
  $('fav-empty').hidden = favorites.length > 0;
  $('recent-list').innerHTML = recents.map((p) => placeItem(p, { removable: false })).join('');
  $('recent-empty').hidden = recents.length > 0;
  $('clear-recents').hidden = recents.length === 0;
}

/** @returns {{ lat: number, lon: number, name: string, detail: string }} */
export function placeFromDataset(el) {
  return {
    lat: Number(el.dataset.lat),
    lon: Number(el.dataset.lon),
    name: el.dataset.name ?? '',
    detail: el.dataset.detail ?? '',
  };
}

// ---------------------------------------------------------------------------
// Map legend and data bubbles
// ---------------------------------------------------------------------------

export function renderLegend(layerId, unit) {
  const legend = layerId === 'off' ? null : legendFor(layerId, unit);
  $('legend').hidden = !legend;
  if (!legend) return;
  $('legend-title').textContent = legend.title;
  $('legend-bar').style.background = legend.gradient;
  $('legend-ticks').innerHTML = legend.ticks
    .map((t) => `<span style="left:${t.at.toFixed(1)}%">${escapeHtml(t.label)}</span>`)
    .join('');
}

/**
 * One coloured bubble on the map for a sampled grid point.
 * @returns {HTMLElement | null}
 */
export function buildCell(cell, layerId, unit) {
  const layer = LAYERS[layerId];
  const value = layer ? cell[layer.field] : null;
  if (!Number.isFinite(value)) return null;
  const background = colorFor(layerId, value);
  const el = document.createElement('div');
  el.className = 'cell';
  el.style.background = background;
  el.style.color = textColorOn(background);
  if (layerId === 'wind') el.innerHTML = windArrow(cell.windDir, 12);
  const text = document.createElement('span');
  text.textContent = formatLayerValue(layerId, value, unit);
  el.append(text);
  return el;
}

// ---------------------------------------------------------------------------
// Radar / satellite timeline
// ---------------------------------------------------------------------------

export function hideTimeline() {
  $('timeline').hidden = true;
  $('stage').classList.remove('stage--imagery');
}

/**
 * Draws the timeline for the selected frame. Observed and forecast frames are
 * labelled differently in words (not just colour), and an outdated newest
 * frame is called out instead of being passed off as current.
 *
 * @param {{ frames: import('./imagery.js').Frame[], index: number, nowIndex: number, playing: boolean,
 *           stale: boolean, note: string, now?: Date }} view
 */
export function renderTimeline({ frames, index, nowIndex, playing, stale, note, now = new Date() }) {
  const frame = frames[index];
  if (!frame) { hideTimeline(); return; }
  const info = describeFrame(frame, now);
  const outdated = stale && index === nowIndex && !info.isForecast;
  const label = info.isForecast ? 'Forecast (nowcast)' : outdated ? 'Observed (outdated)' : 'Observed';

  $('timeline').hidden = false;
  $('stage').classList.add('stage--imagery'); // lets short screens give the map more room
  $('timeline').classList.toggle('is-stale', stale);
  const badge = $('tl-badge');
  badge.textContent = label;
  badge.className = `badge${info.isForecast ? ' badge--forecast' : ''}${outdated ? ' badge--stale' : ''}`;
  $('tl-time').textContent = `${info.time}, ${info.relative}`;

  const range = $('tl-range');
  range.max = String(Math.max(0, frames.length - 1));
  range.value = String(index);
  range.setAttribute('aria-valuetext', `${label}, ${info.time}, ${info.relative}`);
  const hasForecast = frames.length > 1 && frames.length - 1 > nowIndex;
  $('tl-track').style.setProperty('--split', hasForecast ? `${(((nowIndex + 0.5) / (frames.length - 1)) * 100).toFixed(1)}%` : '100%');

  $('tl-prev').disabled = index <= 0;
  $('tl-next').disabled = index >= frames.length - 1;
  const play = $('tl-play');
  play.dataset.playing = String(playing);
  play.setAttribute('aria-label', playing ? 'Pause animation' : 'Play animation');
  play.title = playing ? 'Pause animation' : 'Play animation';
  $('tl-note').textContent = note;
}

export function setRadarLegend(visible) {
  $('radar-legend').hidden = !visible;
}

export function setImageryMeta(text, isError = false) {
  const el = $('imagery-meta');
  el.hidden = !text;
  el.textContent = text ?? '';
  el.classList.toggle('layers__meta--error', isError);
}
