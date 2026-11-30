// ESA WorldCover 10 m (2021, v200): a grid in degrees, one land cover class per pixel. Pure.
// One file covers 3 x 3 degrees.

import { type Source, type Span, spans } from "./raster";

const BASE = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/";

/** Pixels per degree, both ways. */
export const PER_DEGREE = 12000;
const TILE_DEGREES = 3;
const METRES_PER_DEGREE = 111195;

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** A tile is named after its south-west corner. `col` counts east from 180W, `row` south from 90N. */
function tileUrl(col: number, row: number): string {
	const west = col * TILE_DEGREES - 180;
	const south = 90 - (row + 1) * TILE_DEGREES;
	const name = `${south < 0 ? "S" : "N"}${pad(Math.abs(south), 2)}${west < 0 ? "W" : "E"}${pad(Math.abs(west), 3)}`;
	return `${BASE}ESA_WorldCover_10m_2021_v200_${name}_Map.tif`;
}

function circle(lat: number, lng: number, radius: number): Span[] {
	const reach = radius / METRES_PER_DEGREE; // degrees of latitude
	const shrink = Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
	return spans(
		WORLD_COVER,
		(lng + 180) * PER_DEGREE,
		[Math.ceil((90 - lat - reach) * PER_DEGREE - 0.5), Math.floor((90 - lat + reach) * PER_DEGREE - 0.5)],
		reach,
		(y) => 90 - (y + 0.5) / PER_DEGREE - lat,
		PER_DEGREE / shrink,
	);
}

export const WORLD_COVER: Source = {
	name: "worldcover",
	tilePixels: TILE_DEGREES * PER_DEGREE,
	block: 1024,
	columns: 360 * PER_DEGREE,
	rows: 180 * PER_DEGREE,
	tileUrl,
	circle,
};
