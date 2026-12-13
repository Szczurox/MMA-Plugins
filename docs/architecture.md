# Plugin architecture

## Repository layout

This repository is the standalone MMA plugin workspace. Map JSON collections are
maintained outside it.

```text
MMA-Plugins/
  plugins/<id>/          one npm package per plugin
    manifest.json
    package.json
    tsconfig.json
    README.md
    CHANGES.md           per-version change log; feeds the release notes
    data-notice.md       data sources and their required wording, optional
    src/index.ts[x]      UI entry point
    src/procedure.ts     enrichment procedure, optional
    test/                procedure tests, optional
    sidecar/             Rust helper crate, optional
    build/               generated: installable runtime payload
    release/             generated: build/ + README + CHANGES.md + NOTICE.md
  scaffold/              shared build, release and dev scripts, SDK typings
    ui/map-overlay.ts    a plugin's layers on MMA's map, for interface code
    sidecar/cache.rs     on-disk download cache that sidecars include as a module
  scripts/               repo task scripts driven by the justfile
  templates/             plugin templates used by `just new`
  justfile               sync, dev, test, package, release and new recipes
  docs/                  this documentation
  .github/workflows/     the Release workflow
  .claude/rules/         implementation, verification, changelog and repository rules
```

Each plugin is independent. Shared tooling lives in `scaffold/` and is never
copied into a plugin; plugin scripts reach it through `../../scaffold/`. Shared Rust
modules for sidecars (`scaffold/sidecar/`) are the same: a sidecar includes one with
`#[path = "../../../../scaffold/sidecar/<file>.rs"] mod <file>;` in its `src/main.rs`.
`build/` and `release/` are generated and ignored by git.

## Drawing on the map

A plugin that draws on MMA's map uses `createMapOverlay` from `scaffold/ui/map-overlay.ts`, as
Terrain does:

```ts
import { createMapOverlay } from "../../../scaffold/ui/map-overlay";

const overlay = createMapOverlay({
  layers: (host) => [new PolygonLayer({ id: "mine", data: shapes /* ... */ })],
  redrawOnZoom: false, // true when the layers depend on host.getZoom()
  onClick: (info) => {}, // optional; info.object is what a `pickable` layer has under the pointer
  pointerOnObjects: true, // optional; a pointer cursor over pickable objects (getCursor; not yet seen in the app)
});

overlay.show(true); // and show(false) when the plugin is closed
overlay.redraw(); // after the data or a setting changed
```

It keeps the layers on whichever map is current (see [why](mma-behaviour.md#drawing-on-the-map)).
What to draw, when to read the map and any legend stay in the plugin. `layers` runs on every
redraw, so hand deck.gl the same data list until the data changes. A test stand-in needs
`MMA.MapHost.each`; Terrain's `test/wiring.test.mjs` has one.

## What a plugin contains

| File                   | Role                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `manifest.json`        | `id`, metadata, version, `main`, optional `procedure`, `minAppVersion` and optional `sidecar` |
| `src/index.ts[x]`      | UI entry point; calls `MMA.registerPlugin`                                                    |
| `src/procedure.ts`     | Enrichment logic run in the host's QuickJS guest                                              |
| `test/*.test.mjs`      | Tests run against the built procedure with a mocked `mma`                                     |
| `settings.json`        | Optional settings a user may edit, copied into `build/`; the plugin reads it itself           |
| `sidecar/`             | Optional Rust crate; its binary ships as `sidecar/<name>.exe` (Windows) or `sidecar/<name>`   |
| `README.md`            | Documentation, added to `release/`                                                            |
| `CHANGES.md`           | `## <version>` entries, newest first; the entry for the released version is the release notes |
| `data-notice.md`       | Data credits, written by hand; goes into the generated `release/NOTICE.md` (`build-flow.md`)  |
| `LICENSE`              | Optional, added to `release/` only (the plugin's own, else `sidecar/LICENSE`); none today     |

The plugin id is also its folder name, storage namespace and sidecar key.
Never change it casually.

## Templates

`just new <name> [template]` copies a folder from `templates/` into
`plugins/<name>/`. The templates are `basic` (UI entry only), `procedure`
(adds a procedure and a test) and `sidecar` (a procedure that calls a minimal
Rust helper). Inside copied files and file names `__ID__`, `__TITLE__` and
`__SLUG__` are replaced with the plugin id, display name and kebab-case id.
A template's `template.json` holds the description shown in the menu and is
not copied. Each template ships an `AGENTS.md` (plus a `CLAUDE.md` that imports
it) describing the template's purpose and file structure; it is copied into
the new plugin as its own contributor guide, with TODOs to replace.
