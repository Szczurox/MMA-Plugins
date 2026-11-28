# Weather+ (weatherPlus)

```text
manifest.json        id weatherPlus, minAppVersion 0.13.2, procedure procedure.js, sidecar mma-weather-plus 0.3.2
src/index.ts         registers one opt-in (`defaultOff`) provider owning cloudCover and cloudSource (no sidebar)
src/sources.ts       the choices of the cloudSource enum field, shared by index.ts and procedure.ts
src/procedure.ts     run(rows) -> mma.sidecar("weatherPlus", "lookup", ...); fails unanswered rows
test/                procedure.test.mjs with a mocked host and sidecar; labels.test.mjs compares hand-tagged
                     skies (validation/labels-map.json, skipped when absent) with the stored cloudCover;
                     tracks.test.mjs does the same for panos along roads (validation/tracks-map.json,
                     wrong stretches); sky.mjs holds their shared helpers
validation/          LABELLING.md: how to tag the labelled sets and what the tests report
data-notice.md       data credits for the release's generated NOTICE.md; the README repeats them
sidecar/             Rust crate
  src/main.rs          CLI: lookup; tolerates extra host args
  src/lookup.rs        row pipeline: validate, read satellite values, ERA5 for the rest, JSON lines
  src/power.rs         NASA POWER satellite store (Zarr): 1 degree cell and hour to chunk/block,
                         zstd + bit unshuffle, block cache
  src/era5.rs          Google's ARCO-ERA5 store (Zarr): 0.25 degree cell and hour to chunk/block,
                         LZ4 + byte unshuffle, cut-down block cache
  src/blosc.rs         what both stores share: header, block table, range read of one block
  src/model.rs         Row
  src/http.rs          range requests
  src/time.rs          calendar helpers (no date crate)
  Unit tests live next to the code in each module (run by `just test weatherPlus`, no network).
  The cache is the shared `scaffold/sidecar/cache.rs` (included from main.rs with `#[path]`).
```

- Only `cloudCover` is a weather variable here; other variables and the Open-Meteo sources were
  removed on purpose.
- The provider id `weatherPlus` and field key `cloudCover` are what Moon visibility relies on.
- `cloudSource` is an `enum` field. A new source goes in `src/sources.ts`, and the sidecar reports
  its `value` (`lookup.rs`); the procedure fails a row whose source is not listed. Always write both
  fields together, even when only one is ticked, so a value never keeps another value's source.
- `just sync` and `just package` compile the sidecar first, so `build/` includes it (`just dev` and a bare
  `npm run build` reuse the last compiled one and warn when there is none).
- Sidecar builds (`scripts/sidecar.mjs`, called by those recipes) are plain `cargo` with local Rust
  and a C compiler. On Windows they target `x86_64-pc-windows-gnu` with MSYS2's MinGW gcc; see
  `docs/build-flow.md` for the prerequisites on each platform.
- MMA runs sidecars on `windows-x64`, `linux-x64` and `macos-arm64` only. The binary is
  `mma-weather-plus.exe` on Windows and `mma-weather-plus` elsewhere; the Release workflow builds and
  tests all three. Keep the crate portable: no Windows-only or Unix-only APIs without a `cfg`.
- If the sidecar version in the manifest changes, change `sidecar/Cargo.toml` too.
- Two tiers: CERES SYN1deg cloud amount from NASA POWER's public Zarr store first (2001 on, about
  three months behind, 1 degree), ERA5 from Google's ARCO-ERA5 for everything it does not answer.
  All satellite lookups of a batch finish before ERA5 starts, so ERA5 rows share downloads.
  IFS was removed: it scored clearly worse against the hand tags.
- `power.rs` and `era5.rs` each read one known layout and refuse any other (rows fail or go to ERA5
  with a `warn` line). Chunk shapes, scales and time origins are constants taken from each store's
  `.zmetadata`. ERA5: `total_cloud_cover` as a 0..1 fraction, one hour per chunk, hours since 1900,
  rows from 90 N southwards, columns from 0 E eastwards; an unpublished hour is a 404.
- An ERA5 block (about 200 to 350 KB) is the smallest download. The cache keeps it as whole percent,
  zstd-compressed, covering the same cells, so other places in that hour and latitude band never
  need it again. Caps: `power::CACHE_MAX_BYTES`, `era5::CACHE_MAX_BYTES`, pruned each run. Cache
  names carry the chunk file's ETag, so a rewritten chunk is fetched again.
- Sidecar tests: `just test weatherPlus` (offline). They do not rebuild the exe; use `just sync` or
  `cargo build --release` before running it. After changing satellite cell, hour or block selection,
  compare values with the NASA POWER API (`CLOUD_AMT`, `time-standard=UTC`); all 7,767 compared rows
  matched when this tier was added. The ARCO-ERA5 reader matched the former Open-Meteo reader on
  all 1,610 compared rows but 19 coastal ones, which that reader had moved to a neighbouring cell.
