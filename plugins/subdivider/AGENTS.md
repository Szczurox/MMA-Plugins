# Subdivider (id subdivider)

Adds the county (second-level subdivision), locality and road name to each pano. Country and
primary subdivision come from MMA itself. Two providers share one `procedure.js`; the provider's
`config.kind` picks the work:

- `subdivider` (kind `street`): locality and road, a pure procedure reading Street View metadata
  through `mma.fetch`.
- `subdividerCounty` (kind `county`): `secondarySubdivision`, from a Rust sidecar that looks the
  point up in the country's geoBoundaries ADM2 polygons.

```text
manifest.json             id subdivider, minAppVersion 0.13.2, procedure procedure.js, sidecar mma-subdivider 0.1.0
src/index.ts              the two providers, string field defs
src/procedure.ts          run(rows, cfg): kindOf(cfg) -> runStreet (mma.fetch) or runCounty (mma.sidecar)
src/google.ts             GetMetadata payload and reply parsing (road, locality)
src/utf8.ts               own UTF-8 decoding (MMA 0.13.2 does provide TextDecoder)
test/procedure.test.mjs   mocked `mma.fetch` and `mma.sidecar`; runs against build/procedure.js
sidecar/                  Rust crate mma-subdivider (serde, serde_json, ureq)
  src/main.rs               rows from `--input <file>` (stdin if absent) -> one JSON line per row; groups rows by country
  src/iso.rs                ISO 3166 alpha-2 (MMA's countryCode) to alpha-3 (geoBoundaries' file names)
  (cache)                   scaffold/sidecar/cache.rs, shared with other sidecars, included from main.rs with `#[path]`
  src/fetch.rs              geoBoundaries only: API lookup, download, and the use of the cache
  src/index.rs              GeoJSON parsing, grid index, point-in-polygon, nearest-within-2-km
data-notice.md            data credits for the release's generated NOTICE.md
```

- The host only exposes `mma.fetch` and `mma.sidecar` to `run`-shaped procedures; calling them from
  `map` throws and fails every row.
- `config` may reach the procedure as JSON text rather than an object; `kindOf` accepts both and
  falls back to the requested field names (`secondarySubdivision` means county).
- Keep `manifest.json` `sidecar.version` and `sidecar/Cargo.toml` `version` in step. The sidecar is
  justified because the lookup needs a downloaded binary-ish dataset, a disk cache and a spatial
  index, none of which a procedure can do efficiently (see `.claude/rules/implementation.md`).

## Locality and road (Street View)

- One POST to Google's `GetMetadata` takes up to 50 pano ids as `[[2, id]]` entries and answers one
  entry per id, in order. Reply paths were found by reading real replies:
  - road: `entry[5][0][12][0][0][0][2][0]`, the first link's name. The road logic comes from the
    Map-Making Helper userscript (`road.js`, not in this repo), where it is `links[0].description`
    (`parseMetadata`), read from the page's Maps JS API instead.
  - locality: `entry[3][2]` is the description's parts, `[[text, lang], ...]`, usually
    `["<street or address>", "<Locality>, <Region>"]` or just `["<Locality>, <Region>"]`. Locality
    is the last part's text before its last comma. A last part without a comma is ignored: a lone
    name (`Bangkok`, `A8`) could be a street, so it is not taken as a place.
  - copyright: `entry[4][0][0][0][0]` must contain "Google" (official coverage only, as in the
    script); anything else gets no names. Special-collection (`scout`) panos have no description.
- The pano's own first description part (`210 Elizabeth St`) is an address, not the road, and is
  not used.
- A pano with no name to give is answered with empty `extra`. A request error, an error status
  (`[[3]]`) or a reply with the wrong number of entries fails that group's rows with `mma.fail`;
  rows without a pano id fail.
- The provider `requires` `panoId`, so it runs after MMA's pano resolution. `cfg.fields` limits
  what a run writes.
- The endpoint is Google's undocumented `MapsJsInternalService`; if everything starts failing, look
  for `subdivider: Street View answered` lines in MMA's log first.

## County (sidecar)

- Input per row: `{id, lat, lng, country}`, `country` being `extra.countryCode` (two letters, set by
  MMA's metadata enrichment); the provider `requires` `countryCode`. Rows without one fail.
- The host does not send the payload on stdin: it writes it to a temp file and passes
  `--input <path>` (the first version read only stdin and every row failed with
  `invalid input: EOF`). It also passes `--data-dir` and `--model-dir`.
- The host passes `--data-dir`; downloads are cached in `<data-dir>/subdivider-cache/` (on the
  development machine `%APPDATA%\app.map-making.local\plugins\subdivider\data\subdivider-cache\`),
  else in `%TEMP%\mma-subdivider`. Per country: `<ISO3>-ADM2.geojson`, or an empty
  `<ISO3>-ADM2.geojson.none` marker (trusted for 30 days) when geoBoundaries has no ADM2 data for it.
- All of that is the shared `scaffold/sidecar/cache.rs`, which knows nothing about geoBoundaries:
  `Cache::for_plugin` picks the folder, `put(key, write, check)` saves through a temp file and
  renames only when `check` accepts it (so a truncated download never becomes the cache), `open` and
  `remove` read and forget, `mark_missing` and `is_missing(key, ttl)` remember what does not exist.
  Keys are flattened to safe file names. It is shared, not copied: change it in `scaffold/`, and
  Weather+ uses the same file. Its tests run with each sidecar's.
- Source: `https://www.geoboundaries.org/api/current/gbOpen/<ISO3>/ADM2/` names the file; the
  simplified GeoJSON (2 to 40 MB for the countries sampled) is downloaded once. The area name is the
  feature's `shapeName`. "ADM2" is the second administrative level by definition, which is not the
  same unit everywhere (Australia: local government areas, USA: counties, Germany: government
  districts), and is not always what OpenStreetMap's level 6 would give.
- Lookup: even-odd point-in-polygon over a 0.5 degree grid of bounding boxes. A point in no polygon
  takes the nearest one within 2 km (simplified borders pull coastlines inland); beyond that it
  gets nothing. A country with no data answers every row with nothing, not a failure; a failed
  download fails that country's rows (`country data unavailable`).
- Output: `{id, secondarySubdivision}`, `{id}` when nothing is found, or `{id, error}`. Rows of one
  country are answered together, after its file is loaded.
- Measured on the development machine: 250,000 random Australian points in 1.8 s with the file
  cached; the first run per country adds the download.
- Attribution: geoBoundaries and each country's own source licence, which its API reports per
  country (seen for Australia: ABS, CC BY 4.0; USA: public domain; Germany: Data licence Germany
  attribution; Brazil: CC BY 3.0 IGO; Russia: ODbL). The geoBoundaries compilation's own terms were
  not checked. Keep the notice in the README and in `data-notice.md`.

## What was tried and dropped

- Overpass for roads: the public servers did not answer from the development machine, and OSM names
  do not match what Street View shows.
- BigDataCloud's `reverse-geocode-client` for county and locality: it is meant for browsers only
  and banned the developer's IP for server-side use. Do not use it from the plugin. Its keyed
  server-side endpoint has a small free tier (50,000 requests a month, per their pages) and was
  not used.
- Overture Maps divisions: 4.6 GB of Parquet for all area types at full resolution, with no way to
  fetch only counties without a Parquet reader.
