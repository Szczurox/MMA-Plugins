# Labelling guide (Weather+ validation data)

MMA tags say what the sky looked like in a panorama; the tests compare them with the stored
`cloudCover`. Enrich a map with **Exact dates**, then **Weather+**, tag it, and export it with MMA's
JSON export to one of the files below. Re-enrich and export again after the sidecar changes.

## Tags

At most one of these per location, exactly as written:

| Tag                  | Sky in the panorama                                | Cloud cover |
| -------------------- | -------------------------------------------------- | ----------- |
| `cc:clear`           | no clouds, or one or two in the distance           | 0-5 %       |
| `cc:almost-clear`    | a few small clouds, the rest blue                  | 5-20 %      |
| `cc:slight`          | clearly more blue than cloud                       | 20-50 %     |
| `cc:cloudy`          | about as much cloud as blue                        | 50-70 %     |
| `cc:almost-overcast` | clearly more cloud than blue, some gaps            | 70-90 %     |
| `cc:overcast`        | solid cloud, no blue (thin overcast counts here)   | 90-100 %    |
| `cc:unknown`         | you cannot judge (smoke, haze, wrong-looking time) | not scored  |

- Judge the whole sky by eye. Between two neighbours, take the one nearer the middle.
- Thin cloud counts by the sky it covers, not by how opaque it is.
- Haze and smoke are not cloud: use `cc:unknown` or no `cc:` tag.
- Other tags are ignored. The data averages a large area, so being about one step off is normal.

## Random locations (`labels-map.json`)

Spread worldwide, not cherrypicked; `test/labels.test.mjs`. Measures the error per location.

## Tracks (`tracks-map.json`)

Panos along drives; `test/tracks.test.mjs`. Finds stretches that are wrong in one go. A drive is a
chain of panos from one day, at most 40 minutes and 15 km apart. Panos captured from 2026-02-01 on
are skipped (their coverage changed after tagging).

## What the tests report

- **Extremes** (most important): `clear`/`almost-clear` read as 80 %+, or
  `almost-overcast`/`overcast` read below 20 %.
- **Moon:** cloudy-or-worse skies read as clear (the costly mistake), and clear skies found.
- How close each tag's values are; for tracks also the worst drives.
