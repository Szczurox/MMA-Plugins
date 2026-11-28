# Labelling guide (Terrain validation data)

Labels are MMA tags on locations. Label each pano once; the tags below cover every milestone
(M1 landforms, M3 valleys, M4 water), so nothing has to be revisited later. Names (M2) need no
tags: they are checked against the named features of the golden cases (Uluru, Kata Tjuta, Mt Malinao,
Table Mountain, …).

## 1. Three maps, three exports

| Map in MMA     | Export to `validation/` | Contents                                                                           |
| -------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| terrain-m0     | `m0.json`               | ~20 panos from varied places (copies of golden locations are fine). Tags optional. |
| terrain-golden | `golden-map.json`       | the golden cases (section 5): one `golden:` tag + `tf:` tags per location          |
| terrain-labels | `labels-map.json`       | ~250 worldwide panos (section 6): `tf:` tags only                                  |

- A pano is in the golden map **or** the labels map, never both.
- The pano's saved heading, pitch and zoom don't matter. Look around the full 360° and tag everything you see in any direction; the plugin also checks all directions.
- Export with MMA's normal JSON export; tags travel in each location's `extra.tags`.

## 2. Tag format

Exactly as written: prefix, lowercase type, one space, uppercase direction.

```
tf:<type> <dir>
```

- One tag per feature you see. Two features → two tags.
- Two features of the same type in the same direction → one tag.
- `<dir>` is one of `N NE E SE S SW W NW`: the 8-point direction of the feature's **highest visible point**, read from the Street View compass. It's a compass direction (N = north), not "ahead" or "left" of the saved view. ±20° is fine.

## 3. Types

### Landforms (M1)

| Type         | Looks like                                                          | Examples                                                        |
| ------------ | ------------------------------------------------------------------- | --------------------------------------------------------------- |
| `monolith`   | single, steep, small rock rising out of flat land                   | Uluru, Sugarloaf (Rio), Devils Tower                            |
| `mesa`       | flat top, steep sides, like a table                                 | Table Mountain, Mt Conner, Monument Valley mesas                |
| `ridge`      | clearly long: a range or line of hills much longer than wide        | Alps valley walls, Andes from the plain, ridges around Erzincan |
| `peak`       | single hill or mountain, not long, not flat-topped                  | Mt Malinao, Mt Fuji, volcanic cones                             |
| `escarpment` | long wall or step where the land behind stays high (a plateau edge) | Drakensberg from below, Darling Scarp                           |

Torn between two types: pick the best fit.

### Seen from above (M3)

| Type     | When                                                                  |
| -------- | --------------------------------------------------------------------- |
| `valley` | you are on the rim looking **down** into a valley that has a far side |
| `canyon` | the same, deep with steep walls (Grand Canyon, Fish River Canyon)     |

Only from above. A valley you are standing **in** is tagged as the ridges on both sides.

### Water (M4)

| Type   | When                                                              |
| ------ | ----------------------------------------------------------------- |
| `sea`  | open sea or ocean in view: coastline, bay, sea below a cliff road |
| `lake` | a lake or reservoir clearly visible as water                      |

For water, `<dir>` is the direction of the middle of the visible water. Can't tell sea from lake: `sea` on a coast, `lake` inland.

## 4. Special tags

| Tag                    | When                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `tf:none`              | nothing at all is tagged. Always add it; an untagged location counts as unlabelled.                                              |
| `tf:skip`              | can't judge: fog, haze, dust, night, blocked view, bad pano. Left out of scoring.                                                |

`tf:none` and `tf:skip` are never combined with other `tf:` tags. A pano with only water in view is `tf:sea W`, not `tf:none`.

## 5. What counts

**Tag it** if you'd point at it and say "that hill": a landform clearly above the horizon, even far away and small, as long as you'd notice it.

**Don't tag:**

- road cuttings, embankments, the slope right beside the road;
- buildings, skyscrapers, trees, power lines (a city skyline of buildings only is `tf:none`);
- gentle bumps in rolling country where every direction looks alike;
- anything you only spot after searching;
- anything hidden behind a nearer skyline (tag only what is on the skyline);
- glimpses of water between buildings or trees, rivers, ponds, flooded fields.

**Clusters:** a group of domes or hills that reads as one mass (Kata Tjuta, the Olgas, the Bungle Bungles) gets **one** tag, in the direction of its highest point.

**Inside mountains** (alpine valley, gorge): tag the walls you see, e.g. `tf:ridge E` and `tf:ridge W`; never `tf:none` just because everything is mountains.

## 6. The golden map

Each location gets exactly one `golden:` tag **plus** its `tf:` tags.

| Tag                   | Where                                                                  | How many |
| --------------------- | ---------------------------------------------------------------------- | -------- |
| `golden:uluru`        | around Uluru (Yulara, the ring road, the last stretch of the highway), where it is in view, plus 2–3 just behind the dunes where it isn't | 5–10     |
| `golden:distance`     | one lone hill or mountain seen down a road across open ground, from where it first shows to close up (see below) | 10–15    |
| `golden:kata-tjuta`   | roads around Kata Tjuta                                                | 5–10     |
| `golden:erzincan`     | Erzincan city                                                          | 5–10     |
| `golden:malinao`      | around Malinao, Albay                                                  | 5–10     |
| `golden:alpine`       | an alpine valley floor (Switzerland, Austria, …)                       | 5–10     |
| `golden:table`        | Cape Town with Table Mountain in view                                  | 5–10     |
| `golden:buttes`       | Monument Valley                                                        | 5–10     |
| `golden:range`        | Andes or Himalaya seen from the plain                                  | 5–10     |
| `golden:scarp`        | a plateau edge seen from below                                         | 5–10     |
| `golden:flat`         | Nullarbor / Eyre Hwy                                                   | ~10      |
| `golden:rolling`      | rolling farmland (WA wheatbelt or similar)                             | ~10      |
| `golden:forest`       | flat forest road (Finland, Sweden)                                     | ~10      |
| `golden:city`         | city centre with tall buildings                                        | 5–10     |
| `golden:north`        | Norway or Iceland                                                      | 5–10     |
| `golden:antimeridian` | Fiji, near ±180°                                                       | 5–10     |
| `golden:coast`        | coastal road with open sea in view (these carry `tf:sea <dir>`)        | 5–10     |

**`golden:distance`** measures how far away a feature is still found. Pick any lone feature you can watch appear as you drive toward it, with nothing in between hiding it (a volcano across farmland or desert, a monolith across a plain). Place panos every ~5 km from beyond the point where it first shows, tighter around that point, and 3–4 close up. Panos where it isn't visible yet are `tf:none` (or whatever else is there): they mark where it appears.
## 7. The labels map

About **250 panos**:

- ~100 **random** locations from worldwide coverage, labelled as they come (most will be `tf:none`; they measure false alarms);
- ~150 **chosen** across terrain kinds: deserts, mountain ranges, alpine valleys, rolling farmland, forests, cities, coasts, lakes, canyon rims, high latitudes, volcanic islands;
- no region more than ~15 % of the total.

## 8. Examples

| Pano                                           | Tags                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| Lasseter Hwy, Uluru ahead                      | `golden:uluru`, `tf:monolith NE`                                    |
| Near Uluru, hidden behind a dune               | `golden:uluru`, `tf:none`                                           |
| Swiss valley floor, lake ahead                 | `tf:ridge E`, `tf:ridge W`, `tf:lake S`                             |
| Cape Town street, Table Mountain behind houses | `tf:mesa S`                                                          |
| Range to the north, single cone to the SW      | `tf:ridge N`, `tf:peak SW`                                          |
| Great Ocean Road, cliffs, sea to the south     | `tf:sea S`                                                          |
| Grand Canyon viewpoint                         | `tf:canyon N`                                                       |
| Kata Tjuta from the road                       | `tf:peak W` (one tag for the whole cluster) |
| Manhattan street                               | `tf:none`                                                           |
| Finnish forest road                            | `tf:none`                                                           |
| Fog                                            | `tf:skip`                                                           |

## 9. Before the full run

Label ~10 panos, export, and have them checked (tag spelling, ambiguities) before doing the rest.
