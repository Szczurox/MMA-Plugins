# Terrain – plan (2026-11-28)

Target: MMA **0.13.2**.

## 1. Goal

**An MMA map overlay that shows, at a glance, the things that stick out of the landscape**: a
highlighted terrain map for GeoGuessr. A 100 m hill in flat outback is a point of interest; a
4 km peak among 4 km peaks is not; a 3 km one among 2 km peaks is. Shapes roughly follow the
real landform, plateaus filled in. No classification into types.

Priorities, in order: (1) the overlay is clear and useful; (2) little storage in the map and a
reasonably fast run. Readability wins over size when they truly conflict. Before adding anything,
ask: is it over-engineering, and does it serve this goal?

## 2. State

**Phase 1 is built**: find the blobs around the map's locations, store them in the map, draw them,
heal after deletions. It has been run in MMA; what is still unchecked there is listed in §7.

**Phase 2 is built (0.3.0)**: which locations see which blob, each location holding the ids it
sees with a percent (§8); click a blob, or choose a landmark, to select those locations in MMA.
**Later:** (3) Pointer aims at them (§8). A blob's id already says where its highest point is.

Dropped on purpose (earlier plans, kept in git history up to this rewrite): landform types, one
description per pano, a per-pano score, OSM names, valleys, water.

## 3. What counts as sticking out (`sidecar/src/blobs.rs`, numbers in `config.rs`)

On ~180 m cells (2×2 max of GLO-90 pixels):

```text
median = middle height of the land within 15 km (on ~740 m means)
summit = middle of the highest points of the ~4.4 km blocks within 15 km
score  = (height − median) / max(60 m, 1.15 × (summit − median))
```

- Cells with score ≥ 1 form the blobs (8-connected) and are drawn yellow. Higher colours need
  **both** a score and a rise above the median; the rise keeps a modest hill on flat land, whose
  score is high, out of them:

    | Colour | Score | Rise  |
    | ------ | ----- | ----- |
    | orange | 1.6   | 130 m |
    | red    | 2.2   | 250 m |
    | purple | 4     | 250 m |

    **Purple means a landmark.** Chosen on the user's examples: Stirling Range (830 m, 13.8×),
    Ślęża (511 m, 8.2×), Kata Tjuta (468 m, 7.8×), Uluru (325 m, 5.4×) and Mt Conner (315 m, 5.3×)
    are purple; a hill near Malebelling (219 m, 2.9×) is orange; two of three Alpine tiles tried had
    no purple even at looser rules, the third none at this one.

- Flat land: the 60 m floor decides. Rough land: a cell must top the typical neighbouring summit.
  A first version compared with a height percentile instead; it marked every one of a field of
  equal peaks, which the summit measure does not.
- Dropped: blobs under 0.1 km², and under 0.4 km² unless their score reaches 1.3.
- Outlines are interpolated contours, thinned to 130 m; holes under 0.4 km² are filled.
- **A blob depends on the elevation data only**, never on which locations asked, so a new run
  gives the same shapes. Each 1° tile is analysed on its own, so a landform crossing a degree
  line is two blobs that meet there. The interface joins them (`seamGroups` in `blobs.ts`:
  outlines with an edge on the same degree line over the same stretch): a click highlights and
  selects both halves, taking the best percent. The halves stay separate in storage, ids and
  the sight lines; a thin seam is still drawn. Padded analysis in the sidecar was left out as
  costly (neighbour tiles can differ in pixel spacing, and large landforms exceed any margin).
- Id: `t1_` + 8-character geohash of its highest cell. Changing the rules changes shapes and may
  change ids; then bump `t1`.

**Landmark list** (`landmarks` in `src/blobs.ts`, nothing stored): blobs with purple, tallest
first; one joins an entry whose tallest summit is within 15 km (never chained). Clicking an entry
fits the map to its parts. One long range can still give a few entries. There are no names yet.

**Which are shown** (`find.rs`): a blob needs a location within 1 km per 10 m it stands above its
surroundings (at least 8 km, at most the user's "Search up to", default 40 km).

## 4. Data

Copernicus **GLO-90** (a surface model: buildings and forest included), AWS bucket
`copernicus-dem-90m`, one COG per 1° tile, decoded by the pure-Rust `tiff` crate. No tile = sea =
0 m. Disk cache `<data_dir>/terrain-cache` via `scaffold/sidecar/cache.rs`, capped at 5 GB
(oldest saved dropped after a run). Tiles within the search distance are analysed; their
neighbours are downloaded too, to measure the surroundings.

## 5. Storage (`src/blobs.ts`, `src/session.ts`)

Only location `extra` survives MMA's export and import (probed; map `extra` and `mapStorage` do
not). Each blob is stored **once**, in `extra.terrainBlobs` of one **carrier**: the location
nearest its highest point.

```json
{ "i": "t1_qgmpvdn8", "h": 324, "o": ["<polyline>"], "m": [], "r": [], "p": [] }
```

`o` outline rings; `m`, `r`, `p` the orange, red and purple rings (omitted when none); encoded
polylines with 4 decimals; clockwise rings are holes. `h` is metres above the surroundings (the
landmark list sorts by it). The first version's `c` (its only inner colour) is still drawn as red.
Four colours made the blob data 7 % (47 locations) to 28 % (Western Australia sample) larger than
two.

**Checked mark.** Every location a search covered gets `extra.terrain = 1`, found something or
not (about 12 bytes each). The sidebar shows the share of the map's locations that carry it.

- **Scope:** MMA's selector picker, all locations or the selection. It switches to the selection
  when one appears and back when it is cleared. **A search of all replaces the stored set; a
  search of a selection only adds** (new shapes win by id).
- **Find** writes blobs and marks in one edit (one Undo), only on locations that change. With
  failed tiles it keeps what is stored, adds what it found and marks nothing. A cancelled or
  broken run writes nothing.
- **Healing:** deleting a carrier gives its blobs to the nearest remaining location (within
  150 km), using what the plugin had loaded: change events name only the deleted ids.
- **Heal only on deletions.** Every edit is an undo step and clears redo (MMA source), so healing
  after any other change would redo itself after Undo and trap it. Consequence: undoing a
  deletion that healed takes two Undo steps (one alone leaves those blobs missing until redo).
- A carrier deleted while the plugin was off, or left out of an export, loses its blobs until the
  next Find; the result is the same blobs again.

## 6. MMA 0.13.2 facts relied on (read from `ccmdi/mma` at `v0.13.2`)

What other plugins also need to know is in `docs/mma-behaviour.md`.

- `Edit.locations` with `put` merges `extra` by JSON merge patch (RFC 7396): other keys stay,
  `null` removes the key. One call is one undo step; a new step clears redo.
- `store:change` carries only ids of added, removed and updated locations.
- `useSelectorPick()` chooses "selection" or "all" only when first mounted (hence the sidebar's
  own follow rule); `selectorForPick` gives `{type:"Selected"}` or `{type:"Everything"}`.
- `MapHost.fitBounds` and `getBounds`, and its `idle` event (from the typings).
- `Query.read(selector, { kind: "columns", fields })` returns one array per field; `id`, `lat` and
  `lng` are built-in fields.
- `activate` runs when a map opens and its cleanup when it closes.
- A sidecar command runs as `<exe> <command> --input <file> --model-dir … --data-dir …` with stdin
  closed; each stdout line is delivered as parsed JSON. Cancelling a UI request kills it.

## 7. Validation

Done on 2026-11-28, outside MMA, on the 47 locations of `validation/labels-map.json`: pictures of
the shapes over shaded relief (Uluru, Kata Tjuta, Mt Conner, Ślęża, the Grampians, the Alps,
flat Kansas and Finland, New York); a blob lay roughly in the direction of all 32 tagged
landforms; 195 blobs took 30 KB (mean 155 B, largest 1 KB); two runs gave identical output;
cold 3.5 min and 1.1 GB of downloads (72 tiles analysed, 286 downloaded: the locations are spread
over some two dozen places), warm 6.7 s. Two spots near Uluru, cold: 18 s, 84 MB.

Those pictures also chose the numbers in §3, so they are not independent proof. The 32/32 only
says something lies that way.

The user ran the first version in MMA on a map of Australia and found the shapes as expected,
about 2 MB added to the map. With four colours, a search of 254,898 locations there completed,
including the single edit that marks all of them: 12,695 features on 9,744 carriers, 1.9 MB of
shapes, 152 landmarks. The checked marks add about 3 MB on top, more than the shapes.

MMA squeezes the sections of a tall plugin sidebar so they cut off their content
(`.plugin-sidebar__body` is a flex column); `src/terrain.css` stops that, as MMA's generator does,
and gives the landmark list its own scroll.

**Open, check in MMA:** the sidebar layout after that fix; the selection picker and a selection
search; the landmark view filter and click to zoom; one Undo for a whole search; delete a carrier
(and undo twice).

**Known weaknesses:** tall building clusters can show (Manhattan). Forest edges may add height.
The reach rule ignores whether anything can actually be seen (§8 does that, per location). In big mountain regions
the highest crests still make many ragged shapes (about 5 % of the area in the Alps view).

## 8. Which locations see which blob (2026-12-13)

The user's goal: from a blob, the locations that probably see it (a pano of a landmark), chosen
by how sure they are (default 85%). Then Pointer should aim at the chosen blob.

**How (`sidecar/src/sight.rs`, `polar.rs`, `src/sight.ts`).**

- *Points of a blob:* its summit (the highest cell, from its id) and up to twelve points on a
  7 x 7 grid over its highest colour (purple, else red, orange, yellow), or the outline's corners
  for a sliver. **The percent for the blob is the best of its points**: seeing any part is seeing
  it (the user's correction; the first version averaged the points and dropped features whose
  summit alone showed). Computed in the interface from the stored shapes, so it also works on
  blobs found earlier.
- *Candidates:* a blob is looked at from a location when its summit is within the same reach as
  in §3 (`reach`: 100 m per metre of height, 8 km to the search distance).
- *Line of sight (`polar::certainty`, 0 to 1):* from the camera (lowest pixel within 90 m, plus
  2.5 m) to a point. Samples every 45 m to 5 km, then 1.2 % of the distance, on the 90 m or the
  270 m level; curvature and refraction as in the old horizon code. Nothing within 300 m counts
  (a surface model is canopy and roofs there) and the last 200 m before the point are skipped
  (its own slope). The lowest height of the line above the ground on the way is the clearance: 1
  from 0 m up, 0 from 8 m below the ground, a straight slope between. So the odds are graded, not
  yes or no.
- *Work:* locations are grouped by 1 degree tile; each group loads the tiles its candidates can
  reach and runs in parallel (rayon). Lines to hidden points stop at the first block.
- *Trees and buildings (`openness`):* the Vegetation values on the location take off a share:
  tree cover and built-up land x 0.9, each only where it is tall enough to be in the way:
  an obstacle of height h about 20 m from the camera hides what stands lower than
  atan((h - 2.5) / 20) degrees above the camera's horizontal (buildings taken as 8 m, trees of
  unknown height as 15 m), softly over 2 degrees either way. The sidecar says how high each
  blob's best point stands (`[target, percent, tenths of a degree]`), so a peak beside the road
  is seen over 6 m trees, and a hill a degree up is hidden by 3 m heath. First a flat height
  ramp was used (2 m none, 6 m full; then 1 and 3; then 2 and 4); the user's reports
  (2026-12-13) were that it gave 95% to dense 2 to 3 m heath on Flinders Island that hides the
  mountains, then under 75% to an open slope right beside the peak. The height map is in whole
  metres and cannot tell 2 from 3 m, so what is left is rough; the slider covers it. At 100% the
  user found it right (cloud explained most of the "cannot see it" panoramas). Without them
  nothing is taken off, and the sidebar says so. The user allowed storing more in Vegetation: it
  gained `builtUpCover` (0.2.0). No OSM buildings: the extra cost was not worth it first.
  **By direction (2026-12-13):** the user pointed out that what blocks the view is nearly always
  trees right up the road, and that cover averaged over a wide circle misses a tree line in open
  country. Vegetation now traces sight lines over the canopy heights toward 8 compass directions
  out to 250 m and stores them in one text field, `treeRays` (eight groups of nine percents, the
  view lost at nine angles above the horizontal, with crowns starting above the eye and letting
  some through; see its README and AGENTS). The sidecar's answer carries the bearing of the best point
  (`[target, percent, tenths, bearing]`); `openness` blends the two nearest directions
  (`blockedToward`) in place of cover x height. Without the field (an older enrichment, or no
  Vegetation) the cover model stays. A camera on open land (`onOpenLand`) takes the middle pixel
  of the 3x3 around it as its ground, one in forest or of unknown cover the lowest; the ids of the
  open ones go to the sidecar as `open`. The constants are first guesses, not tuned against
  panoramas.
- *Stored:* `extra.terrainSees` = `[{ "<id without t1_>": percent, ... }]`, up to 8 entries, at
  least 40%, likeliest first. Written in one edit (one Undo), only where changed. An array of one
  object is the shape the blobs use, which MMA keeps as it is; an array of plain strings might be
  interned (MMA's typings say so for some fields), so it was avoided. A rerun replaces the links
  of the locations it covers; ids of blobs that no longer exist are ignored.

**Checked (2026-12-13, outside MMA, hand run on real GLO-90 near Uluru).** Uluru's summit alone
(one point) from 8 bearings and 1 to 32 km: 100% from the south at any distance, 100% from the
other sides from 5 to 8 km out and beyond, in between values such as 25, 53, 63, 80 and 85 east
and south-east, and 0 within 5 km on most sides (the rock's own flank) and to the north-east out
to 32 km, which may be sand dunes and scrub in the data or an error; not checked. Timing:
50,000 locations against 60 invented blobs of 13 points (about 6 blobs within reach of each),
9.2 s on 12 logical processors, tiles on disk already. A 254,898-location map would then take about a minute where blobs are as sparse as
that; dense mountain regions have many more candidates. **Not compared with any panorama.**

**Not done / open.**

- The selection and the click on the map have not been tried in the app (the typings were the
  source); the click may also reach MMA's own map click.
- Heights of the locations' own ground come from the same surface model; a location on a road
  through tall forest has its ground read from the lowest of nine pixels only.
- Trees only count within 50 m; a village outside that, or a hill of trees farther away, is not
  seen. Roads are not looked at, so a road through forest has a clear view along it that the
  percent ignores.

**Pointer (not built).** Wanted by the user: with Terrain chosen in Pointer, a location whose
`terrainSees` holds the chosen blob (any percent above 0) points at it; a location that cannot
see it, or has none chosen, points at another blob it sees with a high enough percent (the ones
selected in Terrain's menu), else Pointer's button is hidden. What it needs from Terrain: which
blobs are chosen and the percent limit, shared in a way not decided yet (map storage does not
survive export; the plugins could share it through MMA's plugin storage), and the blob's summit
(from its id). The data to aim at is already on every location.
