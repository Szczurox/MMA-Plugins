# Subdivider

Adds place names to each pano when MMA's own enrichment stops at country and
primary subdivision:

| Field                 | Meaning                                                             |
| --------------------- | ------------------------------------------------------------------- |
| Secondary subdivision | The second-level administrative area the pano is in (the county)    |
| Locality              | The city, town or village in the pano's Street View description     |
| Road                  | The street name Street View shows on the pano's first link          |

There are two enrichment options: "Subdivider: county" and "Subdivider: locality and road".
A field is left empty when no name is known for the pano. Nothing is guessed.

## County

Looked up offline from the country's second-level boundaries, so it is fast (hundreds of
thousands of panos take seconds) and needs no account or key.

- The first time a country appears, its boundary file (2 to 40 MB) is downloaded once from
  [geoBoundaries](https://www.geoboundaries.org) and kept in MMA's data folder, so later runs
  need no network.
- "Second level" means what it says: local government areas in Australia, counties in the USA,
  and so on. It follows each country's own structure and is not always the unit OpenStreetMap
  calls a county.
- The boundaries are simplified, so a pano right on a border can land in the neighbouring area.
  A pano just offshore or on a coast takes the nearest area within 2 km.
- A country with no second-level data in geoBoundaries gets no county.
- The pano's country must be known first, which MMA's metadata enrichment sets.

## Locality and road

Both are read from Street View's own metadata for the pano, 50 panos per request, so a large
map is quick:

- Only official Google coverage has them; user-uploaded and special-collection panos get nothing.
- Some areas, many rural ones, have no street labels, so those panos get a locality but no road.
- A pano whose description is a single name with no region (for example `Bangkok`) gets no
  locality, because it could just as well be a street.
- The pano id must be resolved first, which MMA's pano resolution does.

Needs an internet connection (for the first download of each country and for Street View).

## Data and attribution

County boundaries are from [geoBoundaries](https://www.geoboundaries.org) (William & Mary
geoLab), each country's data under its own source licence, for example the Australian Bureau of
Statistics (CC BY 4.0), the USA (public domain), Germany (Data licence Germany - Attribution) and
Russia (Open Database Licence). See geoBoundaries for each country's source and terms.

## Install

Extract the archive for your system into MMA's plugins folder, then run enrichment and tick the
Subdivider fields.
