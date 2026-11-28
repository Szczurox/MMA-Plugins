# Terrain features (enricher + map display) – plan (v0.1, 2026-11-24)

Goal: for every location, list the landscape features that **visibly stick out** from the pano's point of view (Uluru, the ridges around Erzincan, Mt. Malinao, later canyons and lakes). Elevation data only, no Street View imagery. Deterministic. Thresholds are calibrated on hand-labelled panos.

Shape: an MMA plugin (`plugins/terrain`, id `terrain`) with two halves:

- **Enrichment**: the procedure hands each chunk of rows to the Rust sidecar `mma-terrain`. The sidecar reads the DEM, casts the rays, finds and classifies the features and prints one JSON line per row. The procedure turns that into `extra` fields on the location.
- **Map display**: it is not purely an enricher. The plugin registers its own entry in MMA's plugin menu, which opens the Terrain sidebar; its main switch toggles drawing the features (mountains, ridges, …) as blobs on the map (§8).

**Persistence: MMA metadata is the only place results live.** Per-location results go in the location's `extra`; data shared by many locations (each feature's outline, type and name, §8) goes once onto one "owner" location that sees the feature, kept consistent by a self-healing sync (location metadata is the only plugin data MMA exports, §8.5). An exported map JSON therefore carries everything: import it into another MMA, install the plugin, and every field, filter and blob is there without re-running anything. No database, no catalogue file, no horizon store, no tags, and nothing shareable kept in the sidecar.

The one thing on disk outside MMA is a disposable cache of downloaded source data (Copernicus tiles and other downloads, §2.2), like weatherPlus's land-mask cache: deleting it loses nothing but download time. Intermediate data (pyramids, footprint memo) lives only in the sidecar's memory for the lifetime of its process.

`terrainType` (flat / rolling / …) is out of scope here. The one exception: the local relief amplitude is computed internally, because the feature threshold depends on it (§5.2).

---

## 0. Current phase: M0 (work order for the implementer)

Build the elevation side of the sidecar and a debug drawing of the horizon, so the geometry can be checked against real panos before any feature logic exists.

**Read first:** the repo's `AGENTS.md`, `.claude/rules/` (implementation, verification, repo: git and GitHub are read-only), `docs/`, `plugins/terrain/AGENTS.md`, and here §2 (data), §2.4 (worldwide), §4 (geometry), §9 (structure).

**In scope (sidecar crate `plugins/terrain/sidecar/` only):**

- `config.rs`, `http.rs`, `cache.rs`, `dem.rs`, `pyramid.rs`, `rmax.rs`, `polar.rs` (§4.1–4.5, including `auto` ground mode), `svg.rs`, and `main.rs` with the `horizon` subcommand. The template's `run` command stays as it is.
- Host calling convention (verified, §8.5): the host starts the binary with the command as the first argument, plus `--input <file>` (UI calls), `--model-dir` and `--data-dir`; procedure calls pass the payload on stdin instead. `main.rs` takes the command from the first argument, reads `--input` when present else stdin, uses `--data-dir` for the tile cache and ignores other arguments.
- `horizon --lat <deg> --lng <deg> [--heading <deg>] --out <file.svg>` for one location, and `horizon --map <export.json> --out-dir <dir>` for every location of an MMA map export (one SVG per location, named by `panoId`, else by index). The SVG shows horizon angle vs azimuth 0–360° with N/E/S/W ticks, the distance of the horizon point as a second line, `R_max` and `z_eye` in the title, and a marker at the location's `heading` so it lines up with the Street View view.
- Offline unit tests on synthetic DEMs: destination-point maths, curvature/refraction drop, max pooling, non-square pixels at high latitude, antimeridian wrap, ocean/no-data = 0 m, R_max on a flat plain = 5 km, a cone at known distance gives the expected angle.
- Findings written back into this plan (§2): the tiles' compression and predictor and the decoder chosen; whether the COG overviews are usable for the R_max screen; cold (download) and warm (cache) time per location, and cache size after the M0 map.

**Out of scope for M0:** segments, footprints, classification, the procedure's fields, the catalogue, the overlay, names. Do not change `src/` beyond what the build needs.

**Input from the user:** `plugins/terrain/validation/m0.json`, an MMA export of ~20 panos from varied regions (§10, "Validation data").

**Done when:** `just test terrain` passes (including the Rust tests), `just sync terrain` builds the sidecar on Windows without GDAL or other C dependencies beyond what the release workflow already supports, `horizon --map validation/m0.json` produces the SVGs, and the user confirms they match the real panos by eye. Report anything in the plan that turned out wrong instead of silently deviating.

---

## 1. Scope and milestones

- | #   | Milestone                                                                                                               | Done when                                                                                                                                          |
  | --- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
  | M0  | Sidecar: DEM reader (remote COG) + in-memory pyramid + ray caster + `horizon` debug subcommand (SVG)                    | Horizon plots of 20 panos from varied regions (desert, alpine valley, forest, city, high latitude, coast) match the real panos by eye              |
  | M1  | Positive features (peak, monolith, ridge, mesa, escarpment), worldwide: segments → footprint → classification → `extra` | Golden set passes (§10), precision ≥ 0.9 / recall ≥ 0.85 on the labelled set                                                                       |
  | M1b | Owner-location outlines with self-healing sync + blob overlay (§8)                                                      | Golden-set features drawn as the right blobs; deleting an owner heals on the next sync; export → import into a clean MMA shows them without re-running; a 250k-location map stays responsive |
  | M2  | Names from OSM                                                                                                          | Named golden-set features (Uluru, Mt. Malinao, Table Mountain, …) get the right name                                                               |
  | M3  | Negative relief seen from above (valley/canyon)                                                                         | Manual check on ~30 canyon-rim panos                                                                                                               |
  | M4  | Water: sea, lake                                                                                                        | Precision / recall on the `tf:sea` and `tf:lake` labels (§10)                                                                                      |

There is no separate "port to MMA" step: the work is the plugin from M0 on. There is no regional phase either: the plugin is meant for maps anywhere on Earth, and everything from M0 on is built and validated worldwide (§2.4).

---

## 2. Data

### 2.1 Copernicus GLO-30 (DSM)

- Source: AWS open data bucket `copernicus-dem-30m`, read over public HTTPS, one COG per 1°×1° tile, e.g.
  `Copernicus_DSM_COG_10_S26_00_E131_00_DEM/Copernicus_DSM_COG_10_S26_00_E131_00_DEM.tif` (the Uluru tile).
- Grid: 1″ in latitude. Longitude spacing grows above 50° latitude (1.5″, 2″, 3″, …). The reader takes the transform from each tile and never assumes a square pixel.
- Missing tile = ocean. Treat it as "no data". A ray sample that hits no data is treated as sea level (z = 0), not as an obstacle.
- Some areas are absent from the public GLO-30 release. Fallback: GLO-90 for that tile. The tile list (which tiles exist, which need GLO-90) is a small static index compiled into the sidecar, not a runtime file.
- It's a DSM (canopy and buildings included), which is fine for features. How the eye height handles it: §4.1; how buildings are kept from becoming features: §2.4.

### 2.2 Tile access and cache (`dem.rs`, `cache.rs`, `http.rs`)

- **Disk cache.** Each needed 1° tile is downloaded once, whole, into `<data_dir>/terrain-cache/` (`data_dir` is the `--data-dir` argument the host passes to every sidecar; fall back to the system temp dir when it is absent, as weatherPlus does). Only the tiles a map's locations need are fetched (all land is ~26 000 tiles; Australia alone ~700–800, at ~25 MB each), so a worldwide map can still need a lot. The cache has a size cap (default 20 GB, provider config) and evicts least-recently-used tiles when over it; locations are processed in Hilbert order (§3) so evicted tiles are rarely needed again in the same run.
- Same rules as weatherPlus's `statics.rs`: write to `<name>.part` then rename, so an interrupted download never looks complete; a cached file that fails to decode is deleted and fetched again; a cache that can't be written (full disk, no permission) only costs speed, it never fails a row.
- The cache holds source data only, never results, and can be deleted at any time. Derived data (pyramid levels, footprints) is not cached on disk.
- **Memory.** Decoded tiles live in an in-memory LRU (size cap configurable, default ~1.5 GB). `run` and `outlines` (§8.2) are **resident** commands (`manifest.sidecar.serve: ["run", "outlines"]`), so the LRU survives between chunks and between enrichment runs within one MMA session.
- Downloads use `ureq` with parallel requests (as weatherPlus's `http.rs`). Range-reading single COG blocks without caching the whole tile is no longer needed for speed; keep it only if a cold first run turns out too slow.
- Pure-Rust TIFF/COG decoding only (no GDAL): the crate must build on `windows-x64`, `linux-x64` and `macos-arm64` in the Release workflow. Check the tiles' compression and predictor in M0 and pick the decoder accordingly.

### 2.3 Pyramid (`pyramid.rs`)

Built in memory per tile when first needed, float32:

| Level | Pooling   | Approx. pixel | Used for distances  |
| ----- | --------- | ------------- | ------------------- |
| L0    | –         | 30 m          | 0 – ~11 km          |
| L1    | max 3×3   | 90 m          | ~11 – ~34 km        |
| L2    | max 9×9   | 270 m         | ~34 – ~100 km       |
| L3    | max 27×27 | 810 m         | > 100 km, R_max map |

**Max pooling, not mean.** Averaging flattens distant crests and makes them disappear from the horizon. Max is slightly optimistic (a few metres at most at those distances), which is safe for detection.

Additionally, a mean-pooled L1 is used only for the shape classification (§6.3).

L1–L3 are derived from L0, so a tile used only for the far field still needs its L0 (from the disk cache after the first download). The COG's own overviews (if present) are mean-resampled and must not replace the max pyramid for ray casting; whether they are good enough for the R_max screen (§4.4, with a safety margin) is checked in M0.

### 2.4 Worldwide coverage

The plugin must work on any map, so these cases are handled from the start rather than as a later port:

- **High latitudes**: non-square pixels above 50° (§2.1); the pyramid pools in pixels, so the level-for-distance choice (§4.3) uses each tile's real longitude spacing.
- **Antimeridian**: rays and footprints that cross ±180° (Fiji, Chukotka, the Aleutians) wrap the longitude and read the tile on the other side; outlines crossing it are split for drawing.
- **Polar edge**: GLO-30 has no data beyond its coverage; treat it like ocean (no data = z 0) and flag it in `warn`.
- **Missing GLO-30 tiles**: GLO-90 fallback (§2.1).
- **Forests**: `auto` ground mode (§4.1).
- **Alpine valleys**: a location inside high relief must still report the mountains around it; the relief threshold is capped (§5.2).
- **Cities**: the DSM includes buildings, so a CBD skyline must not become `monolith`s. Features need a minimum footprint area (default 0.1 km²) and a footprint whose top is not a cluster of vertical-walled blocks (edge slope near 90° over most of the boundary); thresholds calibrated on city panos (§10).
- **Very large ranges** (Himalaya, Andes): footprints hit `A_max` (§6.2); check they come out as `ridge` / `escarpment`, not one giant blob, and that R_cap 150 km is enough for what is realistically visible.

---

## 3. Input / output

### Input (procedure → sidecar)

MMA hands `run(rows)` a chunk of locations `{ id, lat, lng, extra }`. The procedure drops rows without finite coordinates (`mma.fail`) and sends the sidecar:

```json
{
	"config": { "eyeHeight": 2.5, "groundMode": "auto", "names": false },
	"rows": [{ "id": 17, "lat": -25.3, "lng": 131.0 }]
}
```

`config` comes from `configure(cfg)` (enabled fields, provider settings). The sidecar sorts the chunk in Hilbert-curve order internally so the LRU stays warm; output order does not matter (replies carry `id`).

### Sidecar output (one JSON line per row)

```json
{
	"id": 17,
	"features": [
		{
			"id": "f_qgx4m2c",
			"type": "ridge",
			"az": [250, 110],
			"peakAz": 352,
			"dist": [9.4, 22.0],
			"peakDist": 14.1,
			"angle": 4.1,
			"rise": 1450,
			"summit": [39.86412, 39.52103],
			"name": "Munzur Dağları"
		}
	]
}
```

or `{ "id": 17, "error": "…" }`, plus `{ "warn": "…" }` / `{ "fatal": "…" }` lines that the procedure forwards to `mma.log`. Diagnostics go to stderr.

| Field      | Meaning                                                                                                         | Rounding   |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| `id`       | Feature id (§6.4)                                                                                               | –          |
| `type`     | §6.3                                                                                                            | –          |
| `az`       | Visible azimuth range [from, to], clockwise. Can wrap through 0                                                 | 1°         |
| `peakAz`   | Azimuth of the highest visible point (by angle)                                                                 | 1°         |
| `dist`     | km to nearest / farthest visible crest point                                                                    | 0.1 km     |
| `peakDist` | km to the point at `peakAz`                                                                                     | 0.1 km     |
| `angle`    | Degrees above horizontal at `peakAz` (curvature + refraction applied) = how big it looks                        | 0.1°       |
| `rise`     | m of crest above the eye at `peakAz`                                                                            | 10 m       |
| `summit`   | [lat, lng] of the refined summit (§6.1), the same for every location that sees it; used by the map overlay (§8) | 5 decimals |
| `name`     | optional, M2                                                                                                    | –          |

Sorted by `angle`, descending. Empty list = no feature (meaningful: "nothing sticks out").

### Location metadata (procedure → `patch.extra`)

The procedure (`src/procedure.ts`, tested with a mocked `mma`) flattens the feature list into filterable fields. Field definitions use the MMA 0.10 shape (`{ type, label, values, labels, comparison }`), all owned by the one `terrain` provider, each with an enrichment toggle via `registerEnrichFields`.

| Key                | Type                     | Content                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terrainFeatures`  | array (strings)          | Filter values, replacing the old tags: `ridge`, `ridge N` (8-point dir of `peakAz`), `ridge far` (near < 5 km, mid 5–20 km, far > 20 km), and the name if any. `none` when empty                                                                                                                                |
| `terrainCount`     | number                   | Number of features                                                                                                                                                                                                                                                                                              |
| `terrainMain`      | string (values declared) | Type of the feature with the largest `angle`, or `none`                                                                                                                                                                                                                                                         |
| `terrainMainDir`   | string (values declared) | 8-point direction of its `peakAz`                                                                                                                                                                                                                                                                               |
| `terrainMainAz`    | number, circular 360     | Its `peakAz`                                                                                                                                                                                                                                                                                                    |
| `terrainMainAngle` | number                   | Its `angle` (°)                                                                                                                                                                                                                                                                                                 |
| `terrainMainDist`  | number                   | Its `peakDist` (km)                                                                                                                                                                                                                                                                                             |
| `terrainMainRise`  | number                   | Its `rise` (m)                                                                                                                                                                                                                                                                                                  |
| `terrainMainName`  | string                   | Its name (M2, toggle off by default since it adds OSM requests)                                                                                                                                                                                                                                                 |
| `terrainDetail`    | array (objects)          | Per feature: `id`, this viewer's `type` (can differ from the stored one for escarpments, §8.1), the viewpoint data (`az`, `peakAz`, `dist`, `peakDist`, `angle`, `rise`) and `summit` (needed to rebuild a missing outline, §8.2). Type, name, outline live in `terrainOutlines` on the feature's owner location (§8.1). For the overlay, other plugins (e.g. Pointer) and inspection; not meant for filtering |

What the `test` probe plugin showed in MMA 0.10.x (2026-11-24):

- Every value round-trips through MMA and its JSON export unchanged: strings, numbers, booleans, arrays of strings and numbers, empty arrays, objects and arrays of objects. Keys without a field def are kept too (MMA registers them as unlabelled `string` fields).
- Array fields filter with: contains / does not contain, length = / != / > / < / >= / <= / between, has / does not have. So `terrainFeatures contains "monolith"` and `terrainFeatures has` both work. An array of objects gets the same operators, so `terrainDetail length >= 2` filters by feature count; `terrainCount` stays only as a convenience for users who leave `terrainDetail` off.
- A field declared `boolean` or `enum` was stored as `string` in the map's field list (declared values kept). Moon's enums, declared the same way, stayed `enum`, so the cause is unknown. Until it is, `terrainMain` and `terrainMainDir` are declared as enums but the plan treats them as strings with declared values; nothing depends on enum-specific behaviour.

Only enabled fields are written. A re-run overwrites these keys and leaves every other `extra` key untouched. A row the sidecar did not answer is failed, never left looking enriched.

| `terrainOutlines`  | array (objects)          | Written by the sync (§8.2), not by enrichment, and only on owner locations: one entry per feature this location owns (id, type, summit, size, name, encoded outline). No enrichment toggle; not meant for filtering |

Locations reference features by their stable id (§6.4). What belongs to the feature itself rather than to one viewpoint (outline, type, size, name) is stored once, on the feature's owner location (§8.1), not repeated on every location.

---

## 4. Geometry and ray casting (`polar.rs`)

### 4.1 Eye height

`z_eye = z_ground + 2.5 m` (camera height, provider config).

`z_ground` mode, provider config:

- `auto` (default): `min3x3` when the 3×3 L0 neighbourhood spans more than ~5 m (a canopy or building edge next to the road), otherwise `bilinear`. Worldwide, many panos are on forest roads, so this can't be a manual per-map choice.
- `bilinear`
- `min3x3`: minimum of the 3×3 L0 neighbourhood, for forested areas. The DSM puts the road pixel at canopy height, so the eye would see over the trees. The min finds the road gap, and the surrounding canopy then blocks the view, which is closer to reality.

### 4.2 Curvature + refraction

`drop(d) = d² · (1 − k) / (2R)`, with R = 6 371 000 m and k = 0.13 → `c = 6.83e-8 m⁻¹`.
`angle(d) = atan((z(d) − drop(d) − z_eye) / d)`

### 4.3 Rays

- 720 azimuths (0.5° step). Sample points via the spherical "destination point" formula, then bilinear sampling of the geographic raster. No reprojection.
- Distance schedule:
    - 0 – 5 km: fixed 30 m step on L0 (~167 samples). This is the near field.
    - 5 km – `R_max`: geometric, `d_{i+1} = d_i · (1 + α)`, α = 0.008 (~440 samples to 150 km). Level = the coarsest level whose pixel ≤ the current step.
- Plain Rust, rays and rows parallel with `rayon`.

### 4.4 Adaptive R_max (`rmax.rs`)

A feature of rise h (above the eye) is only worth finding while it still subtends ≥ θ_min:
`h − c·d² ≥ d·tan θ_min` → `d_needed(h) = (−tanθ + sqrt(tan²θ + 4ch)) / (2c)`

At θ_min = 0.5°: h = 350 m → ~32 km; h = 2000 m → ~119 km.

Per row: for distance bins r = 5, 10, 20, 40, 80, 150 km, take the max elevation in each annulus from L3 (computed on demand from the tiles in range and memoised per tile in the process). R_max = the largest bin edge whose annulus max satisfies `d_needed(max − z_eye) ≥ inner edge`. Capped at R_cap = 150 km (haze), configurable.

**The point:** panos on a flat plain with nothing tall in range get R_max = 5 km. They only get the near field, and the sidecar never fetches the far tiles for them.

### 4.5 Per-ray result (in memory only)

For each azimuth:

- `hAngle`, `hDist`, `hZ`, `hLat`, `hLon`: the top-horizon point (argmax of angle)
- `crests`: the visible crests along the ray, for layered-ridge / canyon work (M3). A visible crest = a local max of angle that is ≥ the running max at that distance and is followed by an angle drop ≥ 0.2°. Capped at 4 per ray.

Plus per row: `z_eye`, `R_max`, `reliefAmp` (§5.2).

This is dropped once the row's features are computed. Nothing is stored; a later `terrainType` would recompute it.

### 4.6 Debug: `horizon` subcommand (`svg.rs`) – needed for M0

`mma-terrain horizon --lat … --lng … [--out file.svg]` casts one location and writes an SVG: horizon angle vs azimuth (0–360°), with the baseline, detected segments coloured by feature, and the distance as a second line. You compare it against the real pano. This is the main validation tool; it runs outside MMA (MMA has no plugin devtools).

Later, optionally: a sidebar that shows the same profile for the open pano. Only if a sidecar call from the UI side is available in MMA 0.10.x (`sidecarRequest` is marked unstable; check before relying on it).

---

## 5. Segment extraction, per row (`segments.rs`)

### 5.1 Candidate azimuths

An azimuth is a candidate when all three hold:

1. `hAngle ≥ θ_min` (default 0.5°)
2. `hZ − z_eye ≥ rise_min` (§5.2)
3. `hDist ≥ d_min` (default 300 m). This excludes the embankment / cutting next to the road.

### 5.2 Local-relief normalisation (`relief.rs`)

In hilly country, every 80 m hill would pass a fixed rise threshold. So:

- `reliefAmp` = p95 − p5 of (L0 smoothed with σ = 60 m, minus a fitted plane) within 1.5 km of the pano. The plane fit removes regional tilt, the smoothing removes pixel noise.
- `rise_min = max(50 m, 3 · reliefAmp)` (both in `config.rs`)

On the flat outback (amplitude ~2 m) rise_min = 50 m, so Uluru passes easily. In rolling hills (30 m) it's 90 m, so the hills themselves stop being "features".

Cap: `rise_min ≤ 300 m` (configurable). Without it, a pano on an alpine valley floor (amplitude within 1.5 km easily 500 m+) would get rise_min ≥ 1500 m and lose the very mountains that define the view. With the cap, the valley walls still count as ridges.

### 5.3 Grouping into segments

- Contiguous candidate azimuths (circular; the 359.5 → 0 wrap is handled) form a run.
- A run is split where the horizon jumps to a different object: `|Δ hDist| / min(hDist) > 0.3` between neighbouring azimuths.
- Segments narrower than `w_min = 1°` are dropped.

Each segment keeps `az_from, az_to, peakAz, angle, rise, dist_min, dist_max, peakDist`, plus its crest points `(lat, lon, z)` at 0.5° steps, in memory for §6.

---

## 6. Features (`footprint.rs`, `classify.rs`)

The standalone design built a regional catalogue from all panos that see a feature. Without a database, and with MMA handing the sidecar one chunk at a time, **a feature's footprint, type and id must depend on the DEM alone**, not on which locations see it or how they are batched. Then two locations in different chunks or different runs that see the same mountain get the same result.

### 6.1 Feature footprint

From a segment's crest points:

- `z_crest`: the refined summit = max L0 within 200 m of the highest crest point, then hill-climbed on L0 to the local max. The summit, not the viewer, anchors everything below.
- `z_base`: p10 elevation in a ring around the summit (inner radius scaled to the rise, e.g. 1–5 km; calibrated). It no longer uses the viewers' eye elevations.
- Footprint level `L = z_base + 0.3 · (z_crest − z_base)` (configurable fraction)
- Footprint = 8-connected component, on mean-pooled L1, of `{z ≥ L}` that contains the summit.

Segments of one row whose crest points fall in the same footprint belong to the same feature (§7).

Footprints are memoised in the resident process, keyed by the summit cell, so a mountain seen by thousands of locations is flood-filled once per session.

### 6.2 Size guard

If the component exceeds `A_max` (default 2000 km²), stop the flood at `A_max` and mark it `open`. This is a plateau / large highland seen from below and a candidate for `escarpment`. (There is no "region edge" any more; the flood reads whatever tiles it needs, bounded by `A_max`.)

### 6.3 Shape metrics → type

Metrics on the footprint M:

- `H = z_crest − z_base` (rise)
- `A` (area), PCA on pixel coordinates → `e = sqrt(λ1/λ2)` (elongation), major axis
- `topFrac` = (area of `z ≥ z_crest − 0.1H`) / A
- `edgeSlope` = p90 slope on the boundary ring of M (L0)
- `surroundAmp` = reliefAmp-style amplitude of a 1–5 km ring outside M
- `behindHigh` = sampling along the major-axis normal on the side facing away from the viewer past the crest, the terrain stays ≥ `z_crest − 0.2H` for ≥ 5 km (true / false). This one depends on the viewing side, so it is evaluated per row; it only affects the `escarpment` decision.

Rules, applied in order (all thresholds in `config.rs`, calibrated on the golden set):

| Order | Type         | Condition                                                    |
| ----- | ------------ | ------------------------------------------------------------ |
| 1     | `escarpment` | `open` or `behindHigh`                                       |
| 2     | `mesa`       | `topFrac ≥ 0.3` and `edgeSlope ≥ 15°`                        |
| 3     | `ridge`      | `e ≥ 3`                                                      |
| 4     | `monolith`   | `edgeSlope ≥ 20°` and `surroundAmp ≤ 0.1 H` and `A ≤ 20 km²` |
| 5     | `peak`       | everything else                                              |

Multiple summits: if a footprint contains ≥ 2 summits each with prominence ≥ 0.3 H (watershed on −DEM from the summit markers), it is split into separate features **only if** `e < 3`. A ridge with several tops stays one ridge. Example: Kata Tjuta stays one feature unless the prominence test says otherwise. Revisit after the golden-set check.

### 6.4 Feature id

`id = "f_" + geohash7(summit_lat, summit_lon)` of the refined summit (§6.1). Because the summit comes from the DEM, the id is the same whichever location, chunk or run found it, and stays stable across sidecar versions as long as the summit refinement doesn't change. The refinement is therefore versioned (`idVersion` in `config.rs`); changing it is a breaking change, because existing maps would then carry two ids (and two blobs) for the same feature until they are re-enriched. Two features in one row's list with the same geohash get `_2` appended (only within that row; there is no global registry to resolve collisions against).

### 6.5 Names (M2, `names.rs`)

Only when `terrainMainName` (or names in `terrainFeatures`) is enabled. OSM `natural=peak|volcano|ridge|cliff|rock|stone` from an Overpass query over the footprint bbox, memoised per feature id in the process and rate-limited. Take the highest named peak inside the footprint, or a named ridge line intersecting it. A failed lookup leaves the name out; it never fails the row.

---

## 7. Per-row linking (`link.rs`)

For each row, each segment → the feature whose footprint contains its crest points. If one feature has several segments in the same row (e.g. a ridge interrupted by a nearer hill), merge them: `az` becomes the union span (if the gap is < 10°, otherwise a list of spans), and the rest are min/max over the segments. Then the row's reply line is printed (§3).

The procedure maps the reply to `patch.extra` (§3) and calls `mma.progress(1)`; rows with `error` or no reply get `mma.fail(id)`.

---

## 8. Feature outlines and map overlay (`src/index.tsx`, `src/owners.ts`, `src/overlay.ts`)

Features are drawn as **blobs**: each feature's outline (its footprint, §6.1) as a filled polygon on the map, coloured by type, drawn once per feature however many locations see it. Filter dropdowns don't help here (MMA offers none for declared values), so this is how a user sees which mountains their map covers.

### 8.1 Where outlines live: owner locations

The probes (§8.5) showed that the only plugin-written data surviving export → import is location metadata: map `extra` keeps only `fields`, and `mapStorage` is not exported. Storing the outline on every location that sees a feature would add ~50–600 MB to a 250k-location map; so each feature's outline is stored **once, on one "owner" location** that sees it, and kept there by a self-healing sync (§8.2).

- **Owner of a feature** = a location whose `terrainDetail` lists that feature id. Rule: keep the current carrier while it still sees the feature; otherwise (no carrier, or the carrier no longer sees it) pick the viewer **nearest to the summit**, ties broken by lowest location id. Keeping the current carrier avoids moving outlines every time a nearer viewer is added.
- **Field `terrainOutlines`** (array of objects) on the owner, one entry per feature it owns (a location can own several):

```json
"terrainOutlines": [
	{
		"v": 1,
		"id": "f_qgx4m2c",
		"type": "monolith",
		"summit": [-25.34449, 131.03688],
		"zCrest": 863, "rise": 340, "areaKm2": 3.3,
		"name": "Uluru",
		"outline": "nvqyCq}kcX…"
	}
]
```

- `outline`: one ring, simplified (Douglas–Peucker, ~50 m tolerance, at most ~64 vertices), stored as an encoded polyline string (Google polyline format, precision 1e5), ~0.1–0.3 KB per feature. Rings crossing ±180° are split for drawing (§2.4).
- The stored `type` is the viewpoint-free one (rules of §6.3 without `behindHigh`, plus `open`). `behindHigh` depends on the viewing side, so a viewer's own type (which can be `escarpment` where the stored type is `ridge`) goes in that viewer's `terrainDetail` and feeds its filter fields; the overlay colours by the stored type.
- Feature-intrinsic data (type, summit, size, name) lives here; every viewer's `terrainDetail` keeps the id, `summit` and its own viewpoint data (`az`, `peakAz`, `dist`, `peakDist`, `angle`, `rise`), and the flattened filter fields of §3 stay as they are. The summit on every viewer is what lets any viewer rebuild a lost outline.
- Size: one entry per feature, independent of how many locations see it (a few thousand features ≈ a few MB).
- The field gets a clear label ("Terrain feature outlines"), no enrichment toggle (it is written by the sync, not by the procedure), and is not meant for filtering.
- Enrichment never writes `terrainOutlines`, and the sync never writes the §3 fields, so neither overwrites the other.
- `MMA.mapStorage("terrain")` may hold a local index (feature id → owner location id) so the overlay starts fast; it is a cache only, rebuilt from the locations whenever it is missing or stale, and never the record.

### 8.2 Self-healing sync

The sync makes the map consistent again after anything that can break ownership: enrichment runs, deleted or edited locations, imports, merges of maps, undo/redo. It runs:

- debounced (~2 s) after `store:change` events that add, remove or update locations (enrichment fires them on the current MMA, §8.5);
- when the overlay is switched on;
- from the "Sync features" button in the sidebar (also shows the counts below).

How a new location finds "its" feature: it doesn't. Enrichment names each feature by its DEM-derived id (§6.4), the same id every other viewer got, and writes only `terrainDetail` on that location. The sync then joins on the id: if some location already carries that id's outline, the new viewer adds nothing; if none does, the outline is computed and given to the nearest viewer.

**Incremental vs full sync.** A full sync reads every location with `terrainDetail` or `terrainOutlines`, which is too heavy to repeat after every small edit on a 250k-location map. So:

- `mapStorage("terrain")` keeps a local index: feature id → owner location id, plus the set of known feature ids.
- After a `store:change`, the sync checks only the feature ids referenced by the changed and removed locations (their old and new `terrainDetail` / `terrainOutlines`), looks up their owners in the index and reads just those locations.
- A full sync runs from the button, when the overlay is switched on, and whenever the index is missing, stale (another device, an import, a different plugin version) or contradicted by what is read. Being a cache, the index is never trusted over the locations.

Steps of a (full or incremental) sync (the planning part is pure and unit-tested in `src/owners.ts`; `src/index.tsx` only reads, calls the sidecar and writes):

1. **Read** `id, lat, lng, terrainDetail, terrainOutlines` for all locations that have either field (`MMA.Query.read` / `fetchColumns`).
2. **Index**: for each feature id, its viewers (with summit) and its carriers (locations holding an entry in `terrainOutlines`).
3. **Plan** per feature id:
   - one carrier that still sees it → nothing to do;
   - carrier(s) that no longer see it, or several carriers → **move**: copy the entry to the owner (current carrier if still a viewer, else nearest viewer) and remove it from the others; no recomputation needed;
   - no carrier at all → **compute**: queue `{id, summit}` for the sidecar;
   - entry malformed or from an older `v` → **compute** and replace.
   And per carrier entry whose id no location sees any more → **drop** (orphan).
4. **Compute** queued outlines with the sidecar command `outlines` (input `[{id, summit}]`, one JSON line per feature `{id, type, summit, zCrest, rise, areaKm2, name?, outline}` or `{id, error}`), called through `MMA.sidecar.request("terrain", "outlines", …)`. The footprint depends only on the summit and the DEM (§6), so any viewer's summit rebuilds the same outline; after an enrichment run the resident sidecar still has the footprints memoised, so this is fast.
5. **Write** all moves, computed entries and drops as **one** location edit (`MMA.Edit.locations` / `MMA.Edit.work`, one undoable step labelled "Terrain: sync outlines"), touching only `terrainOutlines`.
6. **Converge**: the sync's own write fires `store:change`; the next run finds nothing to do (the plan is idempotent), and the sync ignores changes it caused itself (it remembers its last write) so it can't loop.

Failure handling: a feature whose outline can't be computed (sidecar missing, offline, error) is skipped and counted ("3 outlines missing"), not retried in a loop; the next sync or the button retries it. The overlay draws whatever outlines exist. If the plugin is installed without its sidecar (or the sidecar fails), everything already stored still works; only missing outlines stay missing.

What this guarantees: an outline is lost only when **every** location that sees the feature is gone, and then the feature itself is gone from the map. Deleting an owner, re-enriching it (so it no longer sees the feature), merging maps that both carry the feature, or importing into another MMA all heal on the next sync, without the sidecar except when no copy survived anywhere.

On another MMA instance with the imported map, step 4 normally never runs: the outlines arrived with the locations, and the overlay draws from them without the sidecar or any download.

### 8.3 Drawing

Same pattern as the Sun Position plugin (ccmdi/mma `plugins/sunPosition`):

- `waitForMapHost()` → `host.createDeckOverlay()`; layers from `@deck.gl/layers` bundled into `index.js`.
- Data: the `terrainOutlines` entries (via the `mapStorage` index when fresh, else a read of the owner locations), plus `terrainDetail` of the chosen locations (`all(selectorForPick(source), has("terrainDetail"))`) to know which feature ids they see and how many. Reload debounced on `store:change`, and on `selection:change` when the source is the selection.
- Settings with `pluginSetting("terrain", …)`; sidebar with `Sidebar`, `Section`, `SwitchRow`, `Field`, `SelectorPicker`, `ColorPicker`.
- Turning the overlay off finalizes it and unsubscribes everything. If the map host or overlay is unavailable, or no outlines exist yet, nothing is drawn and nothing fails.

| Layer   | deck.gl layer      | Draws                                                                                        | Default |
| ------- | ------------------ | -------------------------------------------------------------------------------------------- | ------- |
| Blobs   | `PolygonLayer`     | each feature's outline, filled, coloured by type; only features seen by the chosen locations | on      |
| Labels  | `TextLayer`        | name (M2) or type at the summit                                                              | off     |
| Summits | `ScatterplotLayer` | a dot per feature at low zoom, where blobs are too small to see                              | on      |

**Plugin menu entry and sidebar.** The plugin passes `sidebar: TerrainSidebar` to `registerPlugin` (as Sun Position does), which gives it its own item in MMA's plugin menu; the item opens the sidebar. The sidebar's first control is the **"Show features on map"** switch, stored with `pluginSetting("terrain", "showFeatures", false)` so the choice survives restarts and the overlay comes back on activation when it was on. Turning it off removes the overlay completely. The rest of the sidebar: layer switches, locations source (all / selection / …), which types to show and a colour per type, fill opacity, the "Sync features" button with the last sync's counts (features, outlines moved, computed, dropped, missing). Later, if useful: clicking a blob selects every location that sees it.

### 8.4 Code split

- `src/owners.ts`: pure sync planning (parse `terrainDetail` and `terrainOutlines` defensively, they are user-editable; index viewers and carriers; owner rule; plan of moves, computes and drops; polyline encode/decode). Unit-tested.
- `src/overlay.ts`: pure layer data (flat polygon buffers, antimeridian split, per-type colours, filtering by type and by ids in use). Unit-tested.
- `src/index.tsx`: wires provider, map host, settings, sidebar, the sync triggers, the sidecar call and the location edit.

### 8.5 Platform checks (probe results)

Checked with the throwaway `plugins/test` probe plugin (its sidebar "Test probes"; its README says how). Results go here, dated.

**1. Where the catalogue is stored once per map, so it travels with an exported JSON.** Two candidates, in order of preference:

| Candidate | API | Why | Must show |
| --- | --- | --- | --- |
| a. Plugin map storage | `MMA.mapStorage("terrain").set("catalogue", …)` / `.get(…)` | Made for exactly this: per-plugin data kept with the map (map settings `pluginData`, as opposed to `localPluginData`, which stays on one device). One key, no risk to the map's own metadata. | written and read back; present in the exported JSON; present after importing that JSON as a new map / into another MMA |
| b. Map `extra` | `MMA.Edit.meta({ extra: { …, terrain } })` | Sits next to `fields` and `tags` in the export. But the typings list only `fields` in map `extra`, the patch may replace the whole `extra`, and there is no API to read map `extra` back. | present in the export; `fields` and `tags` intact |

If (a) passes, §8.1 uses it (the JSON layout shown in §8.1 then lives under the plugin's map storage instead of `extra.terrain`). If only (b) passes, use (b) and always write the full merged `extra`. If neither does, fall back to storing each outline on exactly one location that sees the feature (a `terrainOutline` field on an "owner" location), still exported with the map; the overlay collects them. That owner is fragile (deleting it loses the outline until the next sync), so it is the last resort.

**2. The sidebar asking the sidecar for outlines (§8.2 step 3).** Two candidates:

| Candidate | API | Must show |
| --- | --- | --- |
| a. Direct | `MMA.sidecar.request("terrain", "outlines", payload, { onLine })` | lines come back from the sidecar |
| b. Via the procedure | `MMA.Procedure.query(spec, input)` calling a `query` export that uses `mma.sidecar` | the query returns the sidecar's lines (not "unavailable in queries") |

If neither works, outlines can't be computed on demand from the UI; they would have to come out of the enrichment run itself (the procedure emitting them on an owner location, as in the fallback above).

**3. Noticing that an enrichment run wrote results, to start the sync without a button.** Watch the events during a run: `store:change` (with the number of updated locations), `jobs:changed`, `bulkruns:changed`. If `store:change` reports the updated locations, the sync is driven by it (debounced: new feature ids in updated rows that the catalogue lacks → sync those). If nothing usable fires, the "Sync features" button plus an automatic sync when the overlay is switched on are the triggers.

Also listed by the probe: which of `MMA.mapStorage`, `Edit.meta`, `sidecar.request`, `Procedure.query`, `Provider.run`, `on`, `waitForMapHost`, `fetchColumns` exist on the running MMA.

**Results, first run (MMA 0.10.8, 2026-11-24):**

- Present: `MMA.sidecar.request`, `MMA.on`, `MMA.waitForMapHost`, `MMA.fetchColumns`. Missing: `MMA.mapStorage`, `MMA.Edit.meta`, `MMA.Procedure.query`, `MMA.Provider.run`. So 1a, 1b and 2b are out.
- 2a: `sidecar.request` starts the sidecar, but it exited with code 1 and no output; the payload format the host passes is not yet known (second run captures stderr and tries the payload as a value and as JSON text).
- 3: during an enrichment run `jobs:changed` and `bulkruns:changed` fire many times; no `store:change` was seen (the log may have dropped it; the second run counts the frequent events separately).
- Still to check (second run): the low-level commands behind `Edit.meta`, i.e. `MMA.cmd.storeListMaps` (read the open map's `extra`) and `MMA.cmd.storeUpdateMapMeta` (write it back merged). If they exist and the key survives export and import, they replace 1b.

**Results, second run:**

- `MMA.cmd.storeListMaps`, `MMA.cmd.storeUpdateMapMeta` and `MMA.setUserFieldDefs` exist. `storeListMaps` reads the open map's metadata (map id from `MMA.Store.get().mapId`): `extra` held only `fields`, `settings.pluginData` was null.
- `storeUpdateMapMeta` with a partial patch `{ id, extra }` threw (`Cannot read properties of undefined (reading 'scoreBounds')`): on 0.10.8 it expects the whole metadata object. Third run sends the full object as read with only `extra` changed.
- 2a: the sidecar received an empty stdin from `sidecar.request` (`EOF while parsing at line 1 column 0`), whether the payload was a value or JSON text. Third run logs the sidecar's arguments and reads `--input <file>` when given (weatherPlus's sidecar has that option).
- 3: with the frequent events counted, an enrichment run produced 25 `jobs:changed` and 25 `bulkruns:changed` and **no `store:change`**. So the sync can't be driven by `store:change`; "a run finished" = `bulkruns:changed` quiet for a couple of seconds, then rescan `terrainDetail` with `fetchColumns` for ids the catalogue lacks. Plus the button and the sync when the overlay is switched on.

**Results, third run:**

- **2a passes: the UI can call the sidecar.** `MMA.sidecar.request("test", "run", payload, { onLine, onLog })` returned the sidecar's line. The host starts the binary as `<exe> run --input <temp file> --model-dir <plugin>\sidecar\models --data-dir <plugin>\data`: the **command is the first argument and the payload arrives in the `--input` file, not on stdin**. Through the procedure (`mma.sidecar` during enrichment) the same binary got the rows on stdin (the enrichment wrote `example` values). So the Terrain sidecar takes the command as its first argument and reads `--input <file>` when given, else stdin; `--data-dir` is the place for the tile cache (§2.2).
- Confirmed: enrichment writes values but fires no `store:change` (28 `jobs:changed`, 28 `bulkruns:changed`).
- `storeUpdateMapMeta` still threw on `scoreBounds` with the whole object from `storeListMaps`; the fourth run adds `scoreBounds` from `MMA.Store.get().map`.
- The export confirms map `extra.fields` keeps every field definition (including ones nothing declares any more), and `MMA.setUserFieldDefs` exists. The fourth run tests whether a field definition can carry the catalogue as an extra property through save and export: a second candidate for 1b if `storeUpdateMapMeta` stays broken.

**Results, fourth run:**

- `setUserFieldDefs` saves the field definition but **drops unknown properties**. `values` and `labels` are kept (the export shows `labels` as a value → text map, e.g. `cameraType`), so the fifth run puts the catalogue in `labels` (feature id → that feature's JSON) and checks it comes back intact.
- `storeUpdateMapMeta` threw `reading 'scoreBounds'` of undefined even with `scoreBounds: "auto"` in the object, which points at a different call signature on 0.10.8. The fifth run tries `(id, {extra})`, `(id, full)`, `({id, patch})` and `(full)` and logs which is accepted.

**Results, fifth run (conclusive for question 1):**

- `MMA.cmd.storeUpdateMapMeta(id, { extra })` is the accepted call shape, but the write keeps only `extra.fields`: `terrainProbe` was absent right after the write and in the export. Map `extra` can't hold plugin data on 0.10.8.
- `setUserFieldDefs` with the catalogue in `labels`: read back intact immediately, but the exported map has the field with `values: null, labels: null`. Stripped on save.
- **Conclusion: on MMA 0.10.8 a plugin has no map-level store that survives save and export.** The only plugin-written data that travels with an exported map is location metadata (`extra` on each location, which round-trips any JSON, §3). §8.1 has to keep outlines on locations (decision pending).

**Results, sixth run (user updated MMA to the current release, 2026-11-24; exact version to be confirmed):**

- All probed APIs exist: `mapStorage`, `Edit.meta`, `sidecar.request`, `Procedure.query`, `Provider.run`, `on`, `waitForMapHost`, `fetchColumns`, `cmd.storeListMaps`, `cmd.storeUpdateMapMeta`, `setUserFieldDefs`.
- 1a passes: `MMA.mapStorage("test").set("catalogue", …)` and `.get` round-trip the catalogue; `storeListMaps` shows it under the map's `settings.pluginData.test.catalogue`. `map-storage:changed` and `map:saved` fire. **Still to check: whether `settings.pluginData` is in an exported JSON and survives import** (the previous export format had only `name`, `customCoordinates`, `extra`).
- 1b fails on this version too: `Edit.meta` resolves but map `extra` still keeps only `fields`.
- Field definitions now use the newer shape (`values: [{ value, label }]`, plus `interned`, `clearable`); the old `labels` carrier is rejected.
- 2a and 2b pass: `sidecar.request` returns the sidecar's lines, and `Procedure.query` can call `mma.sidecar` inside a `query` export (`{"ok":true,…,"lines":["{\"example\":30.0,\"id\":1}"]}`).
- 3 passes: `store:change` fires during enrichment with the updated locations (`updated 42`), so the sync can be driven by it (debounced).
- **Export check: `mapStorage` does not travel.** The exported JSON after writing the catalogue has no `catalogue` and no `pluginData`; the export holds only `name`, `customCoordinates` (with each location's `extra`) and map `extra` (`tags`, `fields`). So on this version too, the only plugin-written data that survives export → import is location metadata. `mapStorage` is usable as a local cache, not as the record.
- Open decision: Terrain targets this version (raising its `minAppVersion` and using the new field-definition shape) while the repo rules still say 0.10.x for every plugin; either Terrain is an explicit exception or the repo moves.
- **Not yet probed, needed by the sync (§8.2 step 5):** the UI writing `extra` fields on chosen locations (`MMA.Edit.locations` or `MMA.Edit.work`) as one undoable step, that the written object survives save and export, and that the sync can tell its own `store:change` apart. Probe before M1b.

---

## 9. Plugin structure

```text
plugins/terrain/
  manifest.json            sidecar mma-terrain, serve: ["run", "outlines"]; versions kept in step with sidecar/Cargo.toml
  src/index.tsx            field defs (MMA 0.10 shape), registerEnrichFields, provider `terrain`
                           (chunk batch, provider config: eye height, ground mode, θ_min); registerPlugin with
                           sidebar (own plugin menu item, "Show features on map" switch) and the overlay layers (§8)
  src/owners.ts            pure sync planning: owner rule, moves / computes / drops, polyline codec (§8.1, §8.2)
  src/overlay.ts           pure blob layer data (§8.3)
  src/procedure.ts         configure(cfg), run(rows): builds the payload, calls mma.sidecar("terrain", "run", …),
                           flattens features into extra fields, fails bad/unanswered rows
  test/procedure.test.mjs  mocked mma + sidecar replies: field flattening, dir8/band, empty list, failures
  test/owners.test.mjs     sync plans: deleted owner, owner no longer a viewer, duplicate carriers after a map merge,
                           orphans, malformed / old-version entries, no carrier → compute, idempotence (second plan empty)
  test/overlay.test.mjs    polygon buffers, type filter, only features in use
  sidecar/                 Rust crate mma-terrain
    src/main.rs              CLI: run and outlines (resident; command as first argument, payload from --input <file> or stdin, §0),
                             horizon, check, calibrate; ignores other host args
    src/config.rs            all thresholds and defaults
    src/http.rs              downloads
    src/cache.rs             disk tile cache under <data_dir>/terrain-cache (size cap, LRU eviction, .part + rename)
    src/dem.rs               tile index, COG decode, in-memory LRU
    src/pyramid.rs           max/mean pooling
    src/rmax.rs, polar.rs, relief.rs, segments.rs, footprint.rs, classify.rs, link.rs, names.rs, svg.rs
    tests/ or in-module tests  synthetic DEMs (§10), offline
    golden.json, labels.json   validation inputs converted from validation/ (repo files, not runtime data)
  validation/              LABELLING.md (the tagging guide) and the user's MMA exports: m0.json, golden-map.json,
                           labels-map.json (§10)
```

The template's `src/index.ts` becomes `index.tsx` (the overlay sidebar is JSX). Its `example` field is replaced by the fields in §3 in `index.tsx`, `procedure.ts`, `main.rs` and the test together. `AGENTS.md` and `README.md` drop their TODOs once M1 lands.

### Cost

Worst case per row: 720 rays × ≤ ~600 samples. Most flat-country locations get R_max = 5 km, so in practice it's far less; the first chunk in an area is dominated by downloads, later ones by the near field. Profile in M0. If casting is the bottleneck, share the far field between rows in the same 200 m cell within a chunk (far field from the cell centre, near field per row, horizon = per-azimuth max). Azimuth error at 5 km ≤ ~1.6°. Choose the chunk size (`batch.size`) so progress stays visible; start at 200.

---

## 10. Validation

### Unit tests (offline, `just test terrain`)

- Sidecar: synthetic DEMs (cone, elongated ridge, flat-topped mesa, plateau edge, flat plain, sea edge) exercise ray casting, curvature, R_max, segments, footprints, classification and id stability (same feature from two viewpoints → same id).
- Procedure: mocked `mma` and canned sidecar lines.

### Validation data (prepared by the user)

All are MMA map exports (JSON) in `plugins/terrain/validation/`; small converters turn them into the files the sidecar reads.

| File | Contents | Needed for |
| --- | --- | --- |
| `m0.json` | ~20 panos from varied regions: desert, alpine valley, forest, city, high latitude, coast, near the antimeridian. Any tags | M0 |
| `golden-map.json` | the golden cases below: one `golden:<case>` tag plus `tf:` tags per location | M1 → `golden.json` |
| `labels-map.json` | the labelled set below: `tf:` tags only | M1 → `labels.json` |

Tag scheme (both maps): `tf:<type> <dir>`, one tag per visible feature, `<dir>` the 8-point direction (N … NW) of its highest visible point. Types: `monolith`, `mesa`, `ridge`, `peak`, `escarpment` (M1); `valley`, `canyon` (M3, seen from above only); `sea`, `lake` (M4). `tf:none` when nothing at all is tagged; `tf:skip` when the pano can't be judged (fog, night, blocked view). Not tagged: road cuttings and embankments, buildings, trees, gentle rolling bumps, anything hidden behind a nearer skyline. A valley the pano is in is tagged as ridges on both sides. A cluster that reads as one mass (Kata Tjuta) gets one tag. No name tags: M2 is checked against the named golden cases. The full guide the labeller follows, and the converters must parse, is `validation/LABELLING.md`.

### Golden set (`mma-terrain check`, needs network, must pass before a release)

`golden.json` holds locations and expectations; `check` runs them through the same code path as `run`. The locations come from an MMA map where each one carries a `golden:<case>` tag plus `tf:` tags for what is actually visible (same scheme as the labelled set); the `tf:` tags are the expectation, the table below is what they should roughly say.

| Case (tag)                                                                | Expectation                                                                  |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Around Uluru (`golden:uluru`)                                             | `monolith`, correct `peakAz`; absent where nearby dunes hide it               |
| Lone feature approached across open ground (`golden:distance`)            | present from where the pano first shows it, absent beyond (range, curvature, §4.3) |
| Kata Tjuta area (`golden:kata-tjuta`)                                     | Kata Tjuta present as `peak` (or split), on the right bearing                |
| Erzincan city (`golden:erzincan`)                                         | two `ridge` features, roughly N and S                                        |
| Malinao, Albay (`golden:malinao`)                                         | `peak` with the right bearing (Mt. Malinao)                                  |
| Alpine valley floor (`golden:alpine`)                                     | `ridge`s on both sides, not an empty list (rise_min cap, §5.2)               |
| Cape Town → Table Mountain (`golden:table`)                               | `mesa`                                                                       |
| Monument Valley (`golden:buttes`)                                         | `mesa` / `monolith` buttes on the right bearings                             |
| Distant big range, e.g. Andes or Himalaya from the plain (`golden:range`) | `ridge`, `far`                                                               |
| Plateau edge from below (`golden:scarp`)                                  | `escarpment`                                                                 |
| Nullarbor / Eyre Hwy (`golden:flat`)                                      | empty list                                                                   |
| WA wheatbelt or similar rolling farmland (`golden:rolling`)               | empty list (hills absorbed by rise_min)                                      |
| Flat forest road, e.g. Finland (`golden:forest`)                          | empty list, no canopy artefacts (§4.1)                                       |
| City centre with tall buildings (`golden:city`)                           | empty list, buildings are not features (§2.4)                                |
| High latitude, e.g. Norway or Iceland (`golden:north`)                    | correct features despite non-square pixels                                   |
| Near the antimeridian, e.g. Fiji (`golden:antimeridian`)                  | no gap or wrong bearing across ±180°                                         |
| Coastal pano (`golden:coast`)                                             | no false feature from the sea (no-data = 0 m)                                |

### Labelled set (`mma-terrain calibrate`)

About 250 panos from around the world in `labels.json`: ~100 random locations from worldwide coverage (mostly "nothing", needed to measure false alarms) and ~150 chosen across terrain kinds (deserts, mountain ranges, alpine valleys, rolling farmland, forests, cities, coasts, high latitudes, volcanic islands), no region more than ~15 %. Labelled by hand in MMA with `tf:<type> <dir>` tags (plus `tf:none` / `tf:skip`), exported and converted. The labels also record the later types (`valley`, `canyon`, `sea`, `lake`) so the panos don't have to be revisited for M3/M4; M1 scoring ignores them (a pano tagged only `tf:sea W` counts as "no M1 feature"), and `tf:none` is used only when nothing at all is tagged: a list of (type, approximate direction) for each notable feature visible. Matching = same direction within 20°. Targets: precision ≥ 0.9, recall ≥ 0.85 on features with `angle ≥ 1°`. `calibrate` grid-searches θ_min, the rise_min factor and the type thresholds and prints the scores; the chosen values go into `config.rs`.

### In MMA

After `just sync terrain`: enrich a small map, check the fields and filters (`terrainFeatures` contains `monolith`, `terrainMainDir` = NE, …) and `mma.log` output. Turn the overlay on (the sync runs by itself after enrichment) and check that Uluru, Kata Tjuta, the Erzincan ridges, Mt. Malinao and Table Mountain appear as blobs of the right shape and type, and that a city map shows none. Self-healing: delete the owner location of Uluru's outline and check the blob is still there after the next sync (the outline moved to another viewer, or was recomputed); undo the delete and check the duplicate is resolved; merge two maps that both carry Uluru and check only one outline remains. Then export the map, import it into a clean MMA with the plugin installed and no sidecar cache, and check that fields, filters and blobs are all there without enriching again.

---

## 11. Later (M3/M4, sketch only)

- **valley / canyon** (seen from above): along a ray, a visible rim, then terrain ≥ `D_min` (default 50 m) below the eye, then a visible far wall. Footprint = component of `{z ≤ z_rim − 0.3 D}`. A valley the pano is _in_ is not a separate feature: it shows up as ridges on both sides.
- **sea**: open sea or ocean visible from the pano. Ocean is already "no data" in GLO-30 (§2.1), so: along a ray, ocean samples that are visible (angle ≥ running max at that distance) make the azimuth a sea azimuth; contiguous sea azimuths form a span. Record the az span and the distance to the shore. Needs a minimum span (e.g. 5°) so a glimpse between buildings doesn't count. Large inland water that GLO-30 also leaves empty is told apart with the water mask below. No footprint blob; the overlay can shade the visible span instead.
- **lake**: Copernicus Water Body Mask or JRC Global Surface Water occurrence, read remotely like the DEM. Visible = water samples that are visible along a ray (angle ≥ running max at that distance). Record the az span and distance.

New types extend the `terrainMain` enum values and the `terrainFeatures` filter values.

---

## 12. Open questions

1. Field set: is the flattened set in §3 right, or should `terrainFeatures` carry fewer combinations (type only, plus separate dir/band arrays)? Storage and array filtering are confirmed (§3); declared values give no filter dropdown, which is why the overlay (§8) exists. Still open: why `enum` was stored as `string`.
2. Should features hidden behind a nearer, angularly taller one be listed at all (e.g. a far range above a nearer ridge)? Current plan: only top-horizon segments in M1; crests are computed anyway, so it can be added later.
3. Kata Tjuta: one feature or several?
4. θ_min = 0.5° as the starting "noticeable" bar. Check it against the horizon SVGs + real panos in M0.
5. Cache cap default (20 GB) and whether to add a "clear cache" action in the UI, or leave it to deleting the folder.
6. DEM-only `z_base` (§6.1) replaces the viewer-based one. Verify on the golden set that footprints of monoliths on a plain and of ridges in a valley still come out right.
