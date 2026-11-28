// Regenerates sidecar/src/tiles.bin, the index of which 1 degree GLO-90 tiles exist, from the
// public bucket listing. One byte per cell: 1 = a tile, 0 = none (open sea). The byte of the cell
// with south-west corner (lat, lon) is at (lat + 90) * 360 + (lon + 180).
//
//   node plugins/terrain/sidecar/tools/tile-index.mjs

import { writeFileSync } from "node:fs";

const res = await fetch("https://copernicus-dem-90m.s3.amazonaws.com/tileList.txt");
if (!res.ok) throw new Error(`HTTP ${res.status}`);

const index = new Uint8Array(180 * 360);
let count = 0;
for (const line of (await res.text()).split(/\r?\n/)) {
	if (!line) continue;
	const m = /^Copernicus_DSM_COG_30_([NS])(\d\d)_00_([EW])(\d\d\d)_00_DEM$/.exec(line.trim());
	if (!m) throw new Error(`unexpected line ${line}`);
	const lat = (m[1] === "N" ? 1 : -1) * Number(m[2]);
	const lon = (m[3] === "E" ? 1 : -1) * Number(m[4]);
	index[(lat + 90) * 360 + (lon + 180)] = 1;
	count++;
}
console.log(`${count} tiles`);
writeFileSync(new URL("../src/tiles.bin", import.meta.url), index);
