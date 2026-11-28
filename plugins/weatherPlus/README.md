# Weather+

Historical cloud cover (`cloudCover`, %) at each location's exact capture time, worldwide: satellite
observations first, with the ERA5 model archive as the backup. It is a data-enrichment plugin only
(no sidebar). It writes the same field key as the upstream Weather plugin, so Moon's visibility reads
either. Disable the upstream Weather plugin while this one is on.

## How it works

`src/procedure.ts` sends rows 5,000 at a time to the sidecar `mma-weather-plus lookup`, which reads
two public buckets with HTTP range requests. No archive file is downloaded whole, and no API key is
needed. The UTC hour of the capture time is used.

| Source                                                    | Used for                                                | Grid                |
| --------------------------------------------------------- | ------------------------------------------------------- | ------------------- |
| CERES SYN1deg `CLOUD_AMT` from NASA POWER (satellite)     | 2001 to the newest satellite data                       | 1 degree (~100 km)  |
| ERA5 from Open-Meteo (`data/copernicus_era5/cloud_cover`) | before 2001, newer panos, and whenever the above fails  | 0.25 degree (~28 km) |

The satellite data runs about three months behind, so recent panos get ERA5. The output does not say
which source a value came from. Enriching a recent pano again later can replace an ERA5 value with a
satellite one. The satellite grid is coarse, and it reads some heavy cloud lower than it looks.

### Downloads and cache

The satellite store is a Zarr array in chunks of 96,000 hours (about 11 years) by 4 x 4 degrees, up
to ~2.7 MB each. Each chunk is made of 47 separately compressed blocks of about 85 days, typically
20 to 60 KB, so the sidecar reads a 1 KB block table and then only the blocks it needs. In a test,
8,938 hand-tagged panos needed 363 blocks, 18.6 MB in all: 14 s the first time and 7 s again with the
blocks cached. Maps spread over more places and dates download more per pano.

Blocks and the ERA5 land mask are kept under the host's data dir (`weatherPlus-cache/`, or the system
temp dir when the host gives none). Blocks are limited to 256 MB, oldest dropped first; the limit is
applied after each batch. A cached block is tied to the version of its file, so a chunk that NASA
rewrites is downloaded again. Deleting the folder is safe.

The sidecar prints one JSON line per row (`{id, cloudCover}` or `{id, error}`), then
`{done, rows, blocks, era5, requests, bytes}` (`era5` counts rows that needed the backup). Rows
without a usable time or coordinates, rows before 1940, and rows newer than ERA5 are failed. For
ERA5, when the nearest cell is sea it takes the nearest land cell of the 3x3 around it, as
Open-Meteo's API does by default.

## Accuracy

On the satellite tier, the sidecar's values matched the NASA POWER API in all 7,767 compared rows
(within the 0.1 rounding). Against hand-tagged skies (see `validation/LABELLING.md`), compared with
the ECMWF IFS data used before:

| Tagged set          | 30+ points off | Clear or nearly clear read as overcast, or the reverse |
| ------------------- | -------------- | ------------------------------------------------------ |
| Random (269)        | 19.0% -> 10.8% | 7.1% -> 1.5%                                           |
| Along roads (7,824) | 15.4% -> 5.1%  | 2.8% -> 0.5%                                           |

## Run it

```powershell
npm install
npm test          # builds, then runs test/*.test.mjs
npm run build     # src/ -> build/ (index.js, procedure.js, sidecar exe once it is built)
npm run dev       # watch and sync to %APPDATA%\app.map-making.local\plugins\weatherPlus
npm run release   # assemble the full release in release/
```

`just sync weatherPlus` and `just package weatherPlus` build the sidecar first, and `just test weatherPlus`
also runs its offline unit tests (dates, grids, block decoding, land snap). Run these from the
repository root:

```powershell
just sync weatherPlus   # Windows: sidecar/target/x86_64-pc-windows-gnu/release/mma-weather-plus.exe
just test weatherPlus
.\plugins\weatherPlus\sidecar\target\x86_64-pc-windows-gnu\release\mma-weather-plus.exe bench --n 2000   # ERA5 only
```

Besides [Rust](https://rustup.rs) the build needs a C compiler, because the sidecar's file-format
and zstd libraries are C code:

- **Windows:** [MSYS2](https://www.msys2.org)'s MinGW gcc (`pacman -S mingw-w64-x86_64-gcc` in an MSYS2
  shell) and the GNU target, `rustup target add x86_64-pc-windows-gnu`. MSVC cannot compile the
  file-format library, which is why the GNU target is used; the build finds `C:\msys64\mingw64\bin`
  even when it is not on PATH and tells you what is missing.
- **Linux:** a C compiler, e.g. `apt install build-essential`. Binary: `target/release/mma-weather-plus`.
- **macOS:** Xcode's command line tools, `xcode-select --install`.

The file-format library's Rust crate is vendored in `sidecar/vendor/` (see its README).
The first build downloads the crates and takes a minute or two; later ones are incremental.

Releases ship one archive per system (`weatherPlus-<version>-windows-x64.zip`, `-linux-x64.tar.gz`,
`-macos-arm64.tar.gz`), built by the Release workflow on each platform's own runner.

When satellite cell, hour or block selection changes, compare values against the NASA POWER API
(`power.larc.nasa.gov/api/temporal/hourly/point`, `parameters=CLOUD_AMT`, `time-standard=UTC`).
`inspect --file <url>` prints the dimensions of any remote ERA5 `.om` file.

## Data credit

Satellite cloud amount: [NASA POWER](https://power.larc.nasa.gov/) (NASA Langley Research Center),
based on CERES SYN1deg, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). ERA5:
Copernicus Climate Change Service, read from [Open-Meteo's open data](https://open-meteo.com/).

## License

The sidecar is GPL-2.0-only because it links `omfiles` and the om-file-format C library (both
GPL-2.0). Its source is `sidecar/`; the license text is `sidecar/LICENSE`.
