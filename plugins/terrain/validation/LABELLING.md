# Labelling guide (Terrain test locations)

`labels-map.json` is an MMA export of places used to try the plugin. No labelling is needed to
tune it: judge the shapes on the map, and when one is wrong, note the place (a location there is
enough).

The existing tags say what stands out as seen from each panorama, as `tf:<type> <dir>`
(`monolith`, `mesa`, `ridge`, `peak`, `escarpment`; `valley`, `canyon`, `sea`, `lake`), with
`<dir>` an 8-point compass direction, plus `tf:none` and `tf:skip`. The plugin does not read them.
They stay for the later step that works out what each location can see.
