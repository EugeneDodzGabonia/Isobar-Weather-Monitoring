# ISOBAR - live weather monitor

ISOBAR shows live weather for cities on a Google Map: current conditions, hourly and 7-day forecasts,
trend charts, and **real radar and satellite imagery with a timeline and animation**. It is plain HTML, CSS
and JavaScript (ES modules) with a small dependency-free Node server.

| What | Provider | Key needed |
| --- | --- | --- |
| Current conditions, hourly and 7-day forecasts, rain probability, charts | [Open-Meteo](https://open-meteo.com/) | no |
| Rain radar (observed), radar nowcast (forecast), satellite clouds | [LibreWXR](https://librewxr.net/) | no |
| Map, city search, place names | Google Maps Platform | **yes** |
| City list for the map markers | [GeoNames](https://www.geonames.org/) (bundled file) | no |

Forecasts come from Open-Meteo. Radar and satellite pictures come from LibreWXR. They are different kinds of
information and ISOBAR keeps them apart: Open-Meteo is never described as providing radar, and LibreWXR is
never used for temperatures or forecasts.

---

## What changed in 1.1

1. **City-only map selection.** Clicking the map no longer reads coordinates or shows weather for a point.
   The map shows labelled city markers; clicking a marker selects that city. Clicking anywhere else does nothing.
   City search and current-location detection are unchanged. Coordinates are not shown anywhere.
2. **Radar rebuilt on LibreWXR.** Real radar tiles drawn over Google Maps, with the latest observed frame,
   a timestamp and age, and a colour key (blue light, green moderate, yellow heavy, orange strong, red very intense).
3. **Satellite cloud imagery** (LibreWXR) with a radar / satellite switch.
4. **Timeline and animation:** about two hours of observed radar plus the service's experimental 60-minute
   nowcast, with previous / next, play / pause, a scrubber, and clear **Observed** vs **Forecast** labels.
5. **Independent scrolling.** The weather details have their own scroll area. The map no longer zooms when
   you scroll them and stays where it is.
6. **Branding** is ISOBAR throughout.

Everything else (Open-Meteo forecasts, °C / °F, themes, favorites, notifications, data layers, automatic updates,
responsive layouts) is preserved and re-tested.

### Upgrading from 1.0

Replace `public/`, `server.mjs`, `package.json`, `.env.example`, `config/config.example.js`, `README.md` and
`tests/`. New files: `public/data/cities.json`, `public/js/imagery.js`, `public/js/tiles.js`,
`public/js/cities.js` and the `scripts/` folder. Your `.env` still works; `LIBREWXR_URL` is optional.

Saved settings carry over (the storage keys are unchanged). Places saved by the old click-anywhere feature
(named by coordinates, such as "8.45°N, 124.63°E") are dropped on load because coordinates are no longer shown,
and a saved "radar on" setting becomes "Rain radar".

---

## 1. Quick start

Requires **Node.js 20 or newer**. Nothing to install.

```bash
cp .env.example .env        # Windows: copy .env.example .env
# open .env and paste your Google Maps key (section 2)
npm start
```

Open <http://localhost:8080>.

Without a Google key the dashboard, city search and forecasts still work; the map area shows instructions instead.
Radar and satellite need the map.

### First-run checklist (about 5 minutes)

1. The map loads and city names appear on it. Zoom in and out and watch the labels change.
2. Select a city marker: the dashboard changes to that city. Click an empty part of the map: nothing happens.
3. Select **Use my location** and allow the browser prompt.
4. Open **Layers > Rain radar**: a timeline appears at the bottom of the map. Press play.
5. Switch to **Satellite clouds** and back. Scroll the weather details: the map must not move or zoom.

---

## 2. Getting a Google Maps key

1. Create or choose a project at <https://console.cloud.google.com/>.
2. Turn on **billing** (Google Maps Platform requires it, even within the free monthly allowance; check
   [current pricing](https://mapsplatform.google.com/pricing/)).
3. Enable **Maps JavaScript API** and **Geocoding API**.
4. Create an API key under **APIs & Services > Credentials**.
5. Restrict it: **Websites (HTTP referrers)** with `http://localhost:8080/*` and your real domain, and restrict it
   to just those two APIs.
6. Put it in `.env` as `GOOGLE_MAPS_API_KEY=...` and restart.

A browser Maps key cannot be kept secret (visitors' browsers load it), so the referrer and API restrictions are
what protect it. The key lives in `.env` (git-ignored), and the server serves only the `public/` folder, so `.env`
can never be requested.

---

## 3. Weather imagery (LibreWXR)

### How it works

When you turn imagery on, ISOBAR requests LibreWXR's catalogue,
`https://api.librewxr.net/public/weather-maps.json`, validates it, and draws standard slippy-map tiles from
`https://api.librewxr.net/v2/radar/...` (or `/v2/satellite/...`) over the Google map, so imagery pans and zooms with
the map and lines up geographically.

| Item | Behaviour |
| --- | --- |
| Radar | Opens on the latest observed frame; about 12 observed frames (10-minute steps) |
| Nowcast | About 6 forecast frames (up to +60 minutes), marked **Forecast (nowcast)** with a dashed badge and a note that it is experimental |
| Satellite | Hourly cloud composite, up to 12 frames. Shows clouds, not rain |
| Colours | LibreWXR's "NEXRAD Level III" scheme, chosen **by name** from the catalogue (ids can be redefined) |
| Zoom | LibreWXR serves detail to zoom 12; closer zooms enlarge the zoom-12 tile up to three levels. Beyond that ISOBAR says "Zoom out to see imagery" |
| Coverage | **Show where radar exists** draws LibreWXR's coverage tiles so you can see where radar-grade data exists |
| Refresh | The catalogue is refreshed every 5 minutes while imagery is on (and when you return to the tab) |

### Observed, forecast and outdated are never confused

- Observed and forecast frames come from different lists in the catalogue and are labelled in words.
  A forecast frame is never shown as radar, and forecasts alone never count as radar.
- Every frame shows its time **with the timezone and its age** ("5:00 AM UTC, 10 min ago").
- If the newest observed frame is older than 45 minutes (radar) or 3 hours (satellite) it is labelled
  **Observed (outdated)**, with a red timeline and a plain sentence. Satellite frames normally lag by about 1.5 hours.
- If a refresh fails, the frames already loaded stay, but the timeline says they may be out of date.
- If a frame's tiles fail to load, **nothing** is left on the map: an older picture is never left up under a new time.
  Animation stops at a failed frame. Transparent tiles (no rain) are normal and are not treated as failures.

### Where the data comes from, and its limits

LibreWXR combines national radar networks (including **PAGASA/DOST for the Philippines**) with global estimates.
Where no national radar exists, the "observed" layer is a satellite-based estimate (NOAA RRQPE), which is coarser
than true radar. Use **Show where radar exists** to see where actual radar coverage is. Radar shows where
precipitation is *observed*; Open-Meteo's rain probability is a *forecast*, so the two can differ.

The colour key is a guide for the NEXRAD Level III scheme; the shades on the map come from the provider's own tiles.
If LibreWXR's catalogue does not list that scheme, the key is hidden rather than shown wrongly.

### Terms and attribution

The public instance is free and best-effort with no uptime guarantee. LibreWXR's terms ask for attribution (shown
in the footer and the Layers panel), allow animation playback and caching, and say the data is **not for
safety-critical use**. For heavy or commercial use, contact them or run your own
([LibreWXR on GitHub](https://github.com/JoshuaKimsey/LibreWXR)) and set `LIBREWXR_URL`. Tile requests go straight
from each visitor's browser to LibreWXR, so LibreWXR sees visitors' IP addresses (as any tile provider does).

### The relay (optional safety net)

If a browser cannot make the catalogue request at all (for example a network policy blocks it), the page falls back
to `/api/radar/weather-maps.json` on ISOBAR's own server, which fetches the same file, caches it for 30 seconds, and
never serves an old copy if LibreWXR is down. Tiles are never relayed. Errors, rate limits and bad data from LibreWXR
are reported as they are, not retried through the relay.

---

## 4. City-only selection

Only recognised cities and municipalities can be picked on the map:

- `public/data/cities.json` holds about 4,200 places: capitals, administrative seats, and cities of 150,000+ people
  worldwide, plus **every city and municipality in the Philippines** (about 1,400), with provinces.
  Barangays (neighbourhoods) are excluded, so a place like "Balulang" never stands in for Cagayan de Oro.
- Which labels show depends on zoom and space: biggest cities first, never overlapping.
- Searching still finds any city or place that Google or Open-Meteo knows about.
- A detected location is named by Google when available, otherwise by the nearest listed city. The weather itself
  is for your actual position; no coordinates are displayed.

To rebuild the list (needs internet and two npm packages; not required to run the app):

```bash
npm install --no-save all-the-cities phil-reg-prov-mun-brgy
node scripts/build-cities.mjs
```

The generator's header explains the selection rules and why a feature-code filter alone is not enough in the
Philippines.

---

## 5. Details panel and layout

The page itself never scrolls. On wide screens (1100 px and up) and on landscape phones, the weather details float
in a panel over the map with their own scrollbar. On tablets and portrait phones the map is a fixed band at the top
and the details scroll beneath it. While radar or satellite is on, short phones give the map extra height so the
timeline fits. The panel uses `overscroll-behavior: contain` and is a sibling of the map element, so wheel or touch
scrolling over it never reaches Google Maps. Choosing another city scrolls the panel back to the top.

---

## 6. Configuration

`.env` (read by `server.mjs`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `GOOGLE_MAPS_API_KEY` | empty | Your Google Maps key |
| `LIBREWXR_URL` | `https://api.librewxr.net` | LibreWXR address (use your own instance if you host one) |
| `PORT` | `8080` | Port |
| `HOST` | `127.0.0.1` | `0.0.0.0` to accept other machines |
| `REFRESH_MINUTES` | `10` | Weather refresh interval (minimum 5) |

**Static hosting (no Node):** copy `config/config.example.js` to `public/config.js`, set your key (and
`radarApiUrl` if you self-host LibreWXR), and upload `public/`. HTTPS is required for location detection.

---

## 7. Project structure

```
weather-monitoring/
├── public/
│   ├── index.html
│   ├── css/style.css
│   ├── data/cities.json         Bundled GeoNames city list (names and positions only)
│   ├── js/
│   │   ├── app.js               State, events, refresh timers, imagery controller and animation
│   │   ├── weather.js           Open-Meteo client, parsing, forecast notices, map-value grid
│   │   ├── imagery.js           LibreWXR client: validation, timeline, tile URLs, freshness
│   │   ├── tiles.js             Web-mercator tile maths (including over-zoom)
│   │   ├── cities.js            City list, nearest city, marker decluttering
│   │   ├── map.js               Google Maps wrapper: markers, imagery tiles, geocoding
│   │   └── location.js, layers.js, charts.js, ui.js, units.js, storage.js, icons.js
│   └── vendor/                  Chart.js (MIT)
├── scripts/build-cities.mjs     Rebuilds public/data/cities.json
├── config/config.example.js
├── server.mjs                   Static server, /config.js, metadata relay
├── tests/                       Unit tests (fixtures include a real LibreWXR response)
└── .env.example, package.json, LICENSE, README.md
```

---

## 8. Tests, and what has (and has not) been verified

```bash
npm test        # 108 unit tests, no install needed
```

They cover: the LibreWXR catalogue parser (using a **real response captured from api.librewxr.net**), frame
labelling, freshness, tile URLs, tile geometry and over-zoom alignment (checked against the standard
OpenStreetMap formula), the relay fallback rules, city selection and label decluttering, storage migration,
Open-Meteo parsing and error handling, and the server (path traversal, `.env` protection, relay).

The app was also driven in a real headless Chromium (**385 browser checks**) covering: city markers and
clicks (including that empty-map clicks do nothing and no coordinates appear), wheel and touch scrolling of the
panel at several sizes without map zoom, radar and satellite switching, the timeline, animation (no blank frames),
outdated and failed feeds, retries and rate limits, tile failures, relay fallback, forecasts, units, themes,
favorites, notifications, hostile place names, seven screen sizes in both themes, and keyboard access.

**Limits of that testing, please read:**

- The build environment could not make live requests to LibreWXR's image tiles, Google or Open-Meteo.
  The LibreWXR **catalogue** was verified live (its real structure is the unit-test fixture). **Tiles were
  verified against the documentation only**, not by fetching a live tile, so confirm the tile address on your
  first run: open DevTools > Network with radar on and check the tile requests return images.
- Browser tests used mocks built from the documented formats, and a stand-in for the Google Maps script.
  Real Google Maps rendering, your key, billing and referrer settings can only be verified by you
  (use the first-run checklist).
- The earlier radar not showing could not be reproduced from the build environment. Likely causes were the
  previous provider's 2026 free-tier limits (zoom 7, limited coverage) and the earlier zoom handling. If LibreWXR
  tiles ever show nothing, see the troubleshooting table.

---

## 9. Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| No city names on the map | `data/cities.json` could not load (a message appears). Check the file is served. |
| Radar selected but nothing on the map | Open DevTools > Network. Tile requests to `api.librewxr.net/v2/radar/...` should return PNGs. "Zoom out to see imagery" means you are closer than zoom 15. |
| Timeline shows "Observed (outdated)" | The newest frame LibreWXR published is old. That is reported honestly; try again later. |
| "Imagery for ... could not be loaded" | LibreWXR tiles are failing or are blocked by an ad or privacy blocker. |
| Radar looks empty over land | Rain-free areas are transparent. Use **Show where radar exists** to check coverage. |
| "rate-limiting requests" | The free service's limit was reached. ISOBAR waits about 5 minutes. |
| Map says it needs a key, or Google rejects it | See section 2 (APIs enabled, billing on, referrers including the port). |
| "Location access is blocked" | Allow location in the browser. It needs HTTPS or `localhost`. |
| A detected location is named after a nearby listed city, not by Google | Enable the **Geocoding API** for your key. |

---

## 10. Privacy

- Location is requested only through the browser prompt and is never assumed. Favorites, recent cities and settings
  stay in your browser's local storage; there are no accounts and no database.
- Weather requests go to Open-Meteo; map and place lookups to Google; imagery tiles to LibreWXR.

## 11. Licences and credits

- Forecast data: Open-Meteo.com, CC BY 4.0.
- Radar and satellite: weather data via LibreWXR (librewxr.net) and the agencies it names (PAGASA/DOST, NOAA and others).
- City list: GeoNames (CC BY 4.0). Philippine city and municipality names: PSGC via `phil-reg-prov-mun-brgy`.
- Maps: Google. Chart.js: MIT (`public/vendor/chart.js.LICENSE.md`). ISOBAR: MIT (`LICENSE`).
