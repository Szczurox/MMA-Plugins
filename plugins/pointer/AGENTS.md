# Pointer

```text
manifest.json    id pointer, minAppVersion 0.13.2, no procedure
src/index.tsx    everything: TARGETS, availableTargets, button cloning, sync loop, sidebar + Status
```

- `TARGETS`: `road` (`loc.heading`, pitch 0) and `moon` (`extra.moonAzimuth` / `extra.moonAltitude`).
  Moon has no frame (so no button) while `moonAltitude` is below 0 or `extra.moonVisibility` is
  `"no"` ("low" and a missing verdict keep the button). It also sets `zoom: 4` (`Pano.zoomScale.range.max`); Road leaves zoom alone.
- The camera is `MMA.Pano` (`exists()`, `turnTo`, `zoomIn`; there is no zoom setter, so `turnTo` in
  `src/index.tsx` steps in until `Pano.zoom()` reaches `zoomScale.display(zoom)`). The open location is
  `MMA.Editor.get().open?.location`. `MMA.getPanorama` and `getMapState` no longer exist or are deprecated.
  Moon is offered only when the `moon` plugin is installed.
- `controlUnit(shot)` climbs from the screenshot button to the wrapper that is its own control entry;
  `makeButton` deep-clones it, strips ids and replaces the icon. All label attributes are rewritten to
  "Point to <target>".
- The target choice is stored with `storage("pointer")`.
- Targets MMA 0.13.2 only: no fallback for older versions. The button itself is still a clone of the
  screenshot button (MMA has no viewer-button API), so it depends on that markup.
