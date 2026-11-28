# MMA plugins

Plugins for [Map Making App](https://github.com/ccmdi/mma).

## Plugins

| Plugin                                | Purpose                             | Download                                                                                 |
| ------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| **[Moon](plugins/moon/)**             | Moon position, phase and visibility | [Download](https://github.com/Szczurox/Geoguessr/releases?q=moon-v&expanded=true)        |
| **[Pointer](plugins/pointer/)**       | Pan Street View to a target         | [Download](https://github.com/Szczurox/Geoguessr/releases?q=pointer-v&expanded=true)     |
| **[Subdivider](plugins/subdivider/)** | County, locality and road names     | [Download](https://github.com/Szczurox/Geoguessr/releases?q=subdivider-v&expanded=true)  |
| **[Terrain](plugins/terrain/)**       | Map overlay of standout landforms   | [Download](https://github.com/Szczurox/Geoguessr/releases?q=terrain-v&expanded=true)     |
| **[Weather+](plugins/weatherPlus/)**  | Cloud cover (satellite and ERA5)    | [Download](https://github.com/Szczurox/Geoguessr/releases?q=weatherPlus-v&expanded=true) |
|                                       |                                     |                                                                                          |
| **Bundle**                            | **All plugins in one zip**          | **[Download](https://github.com/Szczurox/Geoguessr/releases/tag/bundle)**                |

Each plugin has its own `README.md`; Download opens its releases, newest first.
All of them need Map Making App 0.13.2 or newer.

- **Moon**'s visibility verdict needs cloud cover, from Weather+ or the upstream Weather plugin.
- **Pointer**'s Moon target needs the Moon plugin and locations enriched with it.
- Disable the MMA Weather plugin for cloud cover while **Weather+** is on: both write the same field.

## Install

1. Download a plugin, or the bundle. Subdivider, Terrain, Weather+ and the bundle have one
   archive per system: `windows-x64` (`.zip`), `linux-x64` or `macos-arm64` (`.tar.gz`). Moon and
   Pointer have a single `.zip`.
2. Extract it into MMA's plugins folder, so that `plugins/<id>/manifest.json` exists:
    - Windows: `%APPDATA%\app.map-making.local\plugins`
    - macOS: `~/Library/Application Support/app.map-making.local/plugins`
    - Linux: `~/.local/share/app.map-making.local/plugins`
3. Reload MMA. To update a plugin, close MMA first and extract the new version over the old one.

Data and library credits are in each download's `NOTICE.md`, where the plugin needs one.

## Development

Tasks run from the repository root with [just](https://github.com/casey/just)
and Node.js. A plugin's dependencies install automatically the first time a
recipe touches it. Subdivider, Terrain and Weather+ have a native helper (a
sidecar), so building them also needs [Rust](https://rustup.rs) and a C
compiler; see [the build flow](docs/build-flow.md#sidecars).

```powershell
just sync [plugin...]         # build (Rust sidecar included) and install into %APPDATA%\app.map-making.local\plugins\<id>
just dev [plugin...]          # watch and sync on every change until Ctrl+C (uses the last built sidecar)
just test [plugin...]         # run plugin tests, including each sidecar's Rust unit tests
just package [plugin...]      # build, assemble <plugin>/release/ and zip into dist/ (per platform for plugins with a sidecar)
just release [--dry-run]      # start the Release workflow by hand (a push to main starts it automatically)
just new <name> [template]    # create plugins/<name> from templates/ (basic, procedure, sidecar)
```

Plugin names are optional; without them a recipe covers every plugin, so
`just sync moon pointer` syncs only those two. Reload MMA after a sync, and
close it first if a plugin's sidecar executable is in use.

A single plugin can also be driven from its own folder with `npm run build`,
`npm test` or `npm run dev`. `build/` is the installable payload and `release/`
adds the README, CHANGES.md and, where needed, a notices file for distribution;
both are generated and ignored by git.

To release, raise a plugin's version in its `manifest.json` (and the sidecar's, if
the helper changed), add a `CHANGES.md` entry, then commit and push to `main`.
GitHub builds and publishes it.

| Folder       | What is in it                                                          |
| ------------ | ---------------------------------------------------------------------- |
| `plugins/`   | one npm package per plugin                                             |
| `scaffold/`  | shared build, release and dev tooling, SDK typings, shared Rust code   |
| `templates/` | plugin templates for `just new`                                        |
| `scripts/`   | the scripts behind the `just` recipes and the release                  |
| `docs/`      | documentation for working on the repository                            |
