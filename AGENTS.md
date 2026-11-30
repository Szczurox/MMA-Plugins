# MMA plugins: contributor guidance

Workspace for Map Making App (MMA) plugins.

## What to read, and when

Read the docs that match the task before starting it. `.claude/rules/` holds the rules that always
apply.

| Doc                     | Read it before                                                              |
| ----------------------- | --------------------------------------------------------------------------- |
| `docs/mma-behaviour.md` | relying on or checking how MMA behaves: enrichment and `requires`, procedures, saved data, export, undo, sidecars or MMA's interface |
| `docs/contributing.md`  | changing or adding a plugin, template or shared code: checks to run, versions, data credits, debugging, which docs to update |
| `docs/architecture.md`  | changing the repository layout or what a plugin contains                    |
| `docs/build-flow.md`    | changing or troubleshooting builds, sidecar compiling, packaging, notices or releases |

Also read a plugin's own `AGENTS.md` before changing it.

`docs/mma-behaviour.md` records what has already been checked, so do not check those facts again
while the target MMA version matches the one it names. When you learn something new about MMA, or
find a fact there is wrong, update it and say how you checked.

## Layout

```text
plugins/<id>/   one npm package per plugin (manifest.json, src/, test/, sidecar/)
scaffold/       shared build, release and dev scripts, SDK typings, shared interface (ui/) and sidecar Rust modules
templates/      plugin templates for `just new` (basic, procedure, sidecar)
scripts/        task scripts (plugins, new-plugin, package, release) driven by the justfile
docs/           documentation (see the table above)
```

## Commands

Run from the repo root. Plugin ids are optional (default: all).

```powershell
just sync [plugin...]         # build (Rust sidecar included) and install into %APPDATA%\app.map-making.local\plugins\<id>
just dev [plugin...]          # watch and sync on every change until Ctrl+C (uses the last built sidecar)
just test [plugin...]         # run plugin tests, including each sidecar's Rust unit tests
just package [plugin...]      # build, assemble <plugin>/release/ and zip into dist/ (per platform for plugins with a sidecar); skips plugins marked `"mma": { "release": false }` in package.json unless named
just release [--dry-run]      # start the Release workflow by hand (a push to main starts it automatically)
just new <name> [template]    # create plugins/<name> from a template; asks when omitted
```

Per plugin: `npm run build`, `npm run dev`, `npm test`.

- `build/` (generated) is the complete runtime payload, including the compiled
  sidecar when the plugin has one. `release/` (generated) adds README, CHANGES.md
  and, where needed, NOTICE.md.
- Close MMA before syncing a plugin whose sidecar exe is in use.

## Checklist

- Follow `.claude/rules/implementation.md`, `verification.md`, `changelog.md` and `repo.md`
  (git and GitHub are read-only for the agent).
- Never edit generated `build/` or `release/` output.
- Keep `docs/`, this file and the plugin's own docs in step with source changes.
