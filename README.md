# mcompare — Redistricting Plan Comparison Tool

Side-by-side interactive comparison of redistricting plans with metrics.
Part of the [Fair Districts GA](https://fairdistrictsga.org) toolset.

---

## Purpose

mcompare lets researchers and advocates:

- Load any two redistricting plans (from a preset library or by uploading
  shapefiles) and view them side by side on interactive maps
- Compute **fairness metrics** for each plan: efficiency gap, mean-median
  difference, majority-minority district count
- Compute **compactness metrics**: Polsby-Popper score and Schwartzberg score
  per district
- Analyse **community splits**: how many counties or cities are divided
  between two or more districts in each plan
- Upload custom shapefiles (`.shp` / `.dbf`) to compare unofficial proposals
- Save plans to **IndexedDB** so they persist across browser sessions

All metric computation happens entirely in the browser; there is no server side.

**Audience:** Researchers, advocates comparing specific plans, expert witnesses
preparing testimony.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Svelte 5 (runes) |
| Build | Vite 6 |
| Language | TypeScript |
| Styling | Tailwind CSS 4 |
| Map | Leaflet 1.9 |
| Geospatial analysis | Turf.js 7 (area, perimeter, intersection) |
| Shapefile parsing | shpjs 6 + JSZip 3 (browser-side) |
| CSV parsing | PapaParse 5 |
| Persistence | IndexedDB (via idb 8) |
| Package manager | npm |

---

## Directory Layout

```
mcompare/
├── src/
│   ├── App.svelte                  ← Root component, routing between views
│   ├── lib/
│   │   ├── components/
│   │   │   ├── MapPane.svelte          ← Single Leaflet map panel
│   │   │   ├── CompareView.svelte      ← Side-by-side map comparison
│   │   │   ├── MetricsTable.svelte     ← Per-district metric table
│   │   │   ├── ReportView.svelte       ← Metrics summary
│   │   │   ├── ScoreCard.svelte        ← High-level plan scorecard
│   │   │   ├── ShapefileCard.svelte    ← Plan selection card
│   │   │   └── ShapefileRepo.svelte    ← Preset plan library browser
│   │   ├── utils/
│   │   │   ├── compactnessMetrics.ts   ← Polsby-Popper, Schwartzberg
│   │   │   ├── fairnessMetrics.ts      ← Efficiency gap, mean-median
│   │   │   ├── spatialAnalysis.ts      ← County/city split counting
│   │   │   ├── shapefileParser.ts      ← Parse .shp/.dbf via shpjs
│   │   │   ├── db.ts                   ← IndexedDB plan storage + cache
│   │   │   └── exportImport.ts         ← Export metrics CSV / import plans
│   │   ├── stores/
│   │   │   └── shapefileStore.ts       ← Svelte 5 stores for loaded plans
│   │   └── types/
│   │       └── index.ts                ← DistrictMetrics, Plan, FairnessMetrics
├── public/
│   └── data/                       ← Preset GeoJSON files (populated by fdp sync)
│       ├── congress_*.geojson
│       ├── house_*.geojson
│       ├── senate_*.geojson
│       ├── county.geojson
│       ├── places_2020data.geojson
│       └── demographics/
├── scripts/
│   └── sync_data.sh                ← Pull GeoJSON from fdp platform
├── vite.config.ts
└── package.json
```

---

## Setup

```bash
cd ~/codebox/mcompare
npm install
```

---

## Development

```bash
npm run dev        # → http://localhost:5174
```

The preset plan library (`ShapefileRepo.svelte`) fetches GeoJSON from
`/data/`.  During dev, Vite serves these from `public/data/`.

To sync data from the platform before starting dev:

```bash
npm run sync       # → fdp sync-app map_compare --dest public/data
npm run dev
```

---

## Building for Production

```bash
npm run build
# prebuild: npm run sync (copy GeoJSON from fdp)
# build:    vite build → dist/
```

Output is a self-contained static site in `dist/`.

---

## Metrics Reference

### Fairness metrics (`fairnessMetrics.ts`)

**Efficiency gap** — measures wasted-vote asymmetry:

```
EG = (wasted_dem_votes − wasted_rep_votes) / total_votes
```

A positive EG means more Democratic votes were "wasted" (party was cracked or
packed).  Values above ±7–8% are generally considered significant.

**Mean-median difference** — measures partisan bias in vote distribution:

```
MM = mean(district_dem_share) − median(district_dem_share)
```

Positive values indicate a systematic advantage for Republicans; negative for
Democrats.  Values above ±2% indicate potential bias.

### Compactness metrics (`compactnessMetrics.ts`)

**Polsby-Popper score** — area-to-perimeter ratio (0 = most elongated, 1 = perfect circle):

```
PP = (4π × area) / perimeter²
```

**Schwartzberg score** — perimeter ratio (1 = perfect circle, higher = less compact):

```
SB = perimeter / (2π × √(area / π))
```

Both use Turf.js for area and perimeter measurements in metres (via
`turf.area()` and geometry calculation from projected coordinates).

### Spatial analysis (`spatialAnalysis.ts`)

**County splits** — counts how many counties are divided across two or more
districts in each plan.  Uses the reference `county.geojson` for intersection
analysis.

---

## Plan Storage (IndexedDB)

`utils/db.ts` wraps IndexedDB via the `idb` library:

- **Plan store:** Saves uploaded or fetched GeoJSON by plan ID.  Plans persist
  across sessions without re-uploading.
- **Metrics cache:** Caches computed metrics keyed by plan ID + metric type
  so expensive Turf.js calculations don't repeat on reload.

Plans can be exported to GeoJSON or metrics to CSV via `exportImport.ts`.

---

## Preset Plan Library

`ShapefileRepo.svelte` displays the preset plan catalogue defined in
`fdp/config/apps/map_compare.yml`.  Each entry references a GeoJSON in
`public/data/` (populated by `npm run sync`).

To add a new preset plan:

1. Add the GeoJSON file to `fdp/data/repos/main/boundaries/{chamber}/`
2. Add an entry in `fdp/config/apps/map_compare.yml` under the appropriate chamber
3. Run `npm run sync` to pull it into `public/data/`

---

## Uploading Custom Shapefiles

Users can upload a `.zip` containing `.shp` + `.dbf` files (standard shapefile
format).  `shapefileParser.ts` uses `shpjs` to parse the binary format in the
browser and converts it to GeoJSON.  The parsed plan is then saved to IndexedDB.

Requirements for uploaded shapefiles:
- Must include a `.dbf` with at minimum a district identifier column
- Geometry should be in WGS-84 (EPSG:4326) — other CRS are not auto-converted
- Each feature should represent one district

---

## FDP Integration

```
fdp/config/apps/map_compare.yml    ← preset plan catalogue (mirrors fdex plans)
fdp/data/repos/main/               ← canonical GeoJSON source
mcompare/scripts/sync_data.sh   ← copies from fdp into public/data/
```

To test with a workspace (e.g. a new boundary file):

```bash
fdp workspace create test_plans --base main
cp ~/new_house.geojson ~/codebox/fgdp/fdp/data/workspaces/test_plans/boundaries/house/
FDP_WORKSPACE=test_plans npm run sync && npm run dev
```

---

## Related Projects

| Project | Integration |
|---|---|
| **fdp** | Canonical source for preset GeoJSON files |
| **fdex** | Shares identical plan catalogue; plan IDs match across both apps |
| **gerrychain** | Could consume `/ensemble/enacted` endpoint for scoring preloaded plans |
| **lrdb** | Independent; no runtime integration |
