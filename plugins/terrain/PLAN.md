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

**Later, in this order:** (2) which locations see which blob, each location holding the ids it
sees (`sidecar/src/polar.rs` has the tested ray casting; nothing calls it yet); (3) Pointer aims
at them. A blob's id already says where its highest point is.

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
  line is two blobs that meet there.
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
The reach rule ignores whether anything can actually be seen (phase 2). In big mountain regions
the highest crests still make many ragged shapes (about 5 % of the area in the Alps view).
