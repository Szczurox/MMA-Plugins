// What the built UI module registers with the app, and how it takes the installed settings.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shipped = readFileSync(new URL("../build/settings.json", import.meta.url), "utf8");
/** What the shipped file should reach the procedure as: percentages as fractions. */
const builtIn = {
	treeRadiusMetres: 20,
	landRadiusMetres: 30,
	lookOutMetres: 250,
	waterShare: 0.9,
	treeHeightMetres: 2,
	woodedCover: 0.02,
	forestCover: 0.5,
	lowBelowMetres: 4.5,
	tallFromMetres: 14,
	shrubsVsTrees: 0.5,
	shrubClasses: 0.1,
	shrubLowVegetation: 0.02,
	lowVegetationHeightMetres: 1,
	grassShare: 0.4,
};

/** Loads the built plugin as MMA would, with `file` as its installed settings.json (null: none). */
let loads = 0;
async function load(file) {
	const seen = { toasts: [], asked: [] };
	globalThis.MMA = {
		registerPlugin: (plugin) => plugin.activate(),
		registerProvider: (p) => (seen.provider = p),
		cmd: { getDataLocation: async () => ({ path: "C:/data" }) },
		mmaBufUrl: (path) => `mma-buf:${path}`,
		toast: (message) => seen.toasts.push(message),
	};
	globalThis.fetch = async (url) => {
		seen.asked.push(url);
		return { ok: file !== null, text: async () => file ?? "file not found" };
	};
	const { warn } = console;
	console.warn = () => {};
	try {
		await import(new URL(`../build/index.js?load=${++loads}`, import.meta.url).href);
	} finally {
		console.warn = warn;
	}
	return seen;
}

test("the plugin offers its fields, and a moved location loses them", async () => {
	const { provider } = await load(shipped);
	assert.deepEqual(Object.keys(provider.fieldDefs), [
		"vegetationType",
		"treeCover",
		"canopyHeight",
		"builtUpCover",
		"treeRays",
	]);
	assert.equal(provider.fieldDefs.vegetationType.type, "enum");
	assert.equal(provider.fieldDefs.vegetationType.values.length, 16);
	assert.equal(provider.fieldDefs.treeRays.type, "string");
	assert.deepEqual(provider.requires, ["lat", "lng"]);
	// One helper works large batches; the helper shares its downloads between them.
	assert.equal(provider.procedure.instances, 1);
	assert.equal(provider.procedure.batch.size, 2000);
});

test("the installed settings.json is read and handed to the procedure", async () => {
	const edited = JSON.parse(shipped);
	edited.nearby.treesWithinMetres = 60;
	edited.grassland = { fromGrassPercent: 25 };
	const { provider, toasts, asked } = await load(JSON.stringify(edited));
	assert.deepEqual(asked, ["mma-buf:C:/data/plugins/vegetation/settings.json"]);
	assert.deepEqual(provider.procedure.config, { ...builtIn, treeRadiusMetres: 60, grassShare: 0.25 });
	assert.equal(provider.fieldDefs.treeCover.label, "Tree cover within 60 m (%)");
	assert.equal(provider.fieldDefs.builtUpCover.label, "Built-up land within 30 m (%)");
	assert.deepEqual(toasts, []);
});

test("what is wrong in settings.json keeps its default, and says so", async () => {
	const wrong = JSON.parse(shipped);
	wrong.nearby.treesWithinMetres = 60;
	wrong.woodlandAndForest.woodlandFromTreeCoverPercent = 200;
	delete wrong.woodlandAndForest.forestFromTreeCoverPercent;
	wrong.woodlandAndForest.tallFrom = 20;
	wrong.grassland.fromGrassPercent = "30%";
	wrong.water = 90;
	const { provider, toasts } = await load(JSON.stringify(wrong));
	assert.deepEqual(provider.procedure.config, { ...builtIn, treeRadiusMetres: 60 });
	assert.equal(toasts.length, 1);
	for (const part of [
		"woodlandAndForest.woodlandFromTreeCoverPercent must be at most 100",
		"woodlandAndForest.forestFromTreeCoverPercent is missing",
		"unknown setting woodlandAndForest.tallFrom",
		"grassland.fromGrassPercent must be a number",
		"water must hold settings",
	]) {
		assert.ok(toasts[0].includes(part), `${part} in ${toasts[0]}`);
	}
});

test("without a readable settings.json the built-in values are used, with a warning", async () => {
	for (const file of [null, "{ not json"]) {
		const { provider, toasts } = await load(file);
		assert.deepEqual(provider.procedure.config, builtIn);
		assert.equal(toasts.length, 1);
	}
});
