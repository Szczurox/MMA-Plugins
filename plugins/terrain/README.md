# Terrain

**Work in progress.** Colours the mountains, ridges, rocks and hills that stick out around your
locations, right on the map. Needs MMA 0.13.2 or newer.

## Use

1. Open **Terrain** from the plugin menu.
2. Press **Find around ... locations**.
3. Look at the map:

| Colour     | Meaning                                                 |
| ---------- | ------------------------------------------------------- |
| **Yellow** | sticks out                                              |
| **Orange** | stands out clearly                                      |
| **Red**    | stands out strongly                                     |
| **Purple** | a landmark: tall and rising from much lower land around |

**Show on map** turns the colours on and off. **Search up to** sets how far from your locations to
look; small hills only count when close, tall mountains from farther away.

**Search part of a map:** select an area in MMA and the search narrows to the selected locations.
You can switch back under **Search around**. Searching all locations replaces what is stored;
searching a selection only adds to it.

The bar shows how many of the map's locations have been searched, whether or not anything was
found near them. Search again when it drops, for example after adding locations.

**Landmarks** lists the purple ones, tallest first. Click one to go there, and to select the
locations that see it (see below). **Only in the current view** narrows the list to what is on
screen. A long range may appear more than once.

## Which locations see a feature

1. Find features first (above).
2. Press **Find who sees them**. For every location it works out which of the features it can
   probably see, and stores the likeliest few on the location, each with a percent.
3. **Click a feature on the map**, or choose a landmark in the list. The locations that see it are
   selected in MMA's own selection, in place of what was selected, so you can use them like any
   other selection. The chosen feature gets a white outline.
4. The slider **Select locations at least this sure to see a feature** sets the percent a
   location needs (40% to 100%, 85% to start with). Moving it selects again.

The percent is how sure it is that the location sees **some part** of the feature. A feature is
checked at its summit and at a grid of points over its highest colour; the best of them counts,
with the curve of the Earth. A sight line that just touches the ground is 100%, and one that
passes 8 m or more below it is 0%, with a slope between, because the elevation data is only good
to a few metres. Where the Vegetation plugin has been run on the locations, the trees and
buildings close to the road take away part of the view, but only of what they could hide: a far
hill only a degree or two above the horizon is hidden by trees about 20 m away, while a mountain
right beside the road, standing far above the treeline, is seen over them. Bush lower than the
camera (2.5 m) hides nothing. With the Vegetation plugin's **trees in the way of the view** field
(tick it when enriching, and run it again if your locations were enriched with an older version),
it traces sight lines over the trees toward the feature, out to 250 m: the trunks leave room under
the crowns, and each crown a line passes through hides part of the view. So a road with trees along
both sides and open land beyond is not mistaken for open ground, and a clearing on one side is not
judged by the forest on the other. Without it the tree cover around the location is used, which
does not know the direction. The sidebar says how many locations had the field. The
height data is in whole metres, so this is rough: if bushy roadsides still look too sure, raise the
slider. Without Vegetation values none of this is counted, so more locations look sure than
really are.

It is an estimate. The elevation data cannot show trees, fences or buildings close to the camera
(nothing within 300 m is treated as blocking), it is only as exact as 90 m squares, and a location
standing in a clearing of a forest may see more than its percent says. Check a few on the map.

## What counts

What rises clearly above the land around it. A 100 m hill on a plain counts. A big mountain among
equally big ones does not. Whether a particular location can see it is worked out separately,
above.

Tall city buildings can sometimes show up.

## Your map

The shapes are saved inside your map, so they stay after export and import. They take little
space (about 30 KB for 200 shapes), and each searched location gets a small mark (about 12 bytes).
A location that sees features also stores them: about 15 bytes for each, at most eight.
Each shape is stored on one of your locations; if you delete it, another takes over. To undo such a
deletion, press Undo twice. If shapes go missing, run the search again. **Remove terrain data**
takes everything out.

## Downloads

Elevation data is downloaded the first time an area is searched and kept for next time, up to
5 GB. Expect a few seconds per area once downloaded; the first search of a map spread over many
places can take several minutes.

## Data

The terrain shapes are made from the Copernicus DEM, GLO-90:

> produced using Copernicus WorldDEM™-90 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH
> 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved

> The organisations in charge of the Copernicus programme by law or by delegation do not incur any
> liability for any use of the Copernicus WorldDEM™-90

If you share maps that contain terrain shapes, keep these notices with them. The licences of the
data and of the libraries the helper uses are in `NOTICE.md`.
