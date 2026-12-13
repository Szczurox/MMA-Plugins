// The vegetation types, and how a roadside's type is chosen from its WorldCover classes, its tree
// cover and how high its canopy is. The limits come from settings.json (rules.ts). Pure, and used
// by both the procedure and the interface.

import type { Rules } from "./rules";

export interface VegetationType {
	/** The value saved on locations. */
	key: string;
	label: string;
	/** The class number in WorldCover's files; the other wooded types have none. */
	code?: number;
}

export const TYPES: readonly VegetationType[] = [
	{ key: "lowForest", label: "Low forest" },
	{ key: "trees", label: "Forest", code: 10 },
	{ key: "tallForest", label: "Tall forest" },
	{ key: "lowWoodland", label: "Low woodland" },
	{ key: "woodland", label: "Woodland" },
	{ key: "tallWoodland", label: "Tall woodland" },
	{ key: "mangroves", label: "Mangroves", code: 95 },
	{ key: "shrubs", label: "Shrubland", code: 20 },
	{ key: "grass", label: "Grassland", code: 30 },
	{ key: "cropland", label: "Farmland", code: 40 },
	{ key: "builtUp", label: "Built-up", code: 50 },
	{ key: "bare", label: "Bare ground", code: 60 },
	{ key: "wetland", label: "Wetland", code: 90 },
	{ key: "mossLichen", label: "Moss and lichen", code: 100 },
	{ key: "snowIce", label: "Snow and ice", code: 70 },
	{ key: "water", label: "Water", code: 80 },
];

/** The compass directions of the view, clockwise from north, each centred on its bearing. */
export const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
/**
 * The one field holding how trees take away the view, for other plugins: eight groups separated
 * by spaces, north first, clockwise, each of `RAY_ANGLES.length` percents separated by commas:
 * the share of sight lines that trees block at each of those angles above the horizontal, for
 * example `0,0,0,0,0,0,0,0,0 100,100,100,80,40,0,0,0,0 ...`.
 */
export const RAYS_FIELD = "treeRays";
/** The angles (degrees) the percents are given for; the helper's `ANGLES` and Terrain's `RAY_ANGLES`. */
export const RAY_ANGLES = [0.5, 1, 2, 3, 5, 8, 13, 20, 35];

const TREES = 10;
const SHRUBS = 20;
const GRASS = 30;
const BARE = 60;
const WATER = 80;
/** For these, WorldCover's pixels are too coarse for scattered trees, so the tree cover decides. */
const OPEN_OR_WOODED = new Set([TREES, SHRUBS, GRASS, BARE]);
/** The wooded types by density, each as low, regular and tall. */
const FOREST = ["lowForest", "trees", "tallForest"] as const;
const WOODLAND = ["lowWoodland", "woodland", "tallWoodland"] as const;
/** One more than the highest class number: the size of a tally by class number. */
export const CODES = 101;

/** The class with the most pixels among `codes`, or null if none has any; ties go to the first. */
function commonest(counts: ArrayLike<number>, codes: Iterable<number>): number | null {
	let best: number | null = null;
	for (const code of codes) if (counts[code] > (best === null ? 0 : counts[best])) best = code;
	return best;
}

const LAND_CODES = TYPES.flatMap((t) => (t.code === undefined || t.code === WATER ? [] : [t.code]));
const keyOf = (code: number): string => TYPES.find((t) => t.code === code)!.key;

/** What the height map says about a place: shares of it, and the trees' average height in metres. */
export interface Canopy {
	/** Under trees. */
	cover: number;
	height: number;
	/** Under low vegetation or taller, trees included. */
	low: number;
}

/** Shrubland, grassland or bare ground, for a place with hardly any trees. `land` is its land pixels. */
function open(counts: ArrayLike<number>, land: number, low: number, rules: Rules): string {
	const woody = (counts[SHRUBS] + counts[TREES]) / land;
	if (woody >= rules.shrubClasses || low >= rules.shrubLowVegetation) return "shrubs";
	return counts[GRASS] / land >= rules.grassShare ? "grass" : "bare";
}

/**
 * The type of a place, or null when it cannot be told. `counts` are its WorldCover pixels by class
 * number; `canopy` is null when the height map does not cover it.
 *
 * Water is left out unless there is next to nothing else, so a road along a coast takes the type
 * of its land. Farmland, built-up and the other special covers stand when they are commonest.
 */
export function classify(counts: ArrayLike<number>, canopy: Canopy | null, rules: Rules): string | null {
	let land = 0;
	for (const code of LAND_CODES) land += counts[code];
	const known = land + counts[WATER];
	if (known === 0) return null;
	const main = commonest(counts, LAND_CODES);
	if (main === null || counts[WATER] >= rules.waterShare * known) return "water";
	if (!OPEN_OR_WOODED.has(main)) return keyOf(main);
	if (canopy === null) return null;
	if (canopy.cover >= rules.woodedCover) {
		// With neither, 0 / 0 is above nothing, so the trees of the height map decide.
		if (counts[SHRUBS] / (counts[SHRUBS] + counts[TREES]) > rules.shrubsVsTrees) return "shrubs";
		const byHeight = canopy.cover >= rules.forestCover ? FOREST : WOODLAND;
		return byHeight[canopy.height < rules.lowBelowMetres ? 0 : canopy.height < rules.tallFromMetres ? 1 : 2];
	}
	// Hardly any trees. Where WorldCover saw trees, what is there is too low to count as one.
	return open(counts, land, canopy.low, rules);
}
