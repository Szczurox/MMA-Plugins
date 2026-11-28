# Changes

Newest first. Each released version needs a `## <version>` entry; its text becomes the
GitHub release notes.

## 0.3.2

- ERA5, the backup for what the satellite data can't answer, now comes from Google's public copy instead of Open-Meteo.
- New "Cloud data source" field shows whether each value is from Satellite or ERA5. ERA5 values are less certain.
- To add the source to locations enriched earlier, tick both Weather+ fields and enrich again.
- On coasts, ERA5 values now come from the nearest grid point, so a few differ from before.
- Values from ERA5 now download much more data.

## 0.3.1

- Much more accurate cloud cover: it now comes from NASA satellite observations (2001 on), with far
  fewer clear skies reported as overcast and the reverse. Enrich a map again to update old values.
- Recent panos (about the last three months), panos before 2001 and anything the satellite data
  cannot answer use ERA5, which replaces the ECMWF IFS forecast data used before.
- Only the small parts of the satellite data that are needed are downloaded, and they are reused
  from a cache limited to about 256 MB.
- Fixed cloud cover not being written to any location in Map Making App 0.13. Requires 0.13.2 or
  newer; older versions are no longer supported.
- The land mask cache now uses code shared with other plugins. Masks cached by earlier versions stay
  valid, so nothing is downloaded again.

## 0.3.0

- Finer cloud cover from 2017 on: capture times from 2017-01-01 now use ECMWF IFS (~9 km resolution)
  instead of ERA5 (~28 km resolution). Earlier times and rows without IFS data still use ERA5.
- Much less time per batch: the land masks are downloaded once and cached, instead of on every batch.
- Now available for Linux (x64) and macOS (Apple silicon) as well as Windows. Each system has its own
  archive, `weatherPlus-<version>-<system>.zip` on Windows and `.tar.gz` on Linux and macOS.

## 0.2.23

- First entry in this changelog. Earlier history is in the git log.
