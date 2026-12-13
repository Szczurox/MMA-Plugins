# Vegetation

What grows beside the road at each location. Needs Map Making App 0.13.2 or newer.

Enriching a location adds:

It looks **close to the road**, because that is where what blocks the view stands: trees planted
along a road count in full even when the land around them is empty.

- **Vegetation type**: one of the types below, from the 20 m of tree heights and 30 m of land cover
  around the location.
- **Tree cover within 20 m (%)**: how much of the ground there is under vegetation at least 2 m
  tall, rounded down to a whole percent.
- **Average canopy height (m)**: the average height of that vegetation, leaving out the ground
  without it. It goes by the area covered, so a large crown counts more than a small one. It is 0
  where there is none, and rounded down to one decimal.
- **Built-up land within 30 m (%)**: how much of the ground ESA WorldCover calls built-up (roofs,
  roads, paving), rounded down to a whole percent.
- **Trees in the way of the view, by direction (for plugins)**: one short piece of text for other
  plugins, not for reading: for each of the eight compass directions (north first, clockwise),
  nine percents of how much of the view out to 250 m the trees take away at 0.5, 1, 2, 3, 5, 8, 13,
  20 and 35 degrees above the horizontal. A line passes under crowns that start above it and
  loses part of its view in each tree it goes through. The Terrain plugin uses it, with the other
  values, to judge how much of the view toward a feature is blocked.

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
- It measures a small circle around the location, including the road and its verges, so the road
  itself counts as ground without trees. It does not know which way the road runs or what the camera
  can see. Land cover squares are about 10 m, so 30 m is only a few of them.
- It is a few years old and satellite based: a roadside that was cleared or planted since is wrong.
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
| **`nearby`**                          |         |                                                      |
| `treesWithinMetres`                   | 20      | How far around a location the tree height map is counted, at most 500 |
| `landCoverWithinMetres`               | 30      | How far around a location the land cover map is counted, at most 500  |
| **`obstacles`**                       |         |                                                      |
| `lookOutMetres`                       | 250     | How far out sight lines are traced over the trees, at most 500 |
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
the distances also changes what tree cover, built-up land and the types are measured over, and the
labels. Locations enriched before keep the old meaning until they are enriched again.

## Speed and downloads

A small helper program reads the two maps. It downloads only the parts near your locations, in small
pieces, many at once, and **keeps them on disk** (in the plugin's data folder, up to 2 GB, oldest
first). Locations close together share them, and so does enriching again, which then needs no
download at all. On a test of 600 locations spread at random over southern Australia, with nothing
shared, it took about 18 s from an empty cache and about 76 KB a location, and a second run took a
fraction of a second. Locations along roads share far more and cost far less. Your connection
decides the rest.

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
