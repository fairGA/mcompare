# mcompare — Redistricting Plan Comparison Tool

Side-by-side comparison of two Georgia redistricting plans on interactive maps,
with district-level change matching and summary statistics.
Part of the [Fair Districts GA](https://fairdistrictsga.org) toolset.

---

## Purpose

mcompare lets researchers and advocates:

- Pick a baseline plan (A) and a comparison plan (B) from the preset catalogue
  and view them side by side
- See how each district changed between the two plans, matched by district
  number or by geography
- Compare summary statistics: district count, competitive districts,
  majority-minority districts, Democratic and Republican seats, and maximum
  population deviation

Plan data is read from the FDP release on R2. All computation runs in the
browser; there is no server side.

**Audience:** Researchers, advocates comparing specific plans.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Svelte 5 (runes) |
| Build | Vite 6 |
| Language | TypeScript |
| Styling | Tailwind CSS 4 |
| Map | Leaflet 1.9 |
| Geospatial | Turf.js 7 (point-in-polygon for crosswalk assignment) |
| Package manager | npm |

---

## Directory Layout

```
mcompare/
├── public/
│   └── data-catalog.json           ← Preset plan catalogue (no GeoJSON copies)
├── scripts/
│   └── resolve-data.mjs            ← Pins the FDP release on R2 (writes dataIndex.json)
├── src/
│   ├── App.svelte                  ← Header, Compare / History tabs, settings panel
│   ├── app.css
│   ├── main.ts
│   └── lib/
│       ├── components/
│       │   ├── CompareView.svelte  ← Plan browser, map preview, comparison stats
│       │   ├── DamageMap.svelte    ← History tab: redistricting waves by year
│       │   └── MapPane.svelte      ← Single Leaflet map panel
│       ├── config/
│       │   ├── dataIndex.json      ← Generated: file name → R2 URL for the pinned release
│       │   └── dataUrl.ts          ← dataUrl(file): resolves a data file to its URL
│       ├── types/
│       │   ├── cdm.ts              ← Redistricting history and displacement types
│       │   ├── index.ts            ← DistrictMetrics, DistrictDelta, DistrictThresholds
│       │   └── leaflet-extensions.d.ts
│       └── utils/
│           ├── historyData.ts      ← Redistricting history (hardcoded, see below)
│           ├── scales.ts           ← Colour scales and safety tiers
│           └── spatialAnalysis.ts  ← Crosswalk join, district deltas, thresholds
├── index.html
├── package.json
└── vite.config.ts
```

---

## Setup

```bash
cd ~/codebox/fgdp/mcompare
npm install
```

---

## Development

```bash
npm run dev        # runs scripts/resolve-data.mjs, then Vite → http://localhost:5174
```

Data files are not copied into the repo. `npm run dev` and `npm run build` pin
the current FDP release by writing `src/lib/config/dataIndex.json`. Files in
that release load from R2; anything not in it is not available to the app.

---

## Building for Production

```bash
npm run build
# prebuild: scripts/resolve-data.mjs (pins the R2 release)
# build:    vite build → dist/
```

Output is a static site in `dist/`. The deploy workflow (`.github/workflows/deploy.yml`)
publishes `dist/` to GitHub Pages on push to `master`.

---

## Metrics

Metrics are computed from each plan's GeoJSON properties (`metricsFromGeoJsonProperties`
in `spatialAnalysis.ts`). Thresholds are computed across all districts in a plan
by `computeThresholds`.

| Statistic | Definition |
|---|---|
| Competitive districts | Partisan lean between 46.5% and 53.5% Democratic |
| Democratic / Republican seats | Districts with partisan lean at or above 50% Democratic / below 50% |
| Majority-minority districts | Minority VAP at or above 50% of total VAP |
| Black VAP majority | Black VAP at or above 50%; "influence" districts are 37% to 50% |
| Maximum population deviation | Largest absolute deviation of any district's population from the ideal (total / district count), as a percentage |

District matching (`buildDeltas`) pairs A and B districts with one of two modes:

- **Number:** pair by district number. Unmatched districts fall back to the nearest unclaimed B district.
- **Geography:** pair by centroid proximity, same-number within 20 km first, then greedy nearest neighbour.

---

## Preset Plan Library

The plan browser in `CompareView.svelte` lists `public/data-catalog.json`, which
mirrors `fdp/config/apps/map_compare.yml`. Each entry's `filename` is resolved
through `dataUrl()` to a GeoJSON file in the pinned FDP release.

To add a preset plan:

1. Add the GeoJSON file to `fdp/data/repos/main/boundaries/{chamber}/`
2. Add an entry in `fdp/config/apps/map_compare.yml` under the appropriate chamber
3. Add the matching entry to `public/data-catalog.json`
4. Publish a new FDP release (`fdp/scripts/publish.py`), then run `npm run build` to pin it

---

## History Tab

`DamageMap.svelte` shows the redistricting waves in `utils/historyData.ts`. That
file is a hardcoded copy of `fdp/data/repos/main/history/redistricting_waves.yml`.
Update both when the history changes.

---

## Known Limitations

- **Settings → Default State FIPS** is an input with no effect. Georgia (13) is hardcoded.
- **Workspaces** in fdp are not published to R2, so workspace data cannot be previewed here. Publish to staging first.
- **Plans not in the release** cannot be loaded. Add them to the release, then rebuild.

---

## FDP Integration

```
fdp/config/apps/map_compare.yml    ← preset plan catalogue (mirrors fdex plans)
fdp/data/repos/main/               ← canonical GeoJSON source
fdp/scripts/publish.py             ← publishes releases to R2 (staging, then prod)
mcompare/scripts/resolve-data.mjs  ← pins the release this app reads
```

---

## Related Projects

| Project | Integration |
|---|---|
| **fdp** | Source of the plan GeoJSON files, published to R2 |
| **fdex** | Shares the plan catalogue; plan IDs match across both apps |
| **gerrychain** | Ensemble scoring; no runtime integration |
| **lrdb** | Independent; no runtime integration |
