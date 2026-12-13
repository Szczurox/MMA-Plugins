# Changelog rules

- `CHANGES.md` is read by users as release notes. List only what a user of the plugin can see
  or notice: new or changed behaviour, fixes to something that was broken, new requirements
  (such as a higher minimum MMA version).
- Never write internal changes there, and leave them out: refactors, renamed code, tests,
  typings, tooling, build or CI changes, docs and rule edits.
- One short line per change, in plain words, with no file names or API names.
- Start a line with `Fix:` for something that was broken, or `New:` for a new feature, and
  add `(experimental)` after `New` when the feature does not fully work yet or may change
  (for example `New (experimental): ...`). Other changes of behaviour have no label.
- A build that is only on the `dev` branch is numbered after the version it leads up to:
  `0.3.0dev1`, then `0.3.0dev2`, and so on, until `0.3.0` is released. Each dev build has its own
  heading (`## 0.3.0dev2`) with its own changes, newest first. The target number never goes up
  for a dev build, and the manifest keeps the plain target version (`0.3.0`).
- When `dev` is merged into `main`, merge that plugin's dev headings into one `## 0.3.0` first,
  with every change from them: the release plan looks for `## <manifest version>` and reports a
  missing entry while only `dev` headings are there.
- A released version (one with a `<id>-v<version>` tag) is never edited; add a new entry
  with a bumped version instead.
