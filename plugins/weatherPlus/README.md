# Weather+

Historical cloud cover (`cloudCover`, %) at each location's exact capture time, worldwide: satellite
observations first, with the ERA5 model as the backup. It is a data-enrichment plugin only
(no sidebar). It writes the same `cloudCover` key as the upstream Weather plugin, so Moon's
visibility reads either. Disable the upstream Weather plugin while this one is on.

## Fields

| Field | What it holds |
| --- | --- |
| Cloud cover (%) (`cloudCover`) | cloud cover at the capture hour |
| Cloud data source (`cloudSource`) | where that value came from: **Satellite** or **ERA5** |

The source is a list field, so MMA can filter and select by it, for example to see how many
locations got ERA5. **Treat ERA5 values as less certain:** they come from a weather model, not from
an observation of the clouds. Both fields are always written together. Locations enriched before
version 0.3.2 have no source; tick both fields and enrich again to look them up again.

## How it works

`src/procedure.ts` sends rows 5,000 at a time to the sidecar `mma-weather-plus lookup`, which reads
two public stores with HTTP range requests. No chunk file is downloaded whole, and no API key is
needed. The UTC hour of the capture time is used.

| Source | Used for | Grid |
| --- | --- | --- |
| CERES SYN1deg `CLOUD_AMT` from NASA POWER (satellite) | 2001 to the newest satellite data | 1 degree (~100 km) |
| ERA5 from Google's public [ARCO-ERA5](https://github.com/google-research/arco-era5) copy | everything the satellite data does not answer: newer panos, gaps, failed reads, before 2001 | 0.25 degree (~28 km) |

Each batch looks up every row in the satellite data first. Only then are the rows it did not answer
looked up in ERA5, all together, so rows far apart in the same hour share one download.

The satellite data runs about three months behind, so recent panos get ERA5. ERA5 itself runs about
a week behind (the latest months are the preliminary ERA5T); rows newer than that are failed and can
be enriched later. Enriching a recent pano again later can replace an ERA5 value with a satellite
one. The satellite grid is coarse, and it reads some heavy cloud lower than it looks. ARCO-ERA5 is a
Google Research project, not an official product, so it comes with no promise of staying up to date.

### Downloads and cache

The satellite store is a Zarr array in chunks of 96,000 hours (about 11 years) by 4 x 4 degrees, up
to ~2.7 MB each. Each chunk is made of 47 separately compressed blocks of about 85 days, typically
20 to 60 KB, so the sidecar reads a 1 KB block table and then only the blocks it needs. In a test,
8,938 hand-tagged panos needed 363 blocks, 18.6 MB in all: 14 s the first time and 7 s again with the
blocks cached. Maps spread over more places and dates download more per pano.

ERA5 costs much more per location. Each hour is one file for the whole globe (about 2 MB), split
into 8 blocks of about 23 degrees of latitude. The sidecar downloads only the blocks it needs, which
is the smallest part that can be read, typically 200 to 350 KB. Rows in the same hour and latitude
band share a block. In tests:

| ERA5 rows | Blocks | Whole run |
| --- | --- | --- |
| 1,000 panos along drives | 28 | 7.7 MB |
| 305 worldwide panos spread over 12 days | 114 | under 31 MB (including the satellite reads that found no data) |
| 305 worldwide panos, each in its own hour (worst case) | 304 | 108 MB |

On disk an ERA5 block is cut down to one byte of whole percent per grid point and compressed, about
80 KB, and a later batch that needs the same hour and latitudes reads it from there. Reading from the
cache still takes one 1 KB request per hour, to check that the file has not changed.

Blocks are kept under the host's data dir (`weatherPlus-cache/`, or the system temp dir when the
host gives none): satellite blocks up to 256 MB and ERA5 blocks up to 64 MB, oldest dropped first;
the limits are applied after each batch. A cached block is tied to the version of its file, so a
rewritten chunk (including preliminary ERA5 replaced by final) is downloaded again. Deleting the
folder is safe.

The sidecar prints one JSON line per row (`{id, cloudCover, source}` or `{id, error}`), then
`{done, rows, satelliteBlocks, era5Rows, era5Blocks, requests, bytes}` (`era5Rows` counts rows that
needed the backup). Rows without a usable time or coordinates, rows before 1940, and rows newer than
ERA5 are failed. ERA5 values are those of the nearest grid point, in whole percent.

On 1,610 rows compared with the Open-Meteo ERA5 copy used before version 0.3.2, all but 19 were
identical. Those 19 were coastal points, where the old reader moved from a sea point to a
neighbouring land point.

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
also runs its offline unit tests (dates, grids, block decoding). Run these from the repository
root:

```powershell
just sync weatherPlus   # Windows: sidecar/target/x86_64-pc-windows-gnu/release/mma-weather-plus.exe
just test weatherPlus
```

Besides [Rust](https://rustup.rs) the build needs a C compiler, because the zstd library and the
one behind HTTPS contain C code:

- **Windows:** [MSYS2](https://www.msys2.org)'s MinGW gcc (`pacman -S mingw-w64-x86_64-gcc` in an MSYS2
  shell) and the GNU target, `rustup target add x86_64-pc-windows-gnu`; the build finds
  `C:\msys64\mingw64\bin` even when it is not on PATH and tells you what is missing.
- **Linux:** a C compiler, e.g. `apt install build-essential`. Binary: `target/release/mma-weather-plus`.
- **macOS:** Xcode's command line tools, `xcode-select --install`.

The first build downloads the crates and takes a minute or two; later ones are incremental.

Releases ship one archive per system (`weatherPlus-<version>-windows-x64.zip`, `-linux-x64.tar.gz`,
`-macos-arm64.tar.gz`), built by the Release workflow on each platform's own runner.

When satellite cell, hour or block selection changes, compare values against the NASA POWER API
(`power.larc.nasa.gov/api/temporal/hourly/point`, `parameters=CLOUD_AMT`, `time-standard=UTC`).

## Data credit

Satellite cloud amount: [NASA POWER](https://power.larc.nasa.gov/) (NASA Langley Research Center),
based on CERES SYN1deg, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

ERA5: contains modified Copernicus Climate Change Service information, 1940 to the present, from
[ERA5 hourly data on single levels](https://doi.org/10.24381/cds.adbb2d47) (Hersbach et al.),
licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), read from the public
[ARCO-ERA5](https://github.com/google-research/arco-era5) copy by Google Research. Neither the
European Commission nor ECMWF is responsible for any use that may be made of the Copernicus
information or data it contains.

The notices for the libraries in a release are in its `NOTICE.md`.
