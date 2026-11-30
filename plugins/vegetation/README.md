# Vegetation

What grows beside the road at each location. Needs Map Making App 0.13.2 or newer.

Enriching a location adds:

- **Vegetation type**: one of the types below, for the 50 m around the location.
- **Tree cover within 50 m (%)**: how much of the ground there is under vegetation at least 2 m
  tall, rounded down to a whole percent.
- **Average canopy height (m)**: the average height of that vegetation, leaving out the ground
  without it. It goes by the area covered, so a large crown counts more than a small one. It is 0
  where there is none, and rounded down to one decimal.

Tick the fields when enriching a map. The plugin has no panel of its own. Moving a location removes
these values; enrich it again to get new ones.

## The types

| Type            | Roughly                                                     |
| --------------- | ----------------------------------------------------------- |
| Low forest      | at least 50% tree cover, average height under 4.5 m         |
| Forest          | at least 50% tree cover, 4.5 to under 14 m                  |
| Tall forest     | at least 50% tree cover, 14 m or more                       |
| Low woodland    | 2% to under 50% tree cover, under 4.5 m                     |
| Woodland        | 2% to under 50% tree cover, 4.5 to under 14 m               |
| Tall woodland   | 2% to under 50% tree cover, 14 m or more                    |
| Shrubland       | mostly shrubs, or open land with more than a few of them    |
| Grassland       | grass, with very few trees or shrubs                        |
| Bare ground     | next to no trees or shrubs, and little grass                |
| Mangroves       | mangrove forest                                             |
| Farmland        | land sown and harvested                                     |
| Built-up        | buildings, roads and other structures                       |
| Wetland         | land with low plants that is often flooded                  |
| Moss and lichen | tundra-like ground                                          |
| Snow and ice    | all year                                                    |
| Water           | at least 90% of the circle is water                         |

## How the type is chosen

It uses two satellite maps: a **land cover map**, which says what kind of ground each square of
about 10 m is, and a much finer **tree height map**.

1. If at least 90% of the circle is water, it is **Water**. Otherwise water is left out.
2. The land cover map's most common kind of land is looked at. **Farmland, built-up, mangroves,
   wetland, moss and lichen, or snow and ice** is the type straight away. The tree cover still shows
   any trees there.
3. If it is **trees, shrubs, grass or bare ground**, the tree height map decides how wooded the
   place is, because the land cover map misses scattered trees.
4. With **2% tree cover or more**:
   - **Shrubland** if shrubs are more than 50% of the land cover map's shrubs and trees together.
   - Otherwise **forest** from 50% tree cover and **woodland** below that, each low, regular or
     tall by its average height.
5. With **less than 2% tree cover**, the first of these that fits:
   - **Shrubland**: the land cover map has shrubs or trees on at least 10% of the land, or the
     height map finds vegetation of 1 m or more on at least 2% of the circle.
   - **Grassland**: the land cover map has grass on at least 40% of the land.
   - **Bare ground**: everything else.

## What it can and cannot tell you

- Tree heights are **estimates from satellite imagery**, and the land cover map is from 2021.
  Neither may match the date of a panorama.
- **Small, scattered shrubs are often missed by both maps.** A shrubby place can read as
  Grassland or Bare ground, and a road through such country can switch between Shrubland and
  Grassland although it looks the same all along. There, trust Shrubland more than the others.
- The tree height map also misses some thin trees.
- It goes by height, so tall shrubs count as tree cover. Anything under 2 m does not.
- It measures a circle around the location, including the road and its verges. It does not know
  which way the road runs or what the camera can see.
- Where there is no tree height map, there is no tree cover, and no type for places that would
  need it. In the open sea there is neither.
- The limits were tuned by eye on a small number of panoramas, mostly in Australia. Check the types
  where you know the land.

## Changing the limits

The numbers are in **`settings.json`**, in the plugin's folder inside MMA's plugins folder:

- Windows: `%APPDATA%\app.map-making.local\plugins\vegetation`
- macOS: `~/Library/Application Support/app.map-making.local/plugins/vegetation`
- Linux: `~/.local/share/app.map-making.local/plugins/vegetation`

Edit it, restart Map Making App, then enrich your locations again. **Updating the plugin replaces
the file**, so keep a copy of your changes.

Percentages are written as such: `2` is 2%. A setting that is missing or unusable keeps its
built-in value, and a message says so when the plugin starts. The same happens to the whole file if
it cannot be read, for example after a missing comma.

| Setting                               | Default | What it is                                           |
| ------------------------------------- | ------- | ---------------------------------------------------- |
| `radiusMetres`                        | 50      | How far around a location is looked at, at most 500  |
| **`water`**                           |         |                                                      |
| `fromPercent`                         | 90      | Water from this much water                           |
| **`treeCover`**                       |         |                                                      |
| `countsFromHeightMetres`              | 2       | From this height something counts as tree cover      |
| **`woodlandAndForest`**               |         |                                                      |
| `woodlandFromTreeCoverPercent`        | 2       | Woodland from this tree cover                        |
| `forestFromTreeCoverPercent`          | 50      | Forest instead, from this tree cover                 |
| `lowBelowAverageHeightMetres`         | 4.5     | Low woodland or forest below this average height     |
| `tallFromAverageHeightMetres`         | 14      | Tall woodland or forest from this average height     |
| **`shrubland`**                       |         |                                                      |
| `overTreesAbovePercent`               | 50      | At woodland tree cover or more: Shrubland if shrubs are more than this share of shrubs and trees together. At 100 never |
| `fromShrubsAndTreesPercent`           | 10      | Below woodland tree cover: Shrubland from this much shrubs and trees on the land cover map |
| `fromLowVegetationPercent`            | 2       | Below woodland tree cover: or from this much low vegetation on the height map |
| `lowVegetationCountsFromHeightMetres` | 1       | From this height something counts as low vegetation  |
| **`grassland`**                       |         |                                                      |
| `fromGrassPercent`                    | 40      | Below woodland tree cover and not Shrubland: Grassland from this much grass, otherwise bare ground |

Heights in the height map are whole metres, so a height setting of 0.7 does the same as 1. Changing
`radiusMetres` also changes what tree cover and height are measured over.

## Speed and downloads

Only the parts of the two maps near your locations are downloaded, in small pieces, and nothing is
kept on disk. Locations close together share many of them. As a guide, 323 locations about 2 km
apart along two highways took about 21 MB (about 65 KB each). Widely spread locations take more
each, so a large map of them can reach gigabytes, and enriching it again downloads them again.

It works on many locations at once, using up to one thread per processor core and up to 48
downloads at a time, so **expect high processor use** during a run. One computer with 12 threads
did about 60 locations a second, with the processor fully busy. Yours may differ.

## Data

- Tree heights: Meta and World Resources Institute (WRI), 2026, Version 2 High Resolution Canopy
  Height Maps (CHMv2). Source imagery for CHM © 2016 [Vantor](https://vantor.com/product/vivid/mosaic/).
  Licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  [Dataset](https://registry.opendata.aws/dataforgood-fb-forestsv2/).
- Land cover: © ESA WorldCover project / Contains modified Copernicus Sentinel data (2021)
  processed by ESA WorldCover consortium. Licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  [ESA WorldCover 10 m 2021 v200](https://doi.org/10.5281/zenodo.7254221), read from its
  [public copy on AWS](https://registry.opendata.aws/esa-worldcover-vito).

The plugin turns both into the share of tree cover, its average height and a type for the ground
around each location.
