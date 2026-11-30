# Vegetation

A data enricher about the roadside: `treeCover` (whole percent), `canopyHeight` (m, one decimal)
and `vegetationType` (enum) for the 50 m around a location. Per location only: no sidebar and no
overlay; its limits are in `settings.json`. An overlay of squares was built and dropped at the
user's request, who judges results panorama by panorama. Released like the other plugins
(`CHANGES.md` needs an entry for each new version).

```text
manifest.json             id vegetation, minAppVersion 0.13.2, procedure procedure.js
package.json              scripts using ../../scaffold; dependency fflate
src/index.ts              reads settings.json; the three fields and their provider
settings.json             every number that decides the values and types; ships with the plugin
src/rules.ts              pure: the settings' type, built-in values and checking
src/types.ts              pure: the types and how one is chosen (classes + tree cover + height)
src/raster.ts             pure: what both maps share: TIFF header, circle spans, pieces of blocks
src/worldcover.ts         pure: ESA WorldCover's grid and tile names
src/canopy.ts             pure: the canopy height map's grid and tile names
src/procedure.ts          run(rows, cfg): range requests, block decoding and cache, counting
test/procedure.test.mjs   mocked `mma` serving made-up tiles of both layouts
test/provider.test.mjs    what the built index.js registers, and how it takes settings.json
data-notice.md            data credits for the release's generated NOTICE.md
```

## Data

Both are public buckets (CC BY 4.0; for the heights, by their AWS registry entry). Each is a grid
of classic little-endian TIFF files with one byte per pixel in deflate blocks without a predictor,
with the full-resolution block lists ending before byte 36000 (`HEADER_BYTES` is 36 KB).
`parseHeader` refuses any other layout.
Only range requests are made, and an answer other than 206 counts as failed. A missing tile is 404.

| | Canopy height (CHMv2) | ESA WorldCover 2021 v200 |
| --- | --- | --- |
| address | `dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/<quadkey>.tif` | `esa-worldcover` bucket, `v200/2021/map/` |
| tile | web map tile of zoom 10, 32768 px of 1.1943 Mercator m | 3 x 3 degrees, 36000 px of 1/12000 degree, named by its south-west corner |
| block | 512 px, packed about 10 to 40 KB | 1024 px |
| value | height in whole metres; no "no data" value | class number, 0 no data (see `src/types.ts`) |

- Checked on 11 tiles from Patagonia to northern Norway and Alaska: the canopy files' own
  georeference matches the quadkey's tile to under 1 mm.
- **Not canopy version 1** (`forests/v1/`): it stores single rows of 65536 px, about 1 MB for one
  100 m circle.
- **WorldCover alone misses sparse trees**, which is why the heights were added. At
  -16.3911685, 131.8893162 (NT) the panorama shows lines of trees on both sides, but trees are 4%
  of its pixels within 50 m and 2% within 500 m, and every pixel within 25 m is grass. Canopy
  height has 19% of pixels within 50 m at 2 m or more.
- WorldCover was chosen over Copernicus CGLS-LC100, whose main extra is open against closed forest
  and the kind of forest.

## Rules

- A procedure, not a sidecar: MMA gives `run` binary replies, and inflating a block is the only
  heavy step. The price is that there is no disk cache.
- **Every limit is in `settings.json`**, which the user asked for: one JSON file, shipped with the
  plugin. It is laid out for a person (the user found a flat list of code names hard to
  understand): sections in the order the labels are decided, percentages as 0 to 100, in names
  ending `Percent`. **The names are the user's own**: no data sources in them, and sections named
  after the type (`shrubland`, `grassland`). Add new ones there, with a README row and a place in `PLACES` in
  `src/rules.ts`, which turns the file into the code's flat `Rules` with fractions; not beside the
  code that uses them. The names in this file's notes below are the `Rules` ones.
  - `src/index.ts` reads the installed file in a top-level await (see `docs/mma-behaviour.md`,
    "Plugin files"), checks it and registers it as the procedure's `config`; the procedure lays
    `cfg.config` over the bundled copy. So a change needs an MMA restart, not a build.
  - The source file is also the built-in fallback, and `just sync` overwrites the installed one.
    To keep a change, make it in the source.
  - **Reading the installed file has not been tried in MMA.** A failure shows as a toast.
- **Wooded from 2% tree cover** (`woodedCover`). It was 5%, then 1%, which the user found much
  better; they raised it to 2% on 2026-11-30 after -29.1028743, 141.9281736 (about 1.0% within
  50 m, WorldCover 69% grass and 31% bare, 1.4% at 1 m or more) read as low woodland; they want
  bare ground or at best grass, and it now gives grass. The results under "Checked" were measured
  at 5%. `forestCover` (50%) and `treeHeightMetres` (2 m) were not tuned against panoramas.
  From the saved highway values, going from 1 to 2% takes 12 of 176 Victoria points (9 shrubs,
  3 grass) and 10 of 147 Tablelands points (9 shrubs, 1 grass) out of the wooded types.
- **At or above it**, shrubland wins when WorldCover shrubs are more than `shrubsVsTrees` (50%)
  of its shrubs and trees together; the user asked to be able to tune this. With no trees in
  WorldCover, any shrubs at all give a share of 100%.
- **Below that, shrubs come before grass** (`open` in `src/types.ts`), never just the
  commonest class. The user's definitions: grass is a lot of grass with very few trees and shrubs
  (their examples: open yellow grassland, one distant clump of small trees allowed) and fairly rare
  in Australia; bare ground is very rare, desolate land with next to no shrubs or trees; an arid
  road lined with scattered shrubs and small trees is shrubs, not bare ground. On grass the user
  asked for bare ground up to about 30% (25% for example), and later set `grassShare` to **40%**
  in `settings.json` (2026-11-30). Change a default there and in the README and
  `test/provider.test.mjs` together.
  - **Three steps, each type asked about once:** shrubland, else grassland, else bare. A second,
    lower shrubland check after grassland (5% classes or 0.5% low) was removed at the user's
    request (2026-11-30). The higher pair was kept: 0.5% would make -29.1028743 shrubland. So
    land with under `grassShare` and a few shrubs is now bare; watch for the arid shrubby road.
  - Labels are "Shrubland" and "Grassland"; the saved keys stay `shrubs` and `grass`.
  - The limits (`shrubClasses` 10%, `shrubLowVegetation` 2%; class shares of land, low
    vegetation of the whole circle; low is canopy height 1 m or more) are first values. Only one wrong
    panorama had coordinates: -24.8759509, 114.5501957 (WA), which the user calls shrubs. Within
    50 m it has 0.8% at 2 m or more, 3.9% at 1 m or more, WorldCover 59% grass and 41% shrubs.
    It now reads shrubs. The examples of grass, of wrongly bare and of bare came as pictures only
    and were not checked.
  - On the highway points (2026-11-30) putting shrubs first moved grass to shrubs only:
    Tablelands grass 45 to 38%, Victoria 7 to 3% (then at 1% tree cover). None was bare. The
    highway points were not rerun with `grassShare` at 40%.
  - Why WorldCover calls some grassless shrubby ground grass is not known. By its class
    definitions (read on a third-party copy, docs.terrabyte.lrz.de; the official manual refused
    automated access), grassland needs 10% herbaceous cover, shrubland 10% shrub cover, and
    bare or sparse land never has more than 10% vegetation.
- **Accepted limitation (2026-11-30):** along roads through small, scattered shrubs the type
  alternates between shrubland and grassland, because WorldCover finds shrubs at some points only
  and the height map at few. On Wiluna N Rd, -25.5702092, 119.6773451 is shrubland (WorldCover
  10.8% shrubs within 50 m) and -25.5775637, 119.6857945, about 1.2 km away, grassland (0% shrubs,
  0.1% at 1 m or more), though satellite pictures show both shrubby. The user chose to accept this
  and to give shrubland more weight than grassland when reading results. Heights are whole metres,
  so a low vegetation limit of 0.7 m is the same as 1 m.
- **Six wooded types:** forest or woodland by cover, each low (average under 4.5 m,
  `lowBelowMetres`), regular, or tall (14 m or more, `tallFromMetres`). Structure only, so it works
  anywhere; mallee must not share a type with dense alpine forest (the user's goal). The user
  chose the limits: the Zambian miombo test point should be regular, the Black Forest one tall.
- The height is the **mean over canopy pixels** (2 m or more), so by area, not per tree, and a few
  tall crowns among low ones hardly move it. The user asked for an average, not the top height.
  Crown edges pull it below what treetops suggest. The forest keys are `trees` (regular),
  `lowForest` and `tallForest`.
- `treeCover` and `canopyHeight` are rounded down, so a saved value is on the same side of each
  limit as the type. `canopyHeight` is 0 without canopy pixels rather than absent: MMA would
  otherwise send the location again on every run.
- Heights do not separate shrubs from trees: at the NT point most of the cover is under 5 m, yet
  the panorama shows trees. WorldCover's shrubs against trees decides.
- Farmland, built-up and the other special covers stand whatever the tree cover.
- A missing canopy tile means unknown, never 0: no `treeCover` or `canopyHeight`, and no type
  where it would need them. A sparse block inside a tile is read as height 0. What cannot be told is left out.
- A missing WorldCover tile (open sea) has no classes, so no type.
- A failed download fails the locations that need it and is not remembered.
- Within a batch, locations are worked in geographic order. Up to 16 MB of blocks stay in memory
  per procedure instance (`BYTES_KEPT`).
- **Everything kept must stay bounded:** MMA 0.13.2 ends a QuickJS runtime that passes 512 MB
  (`MEMORY_LIMIT` in `procedure/quickjs.rs`), and an instance lives for the whole run. Each keeps
  the `HEADERS_KEPT` (512) most recently used tile headers, block lists as `Uint32Array`: up to
  32 KB for a canopy tile (4096 blocks), so about 16 MB at most. A dropped header is downloaded
  again when needed. How often that happens on a large spread-out map was not measured.
- **A block is unpacked only up to the last pixel its batch reads** (fflate `Unzlib`, fed
  `UNPACK_STEP` bytes at a time). A part-unpacked block keeps its compressed bytes, counted in the
  16 MB; a later batch that reads farther unpacks it from the start again, without a download.
  Whole blocks are downloaded: fetching only the start of each was tried and the user chose not to
  have it (see "Speed").
- **Speed settings** (see "Speed"): batches of 24, no `instances` (so MMA runs one copy per
  logical processor), and all of a batch's blocks in one `mma.fetch` list (`BLOCKS_AT_ONCE` 192).
  Keep all three: a large batch makes a small map run as one copy, and short lists leave most of
  the 48 requests MMA allows idle.
- The provider requires `lat` and `lng`, so MMA clears its values when a location moves.
- Changing the radius, height or thresholds changes what the fields mean: change the labels and
  README too. Saved values keep the old meaning until enriched again.

## Checked

On 2026-11-29, outside MMA (the built procedure in Node, `curl` standing in for `mma.fetch`), type
and tree cover:

- NT point above woodland 19; Amazon forest 100; Black Forest 62; Finnish lake district woodland 5;
  Siberia forest 99; central Paris built-up 5; Kansas cropland 0; Sahara bare 0; karri forest 72;
  Great Western Woodlands forest 88; Murray mallee woodland 6; Mitchell grass plains grass 0; Uluru
  base grass 1; Nullarbor grass 0; Sundarbans mangroves 86; middle of Lake Geneva water 0; open
  Pacific no values. These points are not on roads, and were not compared with panoramas.
- Points about every 2 km along the OpenStreetMap routes of two NT highways. The user's
  references: the Victoria Highway should be mostly shrubs or forest; the Tablelands Highway is a
  good grass example with some forest. Victoria (176): woodland 65, grass 30, shrubs 4, forest 1,
  built-up 1%; median tree cover 8%. Tablelands (147): grass 69, woodland 21, shrubs 10%; median
  2%. 323 locations took 17.5 MB.
- The 47 locations of Terrain's test map: 6.8 MB, no failures.
- **Known miss:** at -15.2338743, 131.6042342 (NT), which the user judges woodland or shrubs, the
  type is grass: canopy cover is 1.3% within 50 m at 2 m or more (none within 25 m, 0.6% within
  100 m), WorldCover is all grass, and canopy version 1 shows nothing within 100 m. On 2026-11-29 a
  lower cut-off, a 1 m height and radii of 100 and 200 m were tried on the highway points. With
  50 m and 2 m, the share of points at or above the cut-off goes from 70% (Victoria) and 31%
  (Tablelands) at 5% to 93% and 55% at 1%. None of the combinations tried takes this location in
  while keeping the Tablelands mostly grass.

## Speed

The user saw about 5 locations a second in MMA with batches of 1000, 4 instances and 4 blocks a
list, and wants 50 or as near as possible without rate limits.

How MMA 0.13.2 runs it (read in `procedure/engine.rs` and `net/fetch.rs`, see
`docs/mma-behaviour.md`): `run` batches are exactly the declared size, there are at most as many
instances as batches, they share 48 requests in flight, and `mma.fetch` returns when its whole
list has answered.

Measured on 2026-11-30 on the 323 highway points, with a Node stand-in that copies that behaviour,
against the real buckets (single runs; slow answers of a few seconds make them vary a lot):

- Old settings: 5.7 a second. New ones: 46 to 52. No throttling or server errors in any run.
- **Unpacking is the other limit.** In a WebAssembly build of QuickJS (`quickjs-emscripten`
  0.31.0), fflate takes about 40 ms for a canopy block and 300 ms for a WorldCover block (Node:
  0.7 and 2.1 ms). MMA's native QuickJS was not measured and is expected to be faster. With the
  stand-in kept busy for half those times the new settings did 33 to 39 a second, and for the full
  times 17 to 31, on 12 logical processors.
- Cost of the small batches: each instance downloads its own headers and some blocks again: 680
  requests and 20.8 MB, against 583 and 17.5 MB. More so if a map's order is not geographic.
  Those two stand-ins used the 300 ms, which came from only 6 blocks: over the 147 WorldCover
  blocks of the test below the mean was about 120 ms (canopy 32 ms), so they were too harsh.
- **What is downloaded** (same points, new settings, 20.9 MB): canopy blocks 8.9, WorldCover
  blocks 8.4, headers 3.6 MB.
- **Two savings tried outside the plugin** (the 584 block uses of that run, each needed up to the
  last pixel its batch of 24 reads):
  - Stop unpacking there (**built**): 24% less QuickJS unpacking time with 2 KB steps (31.6 to
    24.0 s, of which WorldCover 17.5 to 12.8), needed pixels identical in every case. With it in,
    the Node stand-in's results for the 323 points are unchanged (same checksum; 20.8 MB, 50 a
    second in one run, which does not show the gain since Node unpacks quickly).
  - Download only the start of a block (**not wanted**), first request = size x (share of rows needed + spare),
    the rest if short. Spare 5 / 10 / 15 / 25%: block data 31 / 30 / 28 / 21% less (of 17.3 MB),
    with a second request for 13 / 5 / 2 / 1% of blocks. A perfect guess would save 40%. Not timed
    end to end: a second request is another round trip for its whole batch, and with about 42
    blocks a batch even 5% would give most batches one.

**In MMA** the user saw about 60 a second with the new settings and the early stop, up from about
5 (2026-11-30; the two changes were not timed separately). The CPU, 12 logical processors, was at
100%.

`npm test` (or `just test vegetation`) builds first. After changing dependencies, run
`just package vegetation` and read `release/NOTICE.md`.
