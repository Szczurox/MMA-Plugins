# Changes

Newest first. Each released version needs a `## <version>` entry; its text becomes the
GitHub release notes.

## 0.2.0dev1

- New: the share of built-up land around each location. Run the enrichment again to fill it in on locations that already have the other values.
- New (experimental): one compact field, for other plugins, of how trees block the view toward each of the eight compass directions.
- Looks closer to the road: tree cover and heights are counted within 20 m (was 50 m) and land cover within 30 m, so trees lined up along a road in open country now show as wooded. The distances are in the settings file. Locations enriched before keep their old values until enriched again, and types may change.
- Much faster on large maps, and downloads are kept on disk so that enriching again needs none.

## 0.1.0

- Initial release: adds the tree cover, average canopy height and type of vegetation within 50 m of each location.
- The limits that decide the types can be changed in the plugin's settings.json.
- Requires Map Making App 0.13.2 or newer.
