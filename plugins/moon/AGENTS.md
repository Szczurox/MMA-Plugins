# Moon (id moon)

```text
manifest.json        id moon, display name "Moon", minAppVersion 0.13.2
src/index.ts         typed field defs (enum/number helpers), two providers in a loop
src/procedure.ts     GROUPS, DEFAULTS, map(rows, cfg), visibility, direction, phaseName
src/position.ts      Moon azimuth/altitude as seen from the ground (Meeus ch. 47, parallax, refraction)
test/                node --test against the built build/procedure.js
```

- The plugin id `moon` is also the installed folder name and the storage key; "Moon" is the display name.
- `map(rows, cfg)` reads `cfg.config.group` ("position" or "visibility") and `cfg.fields` and emits only
  fields that are both in the group and enabled.
- Visibility needs `extra.cloudCover`: the provider `requires` it, and the procedure also fails a row
  that lacks it (no cloud-blind verdict). Position fields never depend on it.
- Pointer reads `extra.moonAzimuth` / `extra.moonAltitude`; renaming them breaks Pointer.
- Dependency: `suncalc` (BSD-2-Clause) is bundled into `procedure.js`, for the Sun and the Moon's
  phase and illumination only. Do not use its `getMoonPosition`: it was up to 3 degrees off (crude
  orbit, no parallax). `position.ts` stayed within 0.06 degrees of JPL Horizons on 146 samples
  (apparent, refracted, 2018 to 2025); the test holds three of them.
