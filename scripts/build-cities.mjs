#!/usr/bin/env node
/**
 * Builds public/data/cities.json: the "supported cities" that ISOBAR shows as
 * clickable markers on the map.
 *
 * Sources (names and positions only, no weather):
 *   - GeoNames (https://www.geonames.org/), CC BY 4.0, via the npm package `all-the-cities`
 *   - Philippine Standard Geographic Code (PSGC) names and codes, via `phil-reg-prov-mun-brgy`
 *
 *   npm install --no-save all-the-cities phil-reg-prov-mun-brgy
 *   node scripts/build-cities.mjs
 *
 * Selection:
 *   Worldwide: capitals and administrative seats (GeoNames PPLC, PPLA, PPLA2,
 *     PPLA3, PPLA4) and other towns (PPL) of at least 150,000 people.
 *   Philippines: every city and municipality, and nothing smaller. GeoNames
 *     files barangays (neighbourhoods) as plain PPL, so a feature-code filter
 *     alone would either list barangays or drop cities such as General Santos.
 *     Instead:
 *       A. seat-coded GeoNames records (PPLC/PPLA/PPLA2/PPLA3) are kept;
 *       B. a plain-PPL record is added only when its PSGC code is an official
 *          city/municipality, no seat record with that name exists, and its name
 *          matches the official name (General Santos, Pasay, Naga, San Pablo...);
 *       C. an official city with no match by name whose largest place has at
 *          least 100,000 people is added under its official name (Tagum City,
 *          listed by GeoNames as "Magugpo Poblacion").
 *     The province comes from the PSGC code and is stored as a sixth column.
 */
import { createRequire } from 'node:module';
import { writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const allCities = require('all-the-cities');
const psgc = require('phil-reg-prov-mun-brgy');
const pkg = require('all-the-cities/package.json');

const MIN_POPULATION = 150_000;
const WORLD_SEATS = new Set(['PPLC', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4']);
const PH_SEATS = new Set(['PPLC', 'PPLA', 'PPLA2', 'PPLA3']);
const SMALL_WORDS = new Set(['de', 'del', 'of', 'the', 'y', 'ng', 'sa', 'la', 'los', 'las']);

const titleCase = (s) =>
  s.toLowerCase().replace(/\s+/g, ' ').trim().split(' ')
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.replace(/(^|[-.'(])([a-zñ])/g, (_, p, c) => p + c.toUpperCase())))
    .join(' ');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, ' ').replace(/\b(city of|city|municipality of|capital)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/** "CAGAYAN DE ORO CITY (Capital)" -> "Cagayan de Oro City", "CITY OF BATAC" -> "Batac City" */
function officialName(raw) {
  let s = raw.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /^CITY OF (.+)$/i.exec(s);
  if (m) s = `${m[1]} CITY`;
  return titleCase(s);
}

const provinceByCode = new Map(psgc.provinces.map((p) => {
  const n = /MANILA|^NCR/i.test(p.name) ? 'Metro Manila' : titleCase(p.name.replace(/\(.*?\)/g, ''));
  return [p.prov_code, n];
}));
const officialByCode = new Map(psgc.city_mun.map((o) => [o.mun_code, o]));
const provinceOf = (muniCode) => provinceByCode.get(String(muniCode ?? '').slice(0, 4)) ?? '';

const row = (name, c, admin = '') => [
  name,
  Math.round(c.loc.coordinates[1] * 1000) / 1000,
  Math.round(c.loc.coordinates[0] * 1000) / 1000,
  c.country,
  c.population,
  admin,
];

const rows = [];
// ---- worldwide (everything except the Philippines) -------------------------
for (const c of allCities) {
  if (c.country === 'PH' || c.population < MIN_POPULATION) continue;
  if (WORLD_SEATS.has(c.featureCode) || c.featureCode === 'PPL') rows.push(row(c.name, c));
}

// ---- Philippines -------------------------------------------------------------
const ph = allCities.filter((c) => c.country === 'PH' && c.muni);
const byMun = new Map();
for (const c of ph) {
  const k = c.muni.slice(0, 6);
  if (!byMun.has(k)) byMun.set(k, []);
  byMun.get(k).push(c);
}
const seen = new Set();
const add = (name, c) => {
  const key = `${name}|${c.loc.coordinates.map((v) => v.toFixed(2)).join(',')}`;
  if (seen.has(key)) return;
  seen.add(key);
  rows.push(row(name, c, provinceOf(c.muni)));
};
for (const c of allCities.filter((x) => x.country === 'PH' && PH_SEATS.has(x.featureCode))) add(c.name, c); // A

const stats = { A: rows.filter((r) => r[3] === 'PH').length, B: 0, C: 0 };
for (const [code, records] of byMun) {
  const official = officialByCode.get(code);
  if (!official) continue;
  const wanted = norm(official.name);
  const matches = (r) => norm(r.name) === wanted || (wanted.includes(norm(r.name)) && norm(r.name).length >= 5);
  // Already listed? Only a seat record that carries the official name counts: GeoNames groups
  // unrelated seat records under the same code as some cities (e.g. San Pablo City).
  if (records.some((r) => PH_SEATS.has(r.featureCode) && matches(r))) continue;
  const sorted = [...records].sort((a, b) => b.population - a.population);
  const named = sorted.find((r) => r.featureCode === 'PPL' && matches(r));
  if (named) { add(named.name, named); stats.B++; continue; } // B
  if (sorted[0].featureCode === 'PPL' && sorted[0].population >= 100_000) { add(officialName(official.name), sorted[0]); stats.C++; } // C
}

rows.sort((a, b) => b[4] - a[4]);
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countries = {};
for (const r of rows) {
  if (countries[r[3]]) continue;
  try { countries[r[3]] = regionNames.of(r[3]); } catch { countries[r[3]] = r[3]; }
}

const out = {
  v: 2,
  source: `GeoNames (geonames.org), CC BY 4.0, via all-the-cities ${pkg.version}; Philippine city/municipality list from PSGC via phil-reg-prov-mun-brgy`,
  countries,
  cities: rows, // [name, lat, lon, countryCode, population, admin (province, may be empty)]
};
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'cities.json');
writeFileSync(target, JSON.stringify(out));
console.log(`${rows.length} cities (${rows.filter((r) => r[3] === 'PH').length} in the Philippines: ${stats.A} seats + ${stats.B} name-matched + ${stats.C} rescued), ${(statSync(target).size / 1024).toFixed(0)} KB`);
