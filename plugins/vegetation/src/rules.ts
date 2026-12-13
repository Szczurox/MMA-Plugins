// The numbers that decide what a location is called. They live in ../settings.json, which ships with
// the plugin, is laid out for reading and says what each one does in the README. This file turns
// that layout into the flat `Rules` the code uses, with percentages as fractions. The copy bundled
// here is the fallback for an installed file that is missing or wrong. Pure.

import defaults from "../settings.json";

export interface Rules {
	/** Metres around a location: the canopy height map is counted within the first, the land cover within the second. */
	treeRadiusMetres: number;
	landRadiusMetres: number;
	/** How far sight lines are traced over the tree heights, metres. */
	lookOutMetres: number;
	waterShare: number;
	treeHeightMetres: number;
	woodedCover: number;
	forestCover: number;
	lowBelowMetres: number;
	tallFromMetres: number;
	shrubsVsTrees: number;
	shrubClasses: number;
	shrubLowVegetation: number;
	lowVegetationHeightMetres: number;
	grassShare: number;
}

/** Where each rule is in settings.json: a name at the top, or "section.name". */
const PLACES: Record<keyof Rules, string> = {
	treeRadiusMetres: "nearby.treesWithinMetres",
	landRadiusMetres: "nearby.landCoverWithinMetres",
	lookOutMetres: "obstacles.lookOutMetres",
	waterShare: "water.fromPercent",
	treeHeightMetres: "treeCover.countsFromHeightMetres",
	woodedCover: "woodlandAndForest.woodlandFromTreeCoverPercent",
	forestCover: "woodlandAndForest.forestFromTreeCoverPercent",
	lowBelowMetres: "woodlandAndForest.lowBelowAverageHeightMetres",
	tallFromMetres: "woodlandAndForest.tallFromAverageHeightMetres",
	shrubsVsTrees: "shrubland.overTreesAbovePercent",
	shrubClasses: "shrubland.fromShrubsAndTreesPercent",
	shrubLowVegetation: "shrubland.fromLowVegetationPercent",
	lowVegetationHeightMetres: "shrubland.lowVegetationCountsFromHeightMetres",
	grassShare: "grassland.fromGrassPercent",
};
const RULES = Object.entries(PLACES) as [keyof Rules, string][];

/** A wider circle would mean far more downloading than the plugin is made for. */
const MAX_RADIUS = 500;

type Group = Record<string, unknown>;
const isGroup = (value: unknown): value is Group => typeof value === "object" && value !== null && !Array.isArray(value);

/** What the file has at a place, or undefined. */
function at(file: Group, place: string): unknown {
	let found: unknown = file;
	for (const name of place.split(".")) found = isGroup(found) && Object.hasOwn(found, name) ? found[name] : undefined;
	return found;
}

/** Why a value cannot be used, or null when it can. */
function problem(rule: keyof Rules, place: string, value: unknown): string | null {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "must be a number, 0 or more";
	if (place.endsWith("Percent") && value > 100) return "must be at most 100";
	if ((rule === "treeRadiusMetres" || rule === "landRadiusMetres" || rule === "lookOutMetres") && (value === 0 || value > MAX_RADIUS)) {
		return `must be above 0, at most ${MAX_RADIUS}`;
	}
	return null;
}

const ruleOf = (place: string, value: number) => (place.endsWith("Percent") ? value / 100 : value);

export const DEFAULTS = Object.fromEntries(
	RULES.map(([rule, place]) => [rule, ruleOf(place, at(defaults, place) as number)]),
) as unknown as Rules;

/** The names in the file that no rule is at, as places. */
function unknown(file: Group, prefix = ""): string[] {
	return Object.entries(file).flatMap(([name, value]) => {
		const place = prefix + name;
		if (RULES.some(([, known]) => known === place)) return [];
		const section = RULES.some(([, known]) => known.startsWith(`${place}.`));
		if (!section) return [`unknown setting ${place}`];
		return isGroup(value) ? unknown(value, `${place}.`) : [`${place} must hold settings between { and }`];
	});
}

/**
 * The rules a parsed settings file gives. Anything it leaves out or gets wrong keeps its default,
 * and is described in `problems`.
 */
export function checkRules(file: unknown): { rules: Rules; problems: string[] } {
	const rules: Rules = { ...DEFAULTS };
	if (!isGroup(file)) return { rules, problems: ["it must hold settings between { and }"] };
	const problems = unknown(file);
	for (const [rule, place] of RULES) {
		const value = at(file, place);
		if (value === undefined) {
			problems.push(`${place} is missing`);
			continue;
		}
		const why = problem(rule, place, value);
		if (why) problems.push(`${place} ${why}`);
		else rules[rule] = ruleOf(place, value as number);
	}
	return { rules, problems };
}
