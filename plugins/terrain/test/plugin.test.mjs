import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const esbuild = createRequire(import.meta.url)("esbuild");

/** The pure modules, bundled on their own (the built index.js needs the running app). */
async function load(file) {
	const out = await esbuild.build({
		entryPoints: [new URL(`../src/${file}`, import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
		bundle: true,
		format: "esm",
		write: false,
	});
	return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
}
const B = await load("blobs.ts");
const { createSession, thin } = await load("session.ts");
const S = await load("sight.ts");

/** Uluru as the sidecar printed it, so the two sides agree on the encodings. */
const ULURU = {
	c: ["v|mNic~nAvAlAnAGbB{BgAa@^aA}AsHoBjBgAdD@dC"],
	h: 324,
	i: "t1_qgmpvdn8",
	o: ["v|mN}b~nAbAhAbBEnBeCw@cAe@iGs@sAwBtBeAdD@dC"],
};

const blobAt = (i, h = 100) => ({ i, h, o: ["??"] });
// Geohashes: Uluru's area, and one near (0, 0).
const NEAR_ULURU = "t1_qgmpvdn8";
const NEAR_ZERO = "t1_s0000000";

const places = (...rows) => ({
	ids: rows.map((r) => r[0]),
	lats: rows.map((r) => r[1]),
	lngs: rows.map((r) => r[2]),
});

test("the sidecar's output decodes to Uluru, where its id says", () => {
	assert.deepEqual(B.parseBlobs([ULURU]), [ULURU]);
	const peak = B.peakOf(ULURU.i);
	assert.ok(Math.abs(peak.lat + 25.345) < 0.02 && Math.abs(peak.lng - 131.035) < 0.03, JSON.stringify(peak));
	const drawn = B.shapes([ULURU]);
	// The first version's one inner colour is still drawn, as red.
	assert.deepEqual(drawn.map((s) => [s.polygon.length, s.tier]), [[1, 0], [1, 2]]);
	const ring = drawn[0].polygon[0];
	const lngs = ring.map((p) => p[0]);
	const lats = ring.map((p) => p[1]);
	// About 3.5 km east to west and 2 km north to south.
	assert.ok(Math.min(...lngs) > 131.0 && Math.max(...lngs) < 131.07, `${Math.min(...lngs)} ${Math.max(...lngs)}`);
	assert.ok(Math.min(...lats) > -25.37 && Math.max(...lats) < -25.32);
	assert.ok(Math.max(...lngs) - Math.min(...lngs) > 0.02);
});

test("anything odd in the stored field is skipped", () => {
	const bad = [null, 4, { i: "x", h: 1, o: [] }, { i: NEAR_ZERO, h: "1", o: [] }, { i: NEAR_ZERO, h: 1, o: [5] }];
	assert.deepEqual(B.parseBlobs(bad), []);
	assert.deepEqual(B.parseBlobs("text"), []);
});

/** [lng, lat] points as the sidecar encodes them. */
function encode(points) {
	let last = [0, 0];
	let out = "";
	for (const [lng, lat] of points) {
		const now = [Math.round(lat * 1e4), Math.round(lng * 1e4)];
		for (let k = 0; k < 2; k++) {
			const delta = now[k] - last[k];
			let v = delta < 0 ? ~(delta << 1) : delta << 1;
			while (v >= 32) {
				out += String.fromCharCode(((v & 31) | 32) + 63);
				v >>= 5;
			}
			out += String.fromCharCode(v + 63);
		}
		last = now;
	}
	return out;
}

test("holes are cut from the outer ring around them", () => {
	const square = (x, y, r) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
	const hole = (x, y, r) => square(x, y, r).reverse();
	const blob = { i: NEAR_ZERO, h: 1, o: [encode(square(0, 0, 5)), encode(square(20, 0, 2)), encode(hole(0, 0, 1))] };
	const rings = B.shapes([blob]).map((s) => s.polygon.length).sort();
	assert.deepEqual(rings, [1, 2]);
});

test("blobs that share an edge on a degree line are one landform", () => {
	const box = (w, s, e, n) => encode([[w, s], [e, s], [e, n], [w, n]]);
	const west = { i: "t1_a0000000", h: 500, o: [box(146.8, -19.4, 147, -19.2)] };
	const east = { i: "t1_a0000001", h: 600, o: [box(147, -19.35, 147.2, -19.25)] };
	const apart = { i: "t1_a0000002", h: 100, o: [box(147, -19.9, 147.2, -19.6)] };
	const north = { i: "t1_a0000003", h: 100, o: [box(146.9, -19, 147.1, -18.8)] };
	const groups = B.seamGroups([west, east, apart, north]);
	assert.deepEqual([...groups.get(west.i)].sort(), [west.i, east.i]);
	assert.deepEqual([...groups.get(east.i)].sort(), [west.i, east.i]);
	assert.deepEqual(groups.get(apart.i), [apart.i]);
	assert.deepEqual(groups.get(north.i), [north.i]);
});

test("a ring across the antimeridian stays in one piece", () => {
	const ring = B.decodeRing(encode([[179.999, 10], [-179.999, 10], [-179.999, 10.001], [179.999, 10.001]]));
	assert.deepEqual(ring.map((p) => Math.round(p[0] * 1000) / 1000), [179.999, 180.001, 180.001, 179.999]);
});

test("each blob goes to the location nearest its highest point", () => {
	const p = places([1, -25.3, 131.0], [2, -25.34, 131.04], [3, 0.2, 0.1], [4, 40, 40]);
	const held = B.assign([blobAt(NEAR_ULURU), blobAt(NEAR_ZERO), blobAt(NEAR_ULURU)], p);
	assert.deepEqual([...held.keys()].sort(), [2, 3]);
	assert.equal(held.get(2).length, 1, "stored once");
});

test("the nearest location is found across squares and the antimeridian", () => {
	const find = B.nearestFinder(places([1, 10, 20], [2, 10.9, 20], [3, -17, -179.95]));
	assert.equal(find(10.4, 20, 150), 1);
	assert.equal(find(10.5, 20, 150), 2);
	assert.equal(find(-17, 179.95, 150), 3);
	assert.equal(find(50, 50, 150), null);
});

test("only carriers that change are written, and only the terrain field", () => {
	const current = new Map([[1, [blobAt(NEAR_ULURU)]], [2, [blobAt(NEAR_ZERO)]]]);
	const next = new Map([[1, [blobAt(NEAR_ULURU)]], [3, [blobAt(NEAR_ZERO)]]]);
	const rows = B.changeRows(current, next);
	assert.deepEqual(rows, [
		{ put: { id: 2, extra: { terrainBlobs: null } } },
		{ put: { id: 3, extra: { terrainBlobs: [blobAt(NEAR_ZERO)] } } },
	]);
});

/** A map with undo, as MMA behaves: edits merge into extra, and events name only ids. */
function fakeMap(locations) {
	const map = new Map(locations.map(([id, lat, lng]) => [id, { lat, lng, extra: { keep: id } }]));
	const undo = [];
	const session = { current: null };
	const writes = [];
	let found = [];
	let failedTiles = 0;
	let sightAnswers = new Map();
	const asked = [];
	const selected = new Set();
	const host = {
		readPlaces: async (selectedOnly) =>
			places(...[...map].filter(([id]) => !selectedOnly || selected.has(id)).map(([id, l]) => [id, l.lat, l.lng])),
		readChecked: async () => [...map].filter(([, l]) => l.extra.terrain).map(([id]) => id),
		countPlaces: async () => map.size,
		readHoldings: async () =>
			new Map([...map].filter(([, l]) => l.extra.terrainBlobs).map(([id, l]) => [id, l.extra.terrainBlobs])),
		write: async (rows) => {
			writes.push(rows);
			const before = [];
			for (const { put } of rows) {
				const location = map.get(put.id);
				assert.ok(location, "writes only to existing locations");
				const keys = Object.keys(put.extra);
				assert.ok(keys.length && keys.every((k) => ["terrainBlobs", "terrain", "terrainSees"].includes(k)), `${keys}`);
				assert.ok(!before.some(([id]) => id === put.id), "one edit per location");
				before.push([put.id, structuredClone(location)]);
				const extra = { ...location.extra, ...put.extra };
				for (const key of keys) if (extra[key] === null) delete extra[key];
				map.set(put.id, { ...location, extra });
			}
			undo.push(() => before.forEach(([id, old]) => map.set(id, old)));
		},
		findBlobs: async (input, onLine) => {
			for (const blob of found) onLine({ blob });
			onLine({ done: { tiles: 1, failed: failedTiles, blobs: found.length } });
		},
		readCovers: async (selectedOnly) => {
			const rows = [...map].filter(([id]) => !selectedOnly || selected.has(id));
			const num = (v) => (typeof v === "number" ? v : null);
			return {
				places: places(...rows.map(([id, l]) => [id, l.lat, l.lng])),
				covers: rows.map(([, l]) => ({
					treeCover: num(l.extra.treeCover),
					canopyHeight: num(l.extra.canopyHeight),
					builtUp: num(l.extra.builtUpCover),
				})),
			};
		},
		readSightings: async () => {
			const held = [...map].filter(([, l]) => l.extra.terrainSees);
			return {
				ids: held.map(([id]) => id),
				lats: held.map(([, l]) => l.lat),
				lngs: held.map(([, l]) => l.lng),
				links: held.map(([, l]) => l.extra.terrainSees[0]),
			};
		},
		findSight: async (input, onLine) => {
			asked.push(input);
			onLine({ r: input.places.map(([id]) => [id, sightAnswers.get(id) ?? []]) });
			onLine({ done: { places: input.places.length, failed: 0 } });
		},
		warn: () => {},
	};
	return {
		host,
		asked,
		sees: (answers) => (sightAnswers = new Map(answers)),
		map,
		writes,
		session,
		selected,
		checked: () => [...map].filter(([, l]) => l.extra.terrain === 1).map(([id]) => id),
		finds: (blobs, failed = 0) => {
			found = blobs;
			failedTiles = failed;
		},
		async remove(id) {
			const old = map.get(id);
			map.delete(id);
			undo.push(() => map.set(id, old));
			session.current.removed([id]);
			await session.current.sync();
		},
		async undo() {
			undo.pop()();
			await session.current.sync(); // an update or an addition: never a removal here
		},
		holders: () => [...map].filter(([, l]) => l.extra.terrainBlobs).map(([id, l]) => [id, l.extra.terrainBlobs.map((b) => b.i)]),
	};
}

async function started(locations, blobs) {
	const fake = fakeMap(locations);
	let state;
	fake.session.current = createSession(fake.host, (s) => (state = s));
	fake.finds(blobs);
	await fake.session.current.find(40);
	return { fake, session: fake.session.current, state: () => state };
}

const THREE = [[1, -25.34, 131.04], [2, -25.2, 131.0], [3, 0.1, 0.1]];

test("finding stores the blobs in one edit and keeps other fields", async () => {
	const { fake, state } = await started(THREE, [ULURU, blobAt(NEAR_ZERO)]);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]], [3, [NEAR_ZERO]]]);
	assert.equal(fake.writes.length, 1);
	assert.equal(fake.map.get(1).extra.keep, 1);
	assert.equal(state().blobs.length, 2);
	assert.ok(state().bytes > 100 && !state().busy);
	assert.match(state().message, /Found 2/);
});

test("finding again replaces what is stored, and writes nothing when nothing changed", async () => {
	const { fake, session } = await started(THREE, [ULURU, blobAt(NEAR_ZERO)]);
	await session.find(40);
	assert.equal(fake.writes.length, 1);
	fake.finds([ULURU]);
	await session.find(40);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]]]);
});

test("with failed tiles, stored features are kept", async () => {
	const { fake, session, state } = await started(THREE, [ULURU, blobAt(NEAR_ZERO)]);
	fake.finds([], 2);
	await session.find(40);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]], [3, [NEAR_ZERO]]]);
	assert.match(state().message, /2 map tiles failed/);
});

test("a stopped or cancelled search changes nothing", async () => {
	const { fake, session, state } = await started(THREE, [ULURU]);
	fake.host.findBlobs = async () => {};
	await session.find(40);
	assert.match(state().message, /stopped early/);
	fake.host.findBlobs = async (input, onLine) => {
		session.cancel();
		onLine({ done: { tiles: 1, failed: 0, blobs: 0 } });
	};
	await session.find(40);
	assert.match(state().message, /Cancelled/);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]]]);
});

test("deleting a carrier hands its blobs to the next nearest location", async () => {
	const { fake, state } = await started(THREE, [ULURU]);
	await fake.remove(1);
	assert.deepEqual(fake.holders(), [[2, [NEAR_ULURU]]]);
	assert.equal(state().blobs.length, 1);
});

test("two Undos bring a deleted carrier back, without healing again in between", async () => {
	const { fake, state } = await started(THREE, [ULURU]);
	await fake.remove(1);
	const writes = fake.writes.length;
	await fake.undo(); // the healing edit
	assert.equal(fake.writes.length, writes, "an undone heal is not redone");
	await fake.undo(); // the deletion
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]]]);
	assert.equal(state().blobs.length, 1);
});

test("a heir that already stores blobs keeps them", async () => {
	const { fake } = await started(
		[[1, -25.34, 131.04], [2, -25.2, 131.0]],
		[ULURU, blobAt("t1_qgmzzzzz")],
	);
	const [first] = fake.holders();
	await fake.remove(first[0]);
	assert.equal(fake.holders().length, 1);
	assert.equal(fake.holders()[0][1].length, 2);
});

test("deleting a location without blobs writes nothing; a failed heal is retried", async () => {
	const { fake, session } = await started(THREE, [ULURU]);
	await fake.remove(3);
	assert.equal(fake.writes.length, 1);
	const write = fake.host.write;
	fake.host.write = async () => {
		throw new Error("locked");
	};
	await fake.remove(1);
	assert.deepEqual(fake.holders(), []);
	fake.host.write = write;
	await session.sync();
	assert.deepEqual(fake.holders(), [[2, [NEAR_ULURU]]]);
});

test("removing the terrain data clears every carrier", async () => {
	const { fake, session, state } = await started(THREE, [ULURU, blobAt(NEAR_ZERO)]);
	await session.clear();
	assert.deepEqual(fake.holders(), []);
	assert.equal(state().blobs.length, 0);
});

test("a closed session writes nothing", async () => {
	const { fake, session } = await started(THREE, [ULURU]);
	session.close();
	fake.finds([]);
	await session.find(40);
	await session.clear();
	assert.equal(fake.writes.length, 1);
});

test("every searched location counts as checked, with or without features near it", async () => {
	const { fake, session, state } = await started(THREE, [ULURU]);
	assert.deepEqual(fake.checked(), [1, 2, 3]);
	assert.deepEqual(state().coverage, { checked: 3, total: 3 });
	assert.equal(fake.writes.length, 1, "features and marks are one undoable edit");
	// A new location is not checked until the next search, which only has it to mark.
	fake.map.set(4, { lat: 50, lng: 50, extra: {} });
	await session.sync();
	assert.deepEqual(state().coverage, { checked: 3, total: 4 });
	await session.find(40);
	assert.deepEqual(fake.writes.at(-1), [{ put: { id: 4, extra: { terrain: 1 } } }]);
	assert.deepEqual(state().coverage, { checked: 4, total: 4 });
});

test("a search of the selection only marks it and keeps features from elsewhere", async () => {
	const fake = fakeMap(THREE);
	let state;
	const session = (fake.session.current = createSession(fake.host, (s) => (state = s)));
	fake.selected.add(3);
	fake.finds([blobAt(NEAR_ZERO)]);
	await session.find(40, true);
	assert.deepEqual(fake.checked(), [3]);
	assert.deepEqual(state.coverage, { checked: 1, total: 3 });
	// Another area: what the first search found stays.
	fake.selected.clear();
	fake.selected.add(1);
	fake.finds([ULURU]);
	let asked;
	const find = fake.host.findBlobs;
	fake.host.findBlobs = (input, ...rest) => {
		asked = input.points;
		return find(input, ...rest);
	};
	await session.find(40, true);
	assert.deepEqual(asked, [[-25.34, 131.04]]);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]], [3, [NEAR_ZERO]]]);
	assert.deepEqual(fake.checked(), [1, 3]);
	// A search of everything replaces the lot again.
	fake.host.findBlobs = find;
	fake.finds([ULURU]);
	await session.find(40);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]]]);
});

test("an empty selection searches nothing, and failed tiles mark nothing", async () => {
	const fake = fakeMap(THREE);
	let state;
	const session = (fake.session.current = createSession(fake.host, (s) => (state = s)));
	await session.find(40, true);
	assert.match(state.message, /No locations are selected/);
	fake.finds([ULURU], 1);
	await session.find(40);
	assert.deepEqual(fake.checked(), []);
	assert.deepEqual(fake.holders(), [[1, [NEAR_ULURU]]]);
});

test("removing the terrain data also removes the checked marks, and nothing else", async () => {
	const { fake, session, state } = await started(THREE, [ULURU]);
	await session.clear();
	assert.deepEqual(fake.checked(), []);
	assert.deepEqual([...fake.map.values()].map((l) => l.extra), [{ keep: 1 }, { keep: 2 }, { keep: 3 }]);
	assert.deepEqual(state().coverage, { checked: 0, total: 3 });
});

test("colours are drawn from lowest to highest", () => {
	const ring = encode([[0, 0], [1, 0], [1, 1]]);
	const blob = { i: NEAR_ZERO, h: 400, o: [ring], m: [ring], r: [ring], p: [ring] };
	assert.deepEqual(B.shapes([blob, blob]).map((s) => s.tier), [0, 0, 1, 1, 2, 2, 3, 3]);
	assert.deepEqual(B.parseBlobs([blob, { ...blob, p: [4] }]), [blob]);
});

test("landmarks are the purple blobs, tallest first, with nearby parts as one", () => {
	// Real positions: two parts 5 km apart, a third 19 km east, and a far one.
	const geohash = (lat, lng) => {
		const ranges = [[-180, 180], [-90, 90]];
		let out = "";
		let digit = 0;
		for (let bit = 0, axis = 0; bit < 40; bit++, axis = 1 - axis) {
			const middle = (ranges[axis][0] + ranges[axis][1]) / 2;
			const high = (axis === 0 ? lng : lat) >= middle;
			ranges[axis][high ? 0 : 1] = middle;
			digit = digit * 2 + (high ? 1 : 0);
			if (bit % 5 === 4) {
				out += "0123456789bcdefghjkmnpqrstuvwxyz"[digit];
				digit = 0;
			}
		}
		return `t1_${out}`;
	};
	const at = (lat, lng, h, purple = true) => {
		const ring = encode([[lng - 0.01, lat - 0.01], [lng + 0.01, lat - 0.01], [lng, lat + 0.01]]);
		return { i: geohash(lat, lng), h, o: [ring], ...(purple ? { p: [ring] } : {}) };
	};
	const list = B.landmarks([
		at(-34.38, 118.05, 710),
		at(-34.38, 118.26, 832),
		at(-34.38, 118.07, 480),
		at(-31.85, 116.76, 218, false),
		at(-25.345, 131.035, 324),
	]);
	assert.deepEqual(list.map((l) => l.height), [832, 710, 324]);
	// The 480 m part is within reach of the 710 m summit only, and widens that entry.
	const [, west] = list;
	assert.ok(west.bounds.east > 118.07 && west.bounds.west < 118.05, JSON.stringify(west.bounds));
	assert.ok(Math.abs(list[2].lat + 25.345) < 0.001);
});

test("a feature is stood for by its summit and points inside its highest colour", () => {
	const ring = encode([[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]]);
	const broad = { i: NEAR_ZERO, h: 300, o: [ring], p: [ring] };
	const points = S.pointsOf(broad);
	assert.deepEqual(points[0], [B.peakOf(NEAR_ZERO).lat, B.peakOf(NEAR_ZERO).lng]);
	assert.ok(points.length > 6 && points.length <= S.MAX_POINTS, `${points.length}`);
	assert.ok(points.slice(1).every(([lat, lng]) => lat > 0 && lat < 0.1 && lng > 0 && lng < 0.1));
	// A thin sliver holds no grid point; its corners stand for it.
	const sliver = { i: NEAR_ZERO, h: 300, o: [encode([[0, 0], [0.1, 0.0004], [0, 0.0008]])] };
	assert.ok(S.pointsOf(sliver).length >= 4);
	assert.deepEqual(S.pointsOf({ ...broad, i: "bad" }), []);
	assert.deepEqual(S.targetsOf([broad]).map((t) => t.h), [300]);
});

test("trees and buildings take away part of the view", () => {
	const none = { treeCover: null, canopyHeight: null, builtUp: null };
	const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} vs ${b}`);
	assert.equal(S.openness(none, 1), 1);
	// A far hill, a few degrees up, behind 10 m trees: they hide it by their share of the ground.
	near(S.openness({ ...none, treeCover: 20, canopyHeight: 10 }, 5), 0.8, "20% tall trees");
	near(S.openness({ ...none, treeCover: 50 }, 1), 0.5, "trees of unknown height count as tall");
	// The same trees do not hide something that stands high above them: a peak beside the road.
	near(S.openness({ ...none, treeCover: 70, canopyHeight: 6 }, 15), 1, "peak 15 degrees up over 6 m trees");
	near(S.openness({ ...none, treeCover: 70, canopyHeight: 6 }, 5), 0.3, "but not at 5 degrees");
	// Low bush: 2 m is under the eye and hides nothing; 3 m hides a hill under 1.4 degrees up.
	near(S.openness({ ...none, treeCover: 100, canopyHeight: 2 }, 0.5), 1, "2 m bush");
	near(S.openness({ ...none, treeCover: 60, canopyHeight: 3 }, 0.5), 0.56, "3 m heath, hill half a degree up");
	near(S.openness({ ...none, treeCover: 60, canopyHeight: 3 }, 4), 1, "3 m heath, peak 4 degrees up");
	near(S.openness({ ...none, builtUp: 50 }, 2), 0.55, "buildings");
	near(S.openness({ ...none, builtUp: 50 }, 30), 1, "buildings under a tall peak");
});

/** Sight lines traced over the canopy: every direction clear, except the ones given. */
const raysOf = (given) => Array.from({ length: 8 }, (_, i) => given[i] ?? Array(9).fill(0));
// The angles the percents are for: 0.5, 1, 2, 3, 5, 8, 13, 20 and 35 degrees.

test("the sight lines toward the feature are what counts, when they are known", () => {
	const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} vs ${b}`);
	// A wall of trees to the east, hiding up to 20 degrees and half the lines at 20 to 35;
	// the average cover all round is low.
	const east = [100, 100, 100, 100, 100, 100, 100, 50, 0];
	const cover = { treeCover: 5, canopyHeight: 3, builtUp: null, rays: raysOf({ 2: east }) };
	near(S.openness(cover, 3, 90), 0, "a hill 3 degrees up, east, behind the wall");
	near(S.openness(cover, 3, 270), 1, "the same hill, west, over open ground");
	near(S.openness(cover, 3, 100), 0.22, "100 degrees is mostly east, a little south-east");
	near(S.openness(cover, 27.5, 90), 0.75, "between the 20 and 35 degree percents");
	near(S.openness(cover, 46, 90), 1, "a peak above every line is seen");
	// Scattered trees: the share blocked falls with the angle.
	const scattered = { ...cover, rays: raysOf({ 2: [40, 40, 40, 30, 20, 10, 0, 0, 0] }) };
	near(S.openness(scattered, 1, 90), 0.6, "a far ridge, 1 degree up, through the gaps");
	near(S.openness(scattered, 4, 90), 0.75, "4 degrees is between 3 (30%) and 5 (20%)");
	near(S.openness(scattered, 20, 90), 1, "a higher one is seen over them");
	near(S.openness(scattered, 0.1, 90), 0.6, "below the lowest angle the lowest percent holds");
	// With no bearing, or no sight lines, the average cover decides as before.
	near(S.openness({ ...cover, treeCover: 50, canopyHeight: 10 }, 5), 0.5, "no bearing");
	near(S.openness({ ...cover, rays: null, treeCover: 50, canopyHeight: 10 }, 5, 90), 0.5, "no sight lines");
});

test("the Vegetation plugin's one text field of sight lines is read, or ignored when it is not whole", () => {
	const clear = "0,0,0,0,0,0,0,0,0";
	const good = [clear, "0,0,60,60,60,0,0,0,0", ...Array(6).fill(clear)].join(" ");
	assert.deepEqual(S.parseRays(good)?.[1], [0, 0, 60, 60, 60, 0, 0, 0, 0]);
	assert.equal(S.parseRays(good).length, 8);
	for (const bad of [null, undefined, 5, "", clear, `${good} ${clear}`, good.replace("60,60,60", "x,60,60"), good.replace("0,0,60", "0,60"), "0/0 0/0 0/0 0/0 0/0 0/0 0/0 0/0"]) {
		assert.equal(S.parseRays(bad), null, String(bad));
	}
});

test("a camera on open land takes the middle pixel for its ground, one in or near forest the lowest", () => {
	const none = { treeCover: null, canopyHeight: null, builtUp: null };
	assert.equal(S.onOpenLand(none), false, "unknown");
	assert.equal(S.onOpenLand({ ...none, treeCover: 5, canopyHeight: 3 }), true);
	assert.equal(S.onOpenLand({ ...none, treeCover: 60, canopyHeight: 3.5 }), true, "heath and low scrub: roofs of canopy are no higher than the ground by much");
	assert.equal(S.onOpenLand({ ...none, treeCover: 50, canopyHeight: 9 }), false, "woodland");
	assert.equal(S.onOpenLand({ ...none, treeCover: 10, canopyHeight: 20 }), true, "a few tall trees");
});

test("links use the bearing of the feature to pick the sight lines", () => {
	const blobs = Array.from({ length: 3 }, (_, i) => ({ i: `t1_s000000${i}`, h: 100 + i, o: [] }));
	const wall = [100, 100, 100, 100, 100, 100, 100, 50, 0];
	const lined = { treeCover: 3, canopyHeight: 9, builtUp: null, rays: raysOf({ 2: wall, 6: wall }) };
	const key = (i) => `s000000${i}`;
	// Feature 0 lies east behind the belt of trees, feature 1 north along the road, 2 has no bearing.
	const answer = [[0, 100, 20, 90], [1, 100, 20, 0], [2, 100, 20]];
	assert.deepEqual(S.linksFor(answer, blobs, lined), { [key(1)]: 100, [key(2)]: 97 });
});

test("links keep the likeliest features, with the view's openness taken off", () => {
	const blobs = Array.from({ length: 10 }, (_, i) => ({ i: `t1_s000000${i}`, h: 100 + i, o: [] }));
	const open = { treeCover: 0, canopyHeight: 0, builtUp: null };
	const key = (i) => `s000000${i}`;
	assert.deepEqual(S.linksFor([[0, 100, 50], [1, 60, 50], [2, 30, 50]], blobs, open), { [key(0)]: 100, [key(1)]: 60 });
	assert.equal(S.linksFor([[0, 30, 50]], blobs, open), null);
	const wooded = { treeCover: 50, canopyHeight: 10, builtUp: null };
	assert.deepEqual(S.linksFor([[0, 100, 50], [1, 60, 50]], blobs, wooded), { [key(0)]: 50 });
	assert.deepEqual(S.linksFor([[0, 100, 300]], blobs, wooded), { [key(0)]: 100 }, "a peak far above the trees");
	const many = S.linksFor(blobs.map((_, i) => [i, 90 - i, 50]), blobs, open);
	assert.equal(Object.keys(many).length, S.MAX_LINKS);
	assert.ok(many[key(0)] === 90 && many[key(7)] === 83 && many[key(8)] === undefined);
});

test("stored links are read with care and compared whatever the key order", () => {
	assert.deepEqual(S.parseLinks([{ s0000000: 80, bad: 5, s0000001: 150, s0000002: "x" }]), { s0000000: 80 });
	for (const odd of [null, 4, [], [4], [{}], "text"]) assert.equal(S.parseLinks(odd), null);
	const rows = S.linkRows(
		new Map([[1, { aaaa: 50, "12345678": 60 }], [2, null], [3, { aaaa: 70 }], [4, null]]),
		new Map([[1, { "12345678": 60, aaaa: 50 }], [2, { aaaa: 50 }], [3, { aaaa: 70 }]]),
	);
	assert.deepEqual(rows, [{ put: { id: 2, extra: { terrainSees: null } } }]);
});

test("the locations seeing a feature are those at or above the wanted percent", () => {
	const sightings = {
		ids: [1, 2, 3],
		lats: [0, 1, 2],
		lngs: [0, 1, 2],
		links: [{ qgmpvdn8: 95 }, { qgmpvdn8: 80 }, { s0000000: 99 }],
	};
	assert.deepEqual(S.viewersOf(sightings, "t1_qgmpvdn8", 85).ids, [1]);
	assert.deepEqual(S.viewersOf(sightings, "t1_qgmpvdn8", 80).percent, [95, 80]);
	assert.deepEqual(S.viewersOf(sightings, "t1_s0000000", 100).ids, []);
});

test("working out who sees what stores the likeliest features and nothing else", async () => {
	const { fake, session, state } = await started(THREE, [ULURU]);
	fake.map.get(2).extra.treeCover = 50;
	fake.map.get(2).extra.canopyHeight = 10;
	fake.sees([[1, [[0, 95, 50]]], [2, [[0, 90, 50]]], [3, []]]);
	await session.sight(40);
	assert.equal(fake.asked.length, 1);
	assert.equal(fake.asked[0].places.length, 3);
	assert.equal(fake.asked[0].targets[0].h, 324);
	assert.ok(Array.isArray(fake.asked[0].open));
	assert.deepEqual(fake.map.get(1).extra.terrainSees, [{ qgmpvdn8: 95 }]);
	assert.deepEqual(fake.map.get(2).extra.terrainSees, [{ qgmpvdn8: 45 }], "half its view is trees");
	assert.equal(fake.map.get(3).extra.terrainSees, undefined);
	assert.deepEqual(state().sightings.ids, [1, 2]);
	assert.match(state().message, /2 of 3 locations see a feature\. Vegetation data was used on 1, but none has the trees-by-direction field/);
	const writes = fake.writes.length;
	await session.sight(40);
	assert.equal(fake.writes.length, writes, "nothing changed, nothing written");
	// A location that no longer sees it loses the link.
	fake.sees([[1, []], [2, [[0, 90, 50]]]]);
	await session.sight(40);
	assert.equal(fake.map.get(1).extra.terrainSees, undefined);
	assert.equal(fake.map.get(2).extra.keep, 2);
	// Removing the terrain data takes the links too.
	await session.clear();
	assert.deepEqual([...fake.map.values()].map((l) => Object.keys(l.extra).filter((k) => k !== "treeCover" && k !== "canopyHeight")), [["keep"], ["keep"], ["keep"]]);
});

test("nothing is traced before features are found", async () => {
	const fake = fakeMap(THREE);
	let state;
	const session = createSession(fake.host, (s) => (state = s));
	await session.sight(40);
	assert.match(state.message, /Find features first/);
	assert.equal(fake.asked.length, 0);
});

test("locations are thinned to about one per kilometre", () => {
	assert.equal(thin(places([1, 10, 20], [2, 10.001, 20.001], [3, 10.02, 20], [4, NaN, 0])).length, 2);
});
