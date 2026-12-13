// Which locations can see which feature. Pure: no MMA calls.
//
// The sidecar says how sure it is that a location sees some part of a feature, in line of sight
// over the elevation data (the best of the feature's points). What the
// elevation data cannot show close to the camera, trees and buildings, is taken off here, from the
// Vegetation plugin's values on the location when it has been run. Each location stores the
// features it is likely to see in `extra.terrainSees`, one object that maps a feature's id (without
// its "t1_") to the percent: `[{ "qgmpvdn8": 91 }]`. An array holding one object is how the blobs
// are stored too, which MMA is known to keep as it is.

import { contains, peakOf, polygons } from "./blobs";
import type { Places, TerrainBlob } from "./blobs";

export const SEES = "terrainSees";

/** What is stored: a feature's id without "t1_", and the percent. */
export type Links = Record<string, number>;

/** At most this many points stand for one feature: its summit and a grid over its top. */
export const MAX_POINTS = 13;
/** Features seen less than this (percent) are not stored. */
export const STORE_FROM = 40;
/** A location stores at most this many features, the likeliest first. */
export const MAX_LINKS = 8;

/** The part of a feature that counts is its highest colour. */
function topRings(blob: TerrainBlob): string[] {
	return [blob.p, blob.r ?? blob.c, blob.m, blob.o].find((rings) => rings?.length) ?? [];
}

const wrap = (lng: number) => lng - 360 * Math.round(lng / 360);

/**
 * The points that stand for a feature, as [lat, lng]: the summit first, then up to twelve spread
 * over the area of its highest colour (an outline's corners where that area is too thin to hold
 * a grid).
 */
export function pointsOf(blob: TerrainBlob): [number, number][] {
	const peak = peakOf(blob.i);
	if (!peak) return [];
	const out: [number, number][] = [[peak.lat, peak.lng]];
	const parts = polygons(topRings(blob));
	const outers = parts.map((rings) => rings[0]);
	const all = outers.flat();
	if (!all.length) return out;
	const xs = all.map((p) => p[0]);
	const ys = all.map((p) => p[1]);
	const [west, east, south, north] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	const inside = (p: [number, number]) => parts.some(([outer, ...holes]) => contains(outer, p) && !holes.some((h) => contains(h, p)));
	const grid: [number, number][] = [];
	const n = 7;
	for (let j = 0; j < n; j++) {
		for (let i = 0; i < n; i++) {
			const p: [number, number] = [west + ((i + 0.5) / n) * (east - west), south + ((j + 0.5) / n) * (north - south)];
			if (inside(p)) grid.push(p);
		}
	}
	let chosen = grid;
	if (grid.length > MAX_POINTS - 1) {
		chosen = Array.from({ length: MAX_POINTS - 1 }, (_, k) => grid[Math.floor(((k + 0.5) * grid.length) / (MAX_POINTS - 1))]);
	} else if (grid.length < 3) {
		const ring = [...outers].sort((a, b) => b.length - a.length)[0];
		chosen = [...grid, ...Array.from({ length: Math.min(4, ring.length) }, (_, k) => ring[Math.floor((k * ring.length) / 4)])];
	}
	for (const [x, y] of chosen) out.push([y, wrap(x)]);
	return out;
}

/** What the sidecar is asked about: the height and points of each feature. */
export function targetsOf(blobs: TerrainBlob[]): { h: number; s: [number, number][] }[] {
	return blobs.map((b) => ({ h: b.h, s: pointsOf(b) }));
}

/** What is known about the ground around one location, from the Vegetation plugin. */
export interface Cover {
	/** Percent of the 50 m around it with trees, and their average height in metres. */
	treeCover: number | null;
	canopyHeight: number | null;
	/** Percent of it built up. */
	builtUp: number | null;
	/**
	 * How trees take away the view toward each of 8 compass directions (north first, clockwise),
	 * where the Vegetation plugin stored it: sight lines traced over the canopy heights out to a
	 * couple of hundred metres, between a crown's start and its top. For each direction, the percent
	 * of lines that hit canopy at each of `RAY_ANGLES`. Null where not known.
	 */
	rays?: number[][] | null;
}

/**
 * The angles above the horizontal (degrees) that the Vegetation plugin gives the blocked percent
 * for, in its `treeRays` text. The same list is the helper's `ANGLES` and Vegetation's `RAY_ANGLES`.
 */
export const RAY_ANGLES = [0.5, 1, 2, 3, 5, 8, 13, 20, 35];

/**
 * Reads the Vegetation plugin's `treeRays` text: eight groups separated by spaces, north first,
 * clockwise, each a percent for every one of `RAY_ANGLES` separated by commas. Null unless all
 * of it is there and numeric.
 */
export function parseRays(text: unknown): NonNullable<Cover["rays"]> | null {
	if (typeof text !== "string") return null;
	const groups = text.trim().split(/\s+/);
	if (groups.length !== 8) return null;
	const rays: number[][] = [];
	for (const group of groups) {
		const shares = group.split(",").map(Number);
		if (shares.length !== RAY_ANGLES.length || !shares.every(Number.isFinite)) return null;
		rays.push(shares);
	}
	return rays;
}

/** The share (0 to 1) of sight lines one direction has blocked, for a point `angle` degrees up. */
function blockedAt(look: number[], angle: number): number {
	const last = RAY_ANGLES.length - 1;
	if (angle <= RAY_ANGLES[0]) return look[0] / 100;
	if (angle >= RAY_ANGLES[last]) return look[last] / 100;
	let i = 0;
	while (RAY_ANGLES[i + 1] < angle) i++;
	const t = (angle - RAY_ANGLES[i]) / (RAY_ANGLES[i + 1] - RAY_ANGLES[i]);
	return ((1 - t) * look[i] + t * look[i + 1]) / 100;
}

/**
 * The share of the view toward `bearing` (degrees clockwise from north) that trees block, from
 * the two nearest of the eight directions.
 */
export function blockedToward(rays: NonNullable<Cover["rays"]>, angle: number, bearing: number): number | null {
	const position = (((bearing % 360) + 360) % 360) / 45;
	const first = Math.floor(position) % 8;
	const fraction = position - Math.floor(position);
	const [a, b] = [rays[first], rays[(first + 1) % 8]];
	return (1 - fraction) * blockedAt(a, angle) + fraction * blockedAt(b, angle);
}

/**
 * True when there is no forest around a location, so the data's middle pixel is its ground (on
 * open land the lowest of nine pixels only follows noise and a slope's low side, which put pano 6
 * of the Stirling Range benchmark below a view it had). Unknown counts as not open.
 */
export function onOpenLand({ treeCover, canopyHeight }: Cover): boolean {
	return treeCover !== null && !(treeCover >= 25 && (canopyHeight ?? 0) >= 5);
}

/**
 * Trees and buildings beside the road hide what is below the line from the camera over their
 * tops. A tree of height `h` at distance `s` hides everything lower than atan((h - eye) / s)
 * degrees above the horizontal, so a mountain right there, standing far above that, is seen over
 * the trees, and a far one, a degree or less up, is hidden by anything above the eye. This is
 * what the user pointed out after a 6 m tree line was taken to hide a peak beside the road.
 */
export const EYE_HEIGHT = 2.5;
/** About how far the trees and buildings that count stand from the camera, metres. */
export const OBSTACLE_DISTANCE = 20;
/** Buildings are taken to be this tall, metres (two storeys and a roof). */
export const BUILDING_HEIGHT = 8;
/** How much of the view buildings take away, of their share of the ground. */
export const BUILT_BLOCKS = 0.9;
/** An obstacle hides a point fully this far (degrees) below its top line and not at all this far above. */
export const SOFT_DEGREES = 2;
/** Trees of unknown height are taken to be this tall, metres. */
export const UNKNOWN_TREE = 15;

const unit = (v: number) => Math.min(1, Math.max(0, v));

/** How much of the view of something `angle` degrees above the horizontal an obstacle of `height` hides, 0 to 1. */
function hides(height: number, angle: number): number {
	const top = (Math.atan((height - EYE_HEIGHT) / OBSTACLE_DISTANCE) * 180) / Math.PI;
	return unit((top - angle + SOFT_DEGREES) / (2 * SOFT_DEGREES));
}

/**
 * The share of the view toward a point `angle` degrees above the camera's horizontal that is
 * open, 0 to 1. Trees and buildings hide it about as much as they cover of the ground, where
 * they are tall enough to be in the way (see above). Where nothing is known, nothing is taken
 * off.
 */
export function openness({ treeCover, canopyHeight, builtUp, rays }: Cover, angle: number, bearing?: number): number {
	let open = 1;
	const toward = rays && bearing !== undefined ? blockedToward(rays, angle, bearing) : null;
	if (toward !== null) {
		// The sight lines that way, traced over the canopy: what the line toward the feature passes.
		open *= 1 - toward;
	} else if (treeCover !== null) {
		open *= 1 - unit(treeCover / 100) * hides(canopyHeight ?? UNKNOWN_TREE, angle);
	}
	if (builtUp !== null) open *= 1 - unit(builtUp / 100) * BUILT_BLOCKS * hides(BUILDING_HEIGHT, angle);
	return open;
}

/**
 * The likeliest features of one location, from the sidecar's answer: [feature index, percent,
 * tenths of a degree the feature stands above the camera's horizontal, and its bearing in degrees].
 */
export function linksFor(answer: [number, number, number, number?][], blobs: TerrainBlob[], cover: Cover): Links | null {
	const found = answer
		.map(([i, share, tenths, bearing]) => ({ blob: blobs[i], percent: Math.round(share * openness(cover, tenths / 10, bearing)) }))
		.filter((l) => l.blob && l.percent >= STORE_FROM)
		.sort((a, b) => b.percent - a.percent || b.blob.h - a.blob.h || (a.blob.i < b.blob.i ? -1 : 1))
		.slice(0, MAX_LINKS);
	if (!found.length) return null;
	return Object.fromEntries(found.map((l) => [l.blob.i.slice(3), Math.min(100, l.percent)]));
}

/** A stored value, or nothing for anything odd: extra fields can be edited by hand. */
export function parseLinks(value: unknown): Links | null {
	const one = Array.isArray(value) ? value[0] : null;
	if (!one || typeof one !== "object") return null;
	const out: Links = {};
	for (const [key, percent] of Object.entries(one)) {
		if (/^[0-9bcdefghjkmnpqrstuvwxyz]{4,12}$/.test(key) && typeof percent === "number" && percent >= 0 && percent <= 100) out[key] = percent;
	}
	return Object.keys(out).length ? out : null;
}

/** Every location that stores links, with its position. */
export interface Sightings {
	ids: number[];
	lats: number[];
	lngs: number[];
	links: Links[];
}

export const NO_SIGHTINGS: Sightings = { ids: [], lats: [], lngs: [], links: [] };

/**
 * The locations that see a feature at `min` percent or more; with several ids (the parts of one
 * landform), those that see any of them, at the best of their percents.
 */
export function viewersOf(sightings: Sightings, blobId: string | string[], min: number): { ids: number[]; lats: number[]; lngs: number[]; percent: number[] } {
	const keys = (Array.isArray(blobId) ? blobId : [blobId]).map((id) => id.slice(3));
	const out = { ids: [] as number[], lats: [] as number[], lngs: [] as number[], percent: [] as number[] };
	for (let i = 0; i < sightings.ids.length; i++) {
		const percent = Math.max(-1, ...keys.map((key) => sightings.links[i][key] ?? -1));
		if (percent >= min) {
			out.ids.push(sightings.ids[i]);
			out.lats.push(sightings.lats[i]);
			out.lngs.push(sightings.lngs[i]);
			out.percent.push(percent);
		}
	}
	return out;
}

/** The same text for the same links, whatever order the keys came in. */
const canonical = (links: Links | null) => JSON.stringify(Object.entries(links ?? {}).sort());

/** The edits that give locations their links (null removes them), skipping unchanged ones. */
export function linkRows(next: Map<number, Links | null>, current: Map<number, Links>): { put: { id: number; extra: { terrainSees: [Links] | null } } }[] {
	const rows = [];
	for (const [id, links] of next) {
		if (canonical(current.get(id) ?? null) === canonical(links)) continue;
		rows.push({ put: { id, extra: { terrainSees: links ? ([links] as [Links]) : null } } });
	}
	return rows;
}

/** The ids of the places in `places` paired with their coordinates, for the sidecar. */
export function placesForSidecar(places: Places): [number, number, number][] {
	const out: [number, number, number][] = [];
	for (let i = 0; i < places.ids.length; i++) {
		if (Number.isFinite(places.lats[i]) && Number.isFinite(places.lngs[i])) out.push([places.ids[i], places.lats[i], places.lngs[i]]);
	}
	return out;
}
