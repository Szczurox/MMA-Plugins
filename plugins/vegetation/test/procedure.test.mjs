// The built procedure against a made-up helper: what it asks for, and how it turns the counts that
// come back into values. (The helper's own counting is tested in sidecar/, in Rust.)

import { test } from "node:test";
import assert from "node:assert/strict";

let failed = [];
let progress = 0;
let aborted = false;
/** What the helper was asked, and what it will say: lines, or an error to throw. */
let asked = [];
let lines = [];
let breaks = null;
const logs = [];

globalThis.mma = {
	fail: (id) => failed.push(id),
	log: (_level, message) => logs.push(message),
	progress: (n) => (progress += n),
	aborted: () => aborted,
	sidecar: (plugin, command, payload, onLine) => {
		asked.push({ plugin, command, payload: JSON.parse(payload) });
		if (breaks) throw new Error(breaks);
		for (const line of lines) onLine(typeof line === "string" ? line : JSON.stringify(line));
		return [];
	},
};

const { run } = await import(new URL("../build/procedure.js", import.meta.url).href);

function reset() {
	failed = [];
	progress = 0;
	aborted = false;
	asked = [];
	lines = [];
	breaks = null;
	logs.length = 0;
}

/**
 * Canopy numbers: pixels, low, trees, the trees' heights added up, and for each direction the
 * percent of sight lines blocked at each of 9 angles above the horizontal.
 */
const canopy = (pixels, low, trees, metres, looks = new Array(72).fill(0)) => [pixels, low, trees, metres, ...looks];
/** The sight-line numbers of eight directions, given only where they are not all clear. */
const looksOf = (given = {}) => Array.from({ length: 8 }, (_, d) => given[d] ?? new Array(9).fill(0)).flat();
/** A location as the helper counts it: its WorldCover classes and canopy. */
const counted = (id, classes, heights) => [id, classes, heights];
const rowsOf = (...ids) => ids.map((id, i) => ({ id, lat: -30 + i, lng: 140 + i }));

/** Runs one location through the helper's answer and gives its values. */
function one(classes, heights, cfg) {
	reset();
	lines = [{ r: [counted(1, classes, heights)] }];
	const [answer] = run(rowsOf(1), cfg);
	assert.deepEqual(failed, []);
	return answer.extra;
}

test("the helper is asked for every row, with the radii and heights", () => {
	reset();
	lines = [{ r: [counted(5, [[30, 10]], canopy(900, 0, 0, 0))] }];
	run([{ id: 5, lat: -33.5, lng: 151.25 }], { config: { treeRadiusMetres: 15, landRadiusMetres: 40, treeHeightMetres: 3, lowVegetationHeightMetres: 0.5, lookOutMetres: 120 } });
	assert.equal(asked.length, 1);
	assert.deepEqual(asked[0], {
		plugin: "vegetation",
		command: "run",
		payload: { rows: [[5, -33.5, 151.25]], land: 40, trees: 15, treeHeight: 3, lowHeight: 0.5, reach: 120 },
	});
});

test("without trees the type is WorldCover's commonest", () => {
	assert.equal(one([[30, 80], [60, 20]], canopy(900, 0, 0, 0)).vegetationType, "grass");
	assert.equal(one([[60, 90], [30, 10]], canopy(900, 0, 0, 0)).vegetationType, "bare");
	assert.equal(one([[40, 90]], canopy(900, 0, 0, 0)).vegetationType, "cropland");
});

test("tree cover, average height and the trees' type", () => {
	// 30% of the ground under trees averaging 8 m: woodland, regular height.
	const extra = one([[10, 30], [30, 70]], canopy(1000, 400, 300, 2400));
	assert.equal(extra.treeCover, 30);
	assert.equal(extra.canopyHeight, 8);
	assert.equal(extra.vegetationType, "woodland");
	// Dense and tall.
	assert.equal(one([[10, 100]], canopy(1000, 900, 900, 900 * 20)).vegetationType, "tallForest");
	// Dense and low.
	assert.equal(one([[10, 100]], canopy(1000, 900, 900, 900 * 3)).vegetationType, "lowForest");
});

test("the average is over the ground under trees only", () => {
	const extra = one([[10, 100]], canopy(1000, 200, 100, 100 * 12));
	assert.equal(extra.treeCover, 10);
	assert.equal(extra.canopyHeight, 12);
});

test("trees lining a road count: little tree cover far out, much near the road", () => {
	// The same land cover: a belt of trees close to the road, 25% of the ground, makes woodland.
	assert.equal(one([[30, 100]], canopy(1000, 300, 250, 250 * 10)).vegetationType, "woodland");
	assert.equal(one([[30, 100]], canopy(1000, 0, 0, 0)).vegetationType, "grass");
});

test("how trees take away the view by direction comes back as one text field", () => {
	// North: nothing. East: 60% of lines blocked from 2 to 5 degrees up. North-west: all of them, always.
	const looks = looksOf({ 2: [0, 0, 60, 60, 60, 0, 0, 0, 0], 7: new Array(9).fill(100) });
	const extra = one([[10, 100]], canopy(1000, 300, 250, 2500, looks));
	const clear = "0,0,0,0,0,0,0,0,0";
	assert.equal(extra.treeRays, [clear, clear, "0,0,60,60,60,0,0,0,0", clear, clear, clear, clear, "100,100,100,100,100,100,100,100,100"].join(" "));
	assert.equal(Object.keys(extra).filter((k) => /^tree(Rays|Block|Angle)/.test(k)).join(), "treeRays");
});

test("with hardly any trees, shrubs come before grass", () => {
	assert.equal(one([[20, 30], [30, 70]], canopy(1000, 0, 0, 0)).vegetationType, "shrubs");
	assert.equal(one([[30, 100]], canopy(1000, 30, 0, 0)).vegetationType, "shrubs", "2% or more low vegetation");
});

test("the settings handed to a run change what places are called", () => {
	const heights = canopy(1000, 20, 20, 160); // 2% trees
	assert.equal(one([[30, 100]], heights).vegetationType, "woodland");
	// Trees count as low vegetation too, so shrubland's limit is raised to see the grass.
	assert.equal(one([[30, 100]], heights, { config: { woodedCover: 0.05, shrubLowVegetation: 0.5 } }).vegetationType, "grass");
});

test("a coast takes the type of its land; only nearly all water is water", () => {
	assert.equal(one([[80, 60], [30, 40]], canopy(1000, 0, 0, 0)).vegetationType, "grass");
	assert.equal(one([[80, 95], [30, 5]], canopy(1000, 0, 0, 0)).vegetationType, "water");
});

test("without the height map there is no tree cover, no heights, and no type that would need it", () => {
	const extra = one([[30, 100]], null);
	assert.deepEqual(extra, { builtUpCover: 0 });
	// A type that needs no height map is still told.
	assert.equal(one([[40, 100]], null).vegetationType, "cropland");
});

test("no data at all gives no values rather than 0", () => {
	assert.deepEqual(one([], null), {});
});

test("the built-up share is the part of the classified ground that is built-up, rounded down", () => {
	assert.equal(one([[50, 1], [30, 2]], null).builtUpCover, 33);
	assert.equal(one([[30, 10]], null).builtUpCover, 0);
	assert.equal(one([[0, 5], [50, 1]], null).builtUpCover, 100, "no data pixels are not counted");
});

test("only the fields asked for are returned", () => {
	const extra = one([[10, 100]], canopy(1000, 300, 250, 2500, looksOf({ 0: [5, 5, 5, 5, 5, 5, 5, 5, 5] })), { fields: ["treeCover", "treeRays"] });
	assert.deepEqual(extra, { treeCover: 25, treeRays: ["5,5,5,5,5,5,5,5,5", ...Array(7).fill("0,0,0,0,0,0,0,0,0")].join(" ") });
});

test("a helper that cannot work a location fails it; the others are kept", () => {
	reset();
	lines = [{ r: [counted(1, [[30, 10]], canopy(900, 0, 0, 0))] }, { f: [2] }];
	const out = run(rowsOf(1, 2), {});
	assert.deepEqual(out.map((o) => o.id), [1]);
	assert.deepEqual(failed, [2]);
	assert.equal(progress, 2);
});

test("locations the helper never answers fail, and so does everything when it breaks", () => {
	reset();
	lines = [{ r: [counted(1, [[30, 10]], canopy(900, 0, 0, 0))] }];
	assert.equal(run(rowsOf(1, 2, 3)).length, 1);
	assert.deepEqual(failed.sort(), [2, 3]);

	reset();
	breaks = "helper missing";
	assert.deepEqual(run(rowsOf(1, 2)), []);
	assert.deepEqual(failed.sort(), [1, 2]);
	assert.ok(logs.some((l) => l.includes("helper missing")));
});

test("lines that are not answers, unknown or repeated locations are ignored", () => {
	reset();
	lines = [
		"not json",
		{ warn: "something" },
		{ r: [counted(99, [[30, 10]], null), counted(1, [[30, 10]], canopy(900, 0, 0, 0)), counted(1, [[60, 10]], canopy(900, 0, 0, 0))] },
	];
	const out = run(rowsOf(1));
	assert.equal(out.length, 1);
	assert.equal(out[0].extra.vegetationType, "grass");
	assert.deepEqual(failed, []);
});

test("rows without usable coordinates fail, and are not sent", () => {
	reset();
	lines = [{ r: [counted(1, [[30, 10]], canopy(900, 0, 0, 0))] }];
	const out = run([{ id: 1, lat: -30, lng: 140 }, { id: 2, lat: NaN, lng: 140 }, { id: 3, lat: 89, lng: 0 }]);
	assert.equal(out.length, 1);
	assert.deepEqual(failed.sort(), [2, 3]);
	assert.deepEqual(asked[0].payload.rows, [[1, -30, 140]]);
	reset();
	assert.deepEqual(run([{ id: 2, lat: NaN, lng: 1 }]), []);
	assert.equal(asked.length, 0, "nothing to ask");
});

test("an aborted run asks for nothing", () => {
	reset();
	aborted = true;
	assert.deepEqual(run(rowsOf(1)), []);
	assert.equal(asked.length, 0);
});
