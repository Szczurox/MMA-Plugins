# Implementation rules

Rules that apply to every plugin. Plugin-specific details belong in that
plugin's own `AGENTS.md` or README. How MMA behaves, and how that was checked, is in
`docs/mma-behaviour.md`.

## Repository

- A plugin's id equals its folder name, storage namespace and sidecar key; do not
  change it.
- Shared build tooling lives in `scaffold/`; reference it as `../../scaffold/`,
  never copy it into a plugin.
- `build/` and `release/` are generated: change the source or the scripts, not
  the output. A plugin ships only what its `build/` contains.
- Create plugins with `just new` so they start from a template.

## Code structure

- Keep UI entry points thin. Logic that can be tested lives in `src/procedure.ts`
  or a module it imports, and is tested against the built procedure with a mocked
  `mma`.
- Target MMA 0.13.2 (`minAppVersion` 0.13.2): do not rely on newer APIs. Older
  versions are not supported; the bundled typings in `scaffold/types` are the reference.

## Host integration

- **Field definitions** use the typings' shape:
  `{ type, label, values: { value, label }[] | null, comparison }`. There is no `labels`.
  A provider's `fieldDefs` are offered as enrichment options by themselves; do not call the
  deprecated `registerEnrichFields`. Set `defaultOff: true` on the provider to make them opt-in.
- **Provider dependencies** are per provider, not per field. Register separate
  providers when only some fields need another enrichment.
- Two providers cannot own the same field key.
- Location fields are in `extra`; capture time is `extra.datetime` in Unix seconds.
- Storage is synchronous: `MMA.storage(id).get(key, default)` and `.set(key, value)`.
  Tolerate empty or failing storage.
- Anything that depends on MMA's DOM must degrade to nothing when the markup changes.

## Procedures

- There is no `configure` export (the host rejects the module). Every entry point receives
  `{ fields, force, config }` as its last argument: `map(rows, cfg)` for compute procedures,
  `run(rows, cfg)` for sidecar ones.
- Return one `{ id, extra: { ...fields } }` per answered row. A `{ id, patch: { extra } }`
  wrapper (the 0.10 shape), like any unknown key, fails the whole batch with a warning in MMA's log.
- Fail a row with `mma.fail(id)` rather than leaving it unanswered.
- The QuickJS guest has no DOM or Node APIs. `TextDecoder` is there, for UTF-8 only.

## Procedure first, sidecar only when needed

Default to a pure procedure (`procedure` template). A procedure already has `mma.fetch` (HTTP,
lists run concurrently; only in a `run(rows, cfg)` entry point, not `map`), per-provider `rate`, `retry` and `inflight` policy enforced by the host,
`mma.classify`, `mma.tz` and `mma.neighbors`. Network lookups, API calls, throttling, JSON
parsing and plain geometry belong in the procedure; do not reach for a sidecar for them.

A sidecar is justified only when the work cannot be done efficiently in the QuickJS guest:
native or C-backed libraries, binary file formats read with range requests, or CPU-heavy work
that stays too slow after indexing and batching. Before choosing the `sidecar` template, state
which of those applies. Being faster in Rust is not enough: a sidecar costs a Rust and C
toolchain, a binary per platform and a heavier release, so measure the procedure first and
keep it when network time dominates.

Split providers when endpoints need different request policies (the policy is per provider).

## Sidecars

- Commands listed in `manifest.sidecar.serve` are resident; the others are one-shot.
- The host passes the payload as a temp file named by `--input <path>`, not on stdin, plus
  `--data-dir <dir>` (a place to cache downloads) and `--model-dir`. Read `--input`, fall back to
  stdin only for running by hand, and ignore unknown arguments.
- Cache downloaded files with `scaffold/sidecar/cache.rs` (include it with `#[path]`, see its
  header and `docs/architecture.md`), not with code of your own. It picks the folder from
  `--data-dir`, saves through a temp file and a check so a bad download never becomes the cache,
  and remembers "does not exist" markers. Change it there once, for every sidecar.
- Emit one JSON object per row on stdout and diagnostics on stderr.
- A sidecar line handler must not call `mma.sidecar` recursively.
- Keep `manifest.sidecar.version` and the crate version in step.
