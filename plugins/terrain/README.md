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

**Landmarks** lists the purple ones, tallest first. Click one to go there. **Only in the current
view** narrows the list to what is on screen. A long range may appear more than once.

## What counts

What rises clearly above the land around it. A 100 m hill on a plain counts. A big mountain among
equally big ones does not. It says nothing about whether a particular location can see it.

Tall city buildings can sometimes show up.

## Your map

The shapes are saved inside your map, so they stay after export and import. They take little
space (about 30 KB for 200 shapes), and each searched location gets a small mark (about 12 bytes).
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
