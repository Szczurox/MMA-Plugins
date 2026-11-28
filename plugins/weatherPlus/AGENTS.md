# Weather+ (weatherPlus)

```text
manifest.json        id weatherPlus, minAppVersion 0.13.2, procedure procedure.js, sidecar mma-weather-plus 0.3.0
src/index.ts         registers one opt-in (`defaultOff`) provider owning the cloudCover field (no sidebar)
src/procedure.ts     run(rows) -> mma.sidecar("weatherPlus", "lookup", ...); fails unanswered rows
test/                procedure.test.mjs with a mocked host and sidecar; labels.test.mjs compares hand-tagged
                     skies (validation/labels-map.json, skipped when absent) with the stored cloudCover;
                     tracks.test.mjs does the same for panos along roads (validation/tracks-map.json,
                     wrong stretches); sky.mjs holds their shared helpers
validation/          LABELLING.md: how to tag the labelled sets and what the tests report
sidecar/             Rust crate, GPL-2.0-only
  src/main.rs          CLI: lookup, inspect, bench; tolerates extra host args
  src/lookup.rs        row pipeline: validate, read satellite values, ERA5 for the rest, JSON lines
  src/power.rs         NASA POWER satellite store (Zarr/Blosc): 1 degree cell and hour to
                         chunk/block, block range reads, zstd + bit unshuffle, block cache
  src/era5.rs          ERA5 0.25 degree cell, land snap, year/chunk file key
  src/model.rs         Row, and the ERA5 Source (file URLs) and Key
  src/reader.rs        opens each needed ERA5 file once, parallel single-value range reads
  src/statics.rs       cache folder and the ERA5 land mask: one GET, cached on disk (host data dir
                         or temp) through the shared `scaffold/sidecar/cache.rs` (included from
                         main.rs with `#[path]`); the mask's cache name is its URL minus
                         `https://`, flattened, so masks cached by older versions stay valid
  src/time.rs          calendar helpers (no date crate)
  src/http.rs          range requests; OmFileReaderBackend over them, plus an in-memory backend
  Unit tests live next to the code in each module (run by `just test weatherPlus`, no network).
  LICENSE              GPL-2.0 text
```

- Only `cloudCover` is supported; other variables and the Open-Meteo API provider were removed on purpose.
- The provider id `weatherPlus` and field key `cloudCover` are what Moon visibility relies on.
- `just sync` and `just package` compile the sidecar first, so `build/` includes it (`just dev` and a bare
  `npm run build` reuse the last compiled one and warn when there is none).
- Sidecar builds (`scripts/sidecar.mjs`, called by those recipes) are plain `cargo` with local Rust
  and a C compiler. On Windows they target `x86_64-pc-windows-gnu` with MSYS2's MinGW gcc (MSVC cannot
  compile the C library); see `docs/build-flow.md` for the prerequisites on each platform.
- `sidecar/vendor/om-file-format-sys` is a vendored copy of the C library's Rust crate: its sources are
  real files (upstream uses a git symlink that Windows cannot check out) and its bindings are committed
  (`src/bindings.rs`), so no libclang or setup script is needed. The sidecar's `Cargo.toml` patches
  the git dependency to it. When `omfiles` moves to a newer `om-file-format` rev, update the copy as
  described in `sidecar/vendor/README.md`. It stays in the repo and out of `.gitignore`.
- MMA runs sidecars on `windows-x64`, `linux-x64` and `macos-arm64` only. The binary is
  `mma-weather-plus.exe` on Windows and `mma-weather-plus` elsewhere; the Release workflow builds and
  tests all three. Keep the crate portable: no Windows-only or Unix-only APIs without a `cfg`.
- If the sidecar version in the manifest changes, change `sidecar/Cargo.toml` too.
- Two tiers: CERES SYN1deg cloud amount from NASA POWER's public Zarr store first (2001 on, about
  three months behind, 1 degree), ERA5 from Open-Meteo for everything it does not answer. IFS was
  removed: it scored clearly worse against the hand tags.
- `power.rs` reads one known layout (Blosc, zstd, bit shuffle, fixed scale/offset, chunks of
  96000 x 4 x 4) and refuses any other, which sends rows to ERA5 with a `warn` line. The scale,
  offset, chunk shape and time origin are constants taken from the store's `.zmetadata`.
- Only compressed blocks are cached (cap `power::CACHE_MAX_BYTES`, pruned each run); the cache name
  carries the chunk file's ETag, so a rewritten chunk is fetched again.
- Sidecar tests: `just test weatherPlus` (offline). They do not rebuild the exe; use `just sync` or
  `cargo build --release` before running it. After changing satellite cell, hour or block selection,
  compare values with the NASA POWER API (`CLOUD_AMT`, `time-standard=UTC`); all 7,767 compared rows
  matched when this tier was added.
