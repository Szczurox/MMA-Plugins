# Contributing

How to make a change from start to finish. Details of the tools are in the
[build flow](build-flow.md); this page does not repeat them.

## Set up

You need [Node.js](https://nodejs.org) and [just](https://github.com/casey/just). Plugins with a
sidecar (a native Rust helper) also need Rust and a C compiler; see
[Sidecars](build-flow.md#sidecars). Run `just` commands from the repository root.

Read the plugin's own `AGENTS.md` and `README.md` before changing it. If the change touches
enrichment, procedures, saved data, undo, sidecars or MMA's interface, read
[How MMA behaves](mma-behaviour.md) too. The [implementation rules](../.claude/rules/implementation.md)
apply to every plugin.

## Change a plugin

1. Edit the source. Never edit `build/` or `release/`; they are generated.
2. Run `just test <plugin>`.
3. Run `just sync <plugin>`, then reload MMA and try the change there. Close MMA first if the
   plugin's sidecar is in use. `just dev <plugin>` syncs on every save, but does not rebuild the
   sidecar.
4. Update the docs and the changelog (below).

Tests run without MMA, against a stand-in, so passing tests do not show that something works in the
app. Say what you have not tried there.

Changes outside one plugin need more checks:

| You changed           | Also do this                                                               |
| --------------------- | -------------------------------------------------------------------------- |
| `scaffold/`, `scripts/` | `just test` and `just sync` for all plugins                              |
| `templates/`          | `just new` with each template, test the result, then delete it             |
| how releases are made | `just package`, then check each `release/` has what its manifest promises  |

## Add a plugin

Pick the smallest template that does the job:

| Template    | Use it for                                                     |
| ----------- | -------------------------------------------------------------- |
| `basic`     | interface only: a sidebar or something in the viewer           |
| `procedure` | adding data to locations; also covers network requests         |
| `sidecar`   | only what a procedure cannot do well                           |

Before choosing `sidecar`, check the reasons that justify one in the
[implementation rules](../.claude/rules/implementation.md#procedure-first-sidecar-only-when-needed).

**A push to `main` that changes a plugin's `manifest.json` releases every plugin version that has no
release yet.** Until a new plugin is ready, add this to its `package.json`:

```json
"mma": { "release": false }
```

Checklist:

- [ ] `just new <name> [template]`. The name is also the plugin's permanent id.
- [ ] Replace every TODO in `manifest.json`, `README.md`, `AGENTS.md` and the source.
- [ ] If it draws on the map, use the shared [map overlay](architecture.md#drawing-on-the-map).
- [ ] Write the first `CHANGES.md` entry.
- [ ] If it uses outside data, add `data-notice.md` and credit the source in its README.
- [ ] When it is ready for release, add it to the table in the [main README](../README.md). Also
      update the notes there if it needs another plugin, and the install step if it has a sidecar.

## Versions and the changelog

- To release a change, raise `version` in the plugin's `manifest.json` and add a matching
  `## <version>` entry to its `CHANGES.md`.
- If the sidecar changed, also raise its version in both `manifest.json` and `sidecar/Cargo.toml`.
- `CHANGES.md` becomes the release notes, so list only what users can notice, one plain line each.
  Never edit the entry of a released version. See the
  [changelog rules](../.claude/rules/changelog.md).

How a release is built and published is in the
[build flow](build-flow.md#releases-github-actions). AI agents do not push, tag or release; see the
[repository rules](../.claude/rules/repo.md).

## Data sources and licences

- Check a new data source's terms before building on it: whether this use is allowed, and what
  credit it needs. Put the required wording in `data-notice.md`.
- Notices for libraries are generated when packaging. After adding or updating a sidecar or bundled
  library, run `just package <plugin>` and read `release/NOTICE.md`. Packaging stops on a licence it
  cannot handle; see [Third-party notices](build-flow.md#third-party-notices).
- Think twice about a dependency that brings in a lot of licence work or copied code for a small
  benefit.

## Debugging

MMA has no developer tools for plugins.

- **In the interface:** show what the plugin found in its sidebar, as Pointer's Status section does.
- **In a procedure:** use `mma.log` or `console`; both write to MMA's log. If every row fails, look
  there for a `batch failed` warning. One bad result key
  [fails the whole batch](mma-behaviour.md#procedures).
- **In a sidecar:** errors written to stderr go to MMA's log. You can also run the program outside
  MMA with a file holding the same JSON the procedure sends:

  ```powershell
  plugins/<id>/build/sidecar/<name>.exe <command> --input rows.json --data-dir <folder>
  ```

  The command is the one the plugin passes to MMA, and `<folder>` is where it may cache downloads.
- **Windows builds:** the MinGW build tools can fail in a folder with a very long path.

## Keep the docs in step

| Doc                                 | Update it when                                             |
| ----------------------------------- | ---------------------------------------------------------- |
| plugin `README.md`                  | what the plugin does, or how well, changes                 |
| plugin `AGENTS.md`                  | its files, design or rules change                          |
| [How MMA behaves](mma-behaviour.md) | you learn or disprove something about MMA                  |
| [architecture](architecture.md)     | the repository layout or what a plugin contains changes    |
| [build flow](build-flow.md)         | recipes, builds, packaging or releases change              |
| [main README](../README.md)         | plugins, requirements or installing change                 |
| [`AGENTS.md`](../AGENTS.md)         | commands or layout change, or a doc is added               |

Put each fact in one place and link to it from elsewhere. A fact about MMA that matters to more than
one plugin goes in [How MMA behaves](mma-behaviour.md).
