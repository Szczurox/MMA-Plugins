# Changes

Newest first. Each released version needs a `## <version>` entry; its text becomes the
GitHub release notes.

## 0.3.0dev1

- New (experimental): work out which locations can see each feature. Click a feature on the map, or choose a landmark in the list, to select the locations that see it in the map's own selection.
- New (experimental): with the Vegetation plugin's values on the locations, trees and built-up land beside the road count against what a location can see. With its new "trees in the way of the view" field, sight lines are traced over the trees toward the feature, so the trees on that side of the road are the ones that count.
- New: clicking the chosen feature again lets go of it and clears the selection, and features show a pointer when you hover over them.
- Fix: a landform that crosses a degree line, and so is drawn as two halves, is now chosen and selected as one feature.

## 0.2.1

- Fixed the colours disappearing, and the in-view landmark list no longer updating, after switching between the vector map and another map type.

## 0.2.0

- Colours the landforms that stick out around your locations on the map, such as mountains, ridges and hills.
- Colours run from yellow to red by how much something stands out from the land around it; purple marks major landmarks, which you can browse in a list.
- Search all locations or only the selected ones. Results are saved in the map.
- Requires Map Making App 0.13.2 or newer.

## 0.1.0

- Initial release.
