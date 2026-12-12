/**
 * Weather charts, drawn with Chart.js (vendored in /vendor, loaded as a global).
 *
 * Charts are created once and updated in place when data, unit or theme change.
 */

import { convertTemp, formatHour, weekdayName } from './units.js';

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export class WeatherCharts {
  /** @param {{ temp: HTMLCanvasElement, rain: HTMLCanvasElement, wind: HTMLCanvasElement, week: HTMLCanvasElement }} canvases */
  constructor(canvases) {
    this.canvases = canvases;
    this.charts = {};
    this.available = typeof globalThis.Chart === 'function';
    this.model = null;
    this.unit = 'C';
  }

  #palette() {
    return {
      ink: cssVar('--ink'), muted: cssVar('--muted'), grid: cssVar('--line'),
      sky: cssVar('--sky'), accent: cssVar('--accent'), rain: cssVar('--rain'),
      surface: cssVar('--surface'),
    };
  }

  #baseOptions(p, { y2 = null, yTitle = '' } = {}) {
    const tick = { color: p.muted, font: { family: cssVar('--font-body'), size: 11 } };
    const scales = {
      x: { grid: { display: false }, border: { color: p.grid }, ticks: { ...tick, maxTicksLimit: 8, maxRotation: 0 } },
      y: {
        grid: { color: p.grid }, border: { display: false },
        ticks: tick, title: { display: Boolean(yTitle), text: yTitle, color: p.muted, font: { size: 11 } },
      },
    };
    if (y2) {
      scales.y2 = {
        position: 'right', grid: { drawOnChartArea: false }, border: { display: false },
        ticks: tick, title: { display: true, text: y2.title, color: p.muted, font: { size: 11 } },
        min: 0, max: y2.max,
      };
    }
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: reducedMotion() ? false : { duration: 350 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { color: p.ink, boxWidth: 10, boxHeight: 10, usePointStyle: true, font: { family: cssVar('--font-body'), size: 12 } } },
        tooltip: { backgroundColor: p.surface, titleColor: p.ink, bodyColor: p.ink, borderColor: p.grid, borderWidth: 1, padding: 10 },
      },
      scales,
    };
  }

  #build(name, config) {
    this.charts[name]?.destroy();
    this.charts[name] = new globalThis.Chart(this.canvases[name], config);
  }

  /**
   * Draws or refreshes every chart.
   * @param {import('./weather.js').WeatherModel} model
   * @param {'C' | 'F'} unit
   */
  render(model, unit) {
    this.model = model;
    this.unit = unit;
    if (!this.available || !model) return;
    const p = this.#palette();
    const t = (c) => (c == null ? null : Number(convertTemp(c, unit).toFixed(1)));
    const hours = model.hourly;
    const labels = hours.map((h) => formatHour(h.time));
    const sym = `°${unit}`;

    this.#build('temp', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: `Temperature (${sym})`, data: hours.map((h) => t(h.temp)), borderColor: p.accent, backgroundColor: `${p.accent}22`, fill: true, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5 },
          { label: `Feels like (${sym})`, data: hours.map((h) => t(h.feelsLike)), borderColor: p.sky, borderDash: [5, 4], tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2 },
        ],
      },
      options: this.#baseOptions(p, { yTitle: sym }),
    });

    this.#build('rain', {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { type: 'bar', label: 'Rainfall (mm)', data: hours.map((h) => h.precip), backgroundColor: p.rain, borderRadius: 3, yAxisID: 'y', order: 2 },
          { type: 'line', label: 'Chance of rain (%)', data: hours.map((h) => h.precipProb), borderColor: p.ink, borderWidth: 2, tension: 0.3, pointRadius: 0, pointHoverRadius: 4, yAxisID: 'y2', order: 1 },
        ],
      },
      options: this.#baseOptions(p, { y2: { max: 100, title: '%' }, yTitle: 'mm' }),
    });

    this.#build('wind', {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Wind speed (km/h)', data: hours.map((h) => h.windSpeed), borderColor: p.sky, backgroundColor: `${p.sky}22`, fill: true, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2.5 },
          { label: 'Gusts (km/h)', data: hours.map((h) => h.windGust), borderColor: p.accent, borderDash: [5, 4], tension: 0.35, pointRadius: 0, pointHoverRadius: 4, borderWidth: 2 },
        ],
      },
      options: this.#baseOptions(p, { yTitle: 'km/h' }),
    });

    const days = model.daily;
    this.#build('week', {
      type: 'bar',
      data: {
        labels: days.map((d, i) => (i === 0 ? 'Today' : weekdayName(d.date))),
        datasets: [
          { type: 'line', label: `High (${sym})`, data: days.map((d) => t(d.max)), borderColor: p.accent, tension: 0.3, borderWidth: 2.5, pointRadius: 3, yAxisID: 'y', order: 1 },
          { type: 'line', label: `Low (${sym})`, data: days.map((d) => t(d.min)), borderColor: p.sky, tension: 0.3, borderWidth: 2.5, pointRadius: 3, yAxisID: 'y', order: 1 },
          { type: 'bar', label: 'Rainfall (mm)', data: days.map((d) => d.precipSum), backgroundColor: p.rain, borderRadius: 3, yAxisID: 'y2', order: 2 },
        ],
      },
      options: (() => {
        const o = this.#baseOptions(p, { y2: { max: undefined, title: 'mm' }, yTitle: sym });
        o.scales.x.ticks.maxTicksLimit = 7;
        return o;
      })(),
    });

    this.#describe(model, unit);
  }

  /** Text alternatives for screen readers. */
  #describe(model, unit) {
    const temps = model.hourly.map((h) => h.temp).filter((v) => v != null);
    const range = temps.length
      ? `${Math.round(convertTemp(Math.min(...temps), unit))} to ${Math.round(convertTemp(Math.max(...temps), unit))} degrees ${unit === 'F' ? 'Fahrenheit' : 'Celsius'}`
      : 'no data';
    this.canvases.temp.setAttribute('aria-label', `Temperature over the next 24 hours, ${range}.`);
    const rain = model.hourly.reduce((sum, h) => sum + (h.precip ?? 0), 0);
    this.canvases.rain.setAttribute('aria-label', `Rainfall over the next 24 hours, about ${rain.toFixed(1)} millimetres in total.`);
    const gust = Math.max(0, ...model.hourly.map((h) => h.windGust ?? 0));
    this.canvases.wind.setAttribute('aria-label', `Wind over the next 24 hours, gusts up to ${Math.round(gust)} kilometres per hour.`);
    this.canvases.week.setAttribute('aria-label', 'Daily high and low temperature and rainfall for the next 7 days.');
  }

  /** Re-reads theme colours (call after the theme changes). */
  refreshTheme() {
    if (this.model) this.render(this.model, this.unit);
  }
}
