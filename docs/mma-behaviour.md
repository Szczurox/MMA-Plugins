# How MMA behaves

Facts about Map Making App that plugins here depend on and that are easy to guess wrong. For which
functions exist and their types, see [`scaffold/types/API.md`](../scaffold/types/API.md) and
`mma.d.ts`.

**Applies to MMA 0.13.2** ([`ccmdi/mma`](https://github.com/ccmdi/mma) at tag `v0.13.2`).

## How to use this file

Trust a fact here without checking it again, as long as the plugins still target the version above.
Each section says how its facts were checked:

- **Source:** read in MMA's code at that tag. The files are named so you can find them again. This
  shows what the code does; it does not mean anyone tried it in the app.
- **App:** also seen in the running app.
- **Notes:** taken from a plugin's own notes and not checked again for this file.

Something you need that is not here: check it, then add it with how you checked. A fact that turns
out wrong: correct it here. When the target MMA version changes, recheck the sections you rely on
and update the version above. One file can be read with:

```powershell
gh api -H "Accept: application/vnd.github.raw" "repos/ccmdi/mma/contents/<path>?ref=v0.13.2"
```

## Enrichment

Source: `app/src/lib/sv/providers.ts` (`enrichRuns`), `app/src/lib/data/fieldDefs.ts`,
`app/src/lib/data/provider.ts`, `app/src-tauri/src/procedure/engine.rs`.

**What the user ticks**

- Each key in a provider's `fieldDefs` is its own checkbox. `defaultOff` on the provider leaves all
  of its fields unticked by default.
- Ticking a field also fetches the enrichment fields its provider `requires`, and theirs in turn. A
  provider that runs only for that reason fills gaps and never overwrites, even in a forced run.
- A provider with `fieldDefs` and no field to produce does not run.
- `cfg.fields` holds the fields this run wants from the provider.

**Which locations are worked**

- A location is skipped only if it already has **every** field in `cfg.fields`, unless the run is
  forced. If one of them is missing, the whole location is sent.
- A location missing a `requires` field is failed by MMA and never reaches the procedure.
- MMA **saves everything the procedure returns**, including fields that are not in `cfg.fields`.
  Leaving out unwanted fields is the procedure's job. Fields that must stay consistent with each
  other should be returned together, even when only one is ticked.

**Running**

- Providers run at the same time. One waits only for providers in the same run that write a field it
  `requires`.
- Results are saved as each page of up to 10,000 locations finishes. Cancelling keeps the batches
  already completed.
- A whole run is **one undo step**.
- If a value a result was computed from changes while the run is going, the result is not saved.
- By default a provider runs one copy of its procedure per logical CPU (at most 64). Set
  `instances: 1` if it must not run beside itself, as for a heavy sidecar. There are never more
  copies than batches, so a `run` procedure with a large chunk size works a small map in **one**
  copy. Each copy is its own thread.
- For a `map` procedure, the chunk size is only an upper limit; MMA may cut batches smaller. A
  `run` procedure gets the declared size.
- `dedupeBy` supports only `panoId`.
- Registering a provider id that is already registered does nothing.

## Values are cleared when their inputs change

Source: `app/src-tauri/src/procedure/registry.rs`,
`app/src-tauri/src/store/engine/dependents.rs` and `mutations.rs`,
`app/src-tauri/crates/algebra/src/lib.rs` (`Dependents`). Not tried in the app.

`requires` does more than order a run. MMA treats **every field a provider writes as computed from
every field it requires**.

- When an edit changes the value of a required field, MMA clears that provider's fields on that
  location, and then whatever was computed from those.
- This applies to any edit, from the user, a plugin or another provider.
- Fields that the same write sets are kept. Writing the same value again clears nothing.
- It covers location columns too, such as `lat`, `lng` and `panoId`. The columns themselves are
  never cleared.

Here, that means a new `cloudCover` value clears Moon's `moonVisibility`, and a new `datetime`
clears what Moon and Weather+ computed. So list in `requires` only what the result really depends
on.

## Procedures

Source: `app/src-tauri/src/procedure/quickjs.rs` and `engine.rs`,
`app/src/lib/data/procedureHost.ts`.

**Entry points**

- A module that exports `run` is a `run` procedure; otherwise it must export `map`. `query` is
  optional.
- Only `run` and `query` may call `mma.fetch`, `mma.panos` and `mma.sidecar`; in `map` they throw.
- Exporting `configure` or `request` makes MMA reject the module.
- `run` and `map` receive `(rows, { fields, force, config })`. A `config` declared as JSON text
  arrives parsed, and is `null` if it did not parse.
- An `async` entry point works if everything it awaits resolves by itself.

**What the sandbox has**

- Procedures run in QuickJS, with no DOM and no Node. Memory is limited to 512 MB and the stack to
  1 MB.
- MMA adds `TextEncoder`, `TextDecoder` (UTF-8 only), `btoa`, `atob` and `console` (which writes to
  MMA's log).
- `mma` calls are synchronous. Besides the three above there are `log`, `tz`, `classify`,
  `neighbors`, `progress`, `fail`, `emit` and `aborted`.
- `mma.fetch` takes one request or a list, and a list runs concurrently. A single request that
  cannot be made throws; in a list it comes back with `status: 0`.
- `mma.sidecar(plugin, command, payload, onLine)` returns all output lines and calls `onLine` as
  each arrives. Calling `mma.sidecar` from inside `onLine` throws.

**Network and queries**

- All copies of one provider run share its requests in flight: the declared `inflight`, 48 if none
  (at most 1024). A longer list is queued and the next request starts as one finishes, but
  `mma.fetch` **returns only when the whole list has answered**. Without a declared `retry`, 408,
  425, 429, 500, 502, 503 and 504 get 3 tries, the wait starting at 2 s and doubling. A request
  times out after 30 s. Source: `app/src-tauri/src/net/fetch.rs`.
- In a procedure, an `mma.fetch` reply's `body` is bytes (a `Uint8Array`), and a request may set
  its own headers, such as `Range`. So binary files can be read in pieces. App: Vegetation
  enriched this way (the user, 2026-11-30), at about 60 a second on sorted points but about 20 on
  a whole map: each copy gets 24 rows in map order and shares nothing with the others (measured
  2026-12-13, outside MMA: 3.4 requests and 92 KB a location, limited by round trips). Vegetation
  0.2.0 hands large batches to a sidecar with a disk cache instead. Not tried in the app yet: a
  `run` procedure with `instances: 1` and batches of 2000 calling `mma.sidecar` (the template's
  pattern).
- The interface can call a procedure's `query` export with
  `commands.procedureQuery(decl, input, runId)` (`scaffold/types/mma.d.ts`, `engine.rs`). Not
  tried in the app.

**Results**

- Return a list of objects, each with a numeric `id` and the location fields to change, usually
  `{ id, extra }`.
- An unknown key **fails the whole batch**, not just that row, with a warning in MMA's log. This
  includes the old `{ id, patch }` shape. A thrown error also fails the batch.

## Saved data, export and undo

**Location data.** Source: `app/src-tauri/crates/algebra/src/lib.rs` (`merge_patch`).

- Writing `extra` merges it (JSON merge patch, RFC 7396): other keys stay, and `null` removes a key.

**Export and import.** Source: `app/src-tauri/src/io/export.rs` and `import.rs`.

- A JSON export can carry each location's `extra`. It is left out if the chosen export options drop
  app data.
- The map's own `extra` in the file holds only records for tags and other named values, and field
  definitions. **Map storage (`MMA.mapStorage`) and other map settings are not exported.** A newly
  imported map's `extra` starts with only the field definitions.
- CSV export holds only latitude and longitude. GeoJSON holds points and tag names.
- So data that must survive export and import belongs in location `extra`.

**Undo.** Source: `app/src-tauri/src/store/engine/history.rs`.

- A new undo step clears redo. By Terrain's notes, one `Edit` call is one step.
- So a plugin that **repairs data after any change traps Undo**: undoing makes it repair again, which
  adds a new step. Repair only after a kind of change that Undo does not bring back, as Terrain does
  after deletions. Details are in [Terrain's plan](../plugins/terrain/PLAN.md), section 5.

**Change events.** Source: `scaffold/types/mma.d.ts` (`ChangeEvent`); the second point is from
Terrain's notes.

- `store:change` identifies locations by id and does not carry their data.
- A plugin that needs the data of deleted locations must have loaded it beforehand.

## Plugin files

Source: `app/src/plugins/index.ts` (`loadUserPlugin`), `app/src-tauri/src/plugins/user.rs`,
`app/src-tauri/src/net/proxy.rs`, `app/src/lib/data/provider.ts`. Not tried in the app.

- MMA reads a plugin's script with `fetch(mmaBufUrl(<data folder>/plugins/<id>/<main>))`, the data
  folder from `cmd.getDataLocation()`, and imports it from a blob. So it cannot load other files by
  relative path, but both functions are in `MMA`, so it can read them the same way.
- MMA awaits that import, so a top-level `await` finishes before `activate` runs. Registrations made
  after an `await` inside `activate` are not taken back when the plugin is deactivated (`scope.ts`).
- A provider's `procedure.config` object reaches every batch as `cfg.config`, unless a run gives its
  own.
- **A marketplace install or update downloads only `manifest.json`, the `main` script and the
  procedure** (plus a sidecar). Any other file is missing there.

## Sidecars

Source: `app/src-tauri/src/plugins/sidecar.rs`.

- MMA runs sidecars on `windows-x64`, `linux-x64` and `macos-arm64`. Intel Macs are not supported.
- The program is `<plugin>/sidecar/<name>` (`.exe` on Windows), and it runs from that folder.
- It is started as `<program> <command> --input <file> --model-dir <dir> --data-dir <dir>`. `--input`
  is a temporary file with the payload, present when there is one and deleted afterwards. **stdin is
  closed.**
- `--data-dir` is `<plugin>/data`. Keep caches there: when MMA installs a new sidecar it replaces the
  whole `sidecar` folder.
- For a command that runs once per request, each line on stdout is a result and a non-zero exit code
  is an error. stderr goes to MMA's log.
- Commands listed in `manifest.sidecar.serve` use one long-running process, started with the command
  `serve`. It must print `{"port": <number>}` as its first line within 30 seconds, then takes
  `POST http://127.0.0.1:<port>/<command>`. It is given `--idle-secs 600`. A plugin cannot request
  `serve` itself.
- Cancelling a request from the interface kills its process if it runs once per request (not the
  long-running one). All sidecars are killed on map close and app exit. By the code, cancelling an **enrichment** does not kill the sidecar its procedure started (not
  tried in the app). Keep each batch short.

## Drawing on the map

Source: `app/src/lib/map/mapHost.ts`, `googleHost.ts`, `maplibreHost.ts`,
`app/src/components/editor/map/MapEmbed.tsx`; MMA's own Sun Position and Heatmap plugins. Not
tried in the app.

- A plugin draws with deck.gl on a surface from the map host's `createDeckOverlay()`. The surface
  has only `setProps` and `finalize`. We found no higher-level way for a plugin to add a map layer.
- The vector map and the other map types use different engines. Switching between the two kinds
  **destroys the map host, which finalizes every surface on it**, and makes a new one. A surface
  made once, after `waitForMapHost()`, is lost for good.
- `MMA.MapHost.each(attach)` runs `attach` on the current map and on each one that replaces it, and
  runs what `attach` returned when its map goes. It returns a function that stops it. Listeners
  added with `host.on` belong to one host too.
- Plugins here use [`createMapOverlay`](architecture.md#drawing-on-the-map), which does this.
- `host.getZoom()` uses Google's scale on both engines: the world is 256 px wide at zoom 0.

## Selections and clicks on the map

Source (read 2026-12-13 at `v0.13.2`): `app/src-tauri/src/selections/tree.rs` (`SelectionOp::apply`),
`app/src/store/selections.ts`, `app/src/lib/map/googleHost.ts` and `maplibreHost.ts`, and the typings.
**Not tried in the app.** Terrain 0.3.0 relies on all of it.

- **A plugin can set MMA's own selection.** `MMA.Edit.selections({ kind: "set", selections: [...] })`
  replaces the whole list of selections with the ones given; `[]` clears it. Build one with
  `MMA.selection({ type: "Locations", locations: ids, name })`. `{ kind: "add", ... }` adds to the
  list instead (an equal selection replaces itself), `remove` takes keys, `toggle` flips one. It is
  an edit on the selections timeline, so it can be undone there. `MMA.addSelection(...selectors)` is
  shorthand for `add`.
- The label of a `Locations` selection is its `name`, or "Selection" without one. Its key comes from
  a hash of the ids, so the same ids give the same selection.
- **`{ type: "Selected" }`** is whatever the list of selections picks out now. This is why
  `useSelectorPick` turns to the selection once one exists.
- **A click on the map reaches a plugin.** `createDeckOverlay().setProps({ onClick })` is passed to
  deck.gl on the Google and the MapLibre engine; both pick within 2 px. With `pickable: true` on a
  layer, `info.object` is the datum under the pointer (else it is empty). Terrain uses it. Not
  known: whether MMA's own map click (adding or selecting a location) also happens on that click.
  `createMapOverlay` takes an `onClick`.
- `MMA.Query.read(selector, { kind: "columns", fields })` gives `null` where a location lacks a
  field, from the typings. Not known: what it does with a field no plugin has registered, which is
  why Terrain asks again for the ids and positions only if the first read throws. It also says an
  "interned" field's column holds lists of value ids, not values; that is why Terrain stores its
  links as an array holding one object (like its features), never an array of plain strings, and
  reads only numbers from Vegetation's fields.

## Interface

- **Menu buttons.** A plugin gets one in the editor only if it registers a `sidebar` or a `modal`;
  without those, a location panel, a layer or a header item, MMA's marketplace calls it
  "Enrichment only". Source: `app/src/plugins/PluginPanels.tsx`, `registry.ts`
  (`isBackgroundPlugin`), `app/src/components/dialogs/PluginMarketplace.tsx`.
- **Tall sidebars get squashed.** `.plugin-sidebar__body` is a flex column, so sections shrink and
  cut off their content. Give its children `flex-shrink: 0`, as in
  [`terrain.css`](../plugins/terrain/src/terrain.css). Source:
  `app/src/components/primitives/Sidebar.tsx`, `app/src/styles.css`. App: the problem was seen; the
  final fix has not been confirmed there.
- **`useSelectorPick()`** chooses between the selection and all locations only when first mounted.
  It does not switch when the selection changes later. Source: `app/src/store/selectorPick.ts`.
- **Plugin lifetime** (Notes, Terrain): `activate` runs when a map opens, and the cleanup it returns
  runs when the map closes.
- **Viewer buttons** (Notes, [Pointer](../plugins/pointer/AGENTS.md)): there is no API for adding
  them. Pointer copies the screenshot button, which breaks if MMA's markup changes. Its notes also
  cover moving the camera and finding the open location.

## Not yet confirmed in the app

Check these in MMA when you get the chance, then update their section:

- values being cleared when an input changes;
- what happens to a running sidecar when an enrichment is cancelled;
- the sidebar fix;
- plugin layers staying after a switch between the vector map and another map type;
- a plugin reading its own `settings.json` (Vegetation shows a warning when it cannot);
- Terrain selecting locations with `Edit.selections` and reading a click on the map, and reading
  Vegetation's fields (see "Selections and clicks on the map");
- Terrain's open checks, listed in [its plan](../plugins/terrain/PLAN.md), section 7.
