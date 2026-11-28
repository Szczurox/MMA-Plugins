# Moon

Moon direction, altitude, phase and daytime visibility for each location, computed from its exact
capture time. No network. The Moon's direction and altitude are as seen from the ground (the lunar
theory in Meeus, "Astronomical Algorithms", with parallax and refraction; within 0.06 degrees of JPL
Horizons on 146 samples). The Sun, phase and illumination come from
[SunCalc](https://github.com/mourner/suncalc).

## How it works

Two providers share one procedure (`src/procedure.ts`), selected by `procedure.config.group`:

- **Moon** (`moon`, needs `datetime`): `moonPhase`, `moonIllumination`, `moonDirection`,
  `moonAzimuth`, `moonAltitude`.
- **Moon visibility** (`moonVisibility`, needs `datetime` and `cloudCover`): a verdict from altitude,
  illumination, elongation from the sun and cloud cover. By cloud cover it is Visible below 20 %,
  Marginal from 20 % to below 60 % and Not visible from 60 %; the other conditions can only lower it.
  The limits are strict because the question is whether the Moon shows along a road or region, not
  through a gap in the cloud on a single pano. Each location is still judged on its own.

So position fields can be re-enriched without touching weather, while visibility waits for cloud
cover from Weather or Weather+. Thresholds are the `DEFAULTS` in the procedure. Phase and direction
are dropdown filters; all fields are toggles in the Enrichment tab.

## Run it

```powershell
npm install
npm test           # builds, then runs test/procedure.test.mjs
npm run build      # src/ -> build/ (index.js, procedure.js)
npm run dev        # watch and sync to %APPDATA%\app.map-making.local\plugins\moon
npm run release    # assemble the full release in release/
```
