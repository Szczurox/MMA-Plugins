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
- A released version (one with a `<id>-v<version>` tag) is never edited; add a new entry
  with a bumped version instead.
