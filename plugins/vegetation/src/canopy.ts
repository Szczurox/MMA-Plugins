// Meta and WRI canopy height, version 2: the height of vegetation in whole metres, estimated from
// satellite imagery, on the Web Mercator grid with pixels of about 1.2 m (less away from the
// equator). One file per web map tile of zoom 10, named by its quadkey. Pure.

import { type Source, type Span, spans } from "./raster";

const BASE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/";

const ZOOM = 10;
const TILE_PIXELS = 32768;
/** Pixels from edge to edge of the world. */
const WORLD = 2 ** ZOOM * TILE_PIXELS;
/** Metres around the equator, which the grid's width stands for. */
const EQUATOR = 40075016.686;

function tileUrl(col: number, row: number): string {
	let key = "";
	for (let z = ZOOM - 1; z >= 0; z--) key += String(((col >> z) & 1) + 2 * ((row >> z) & 1));
	return `${BASE}${key}.tif`;
}

function circle(lat: number, lng: number, radius: number): Span[] {
	const sin = Math.sin((lat * Math.PI) / 180);
	const x = ((lng + 180) / 360) * WORLD;
	const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD;
	// Over a few hundred metres the grid has one scale, the same both ways.
	const reach = radius / ((EQUATOR / WORLD) * Math.cos((lat * Math.PI) / 180)); // pixels
	return spans(CANOPY, x, [Math.ceil(y - reach - 0.5), Math.floor(y + reach - 0.5)], reach, (row) => row + 0.5 - y, 1);
}

export const CANOPY: Source = {
	name: "canopy",
	tilePixels: TILE_PIXELS,
	block: 512,
	columns: WORLD,
	rows: WORLD,
	tileUrl,
	circle,
};
