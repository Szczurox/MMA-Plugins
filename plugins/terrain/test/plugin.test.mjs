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
				assert.ok(keys.length && keys.every((k) => k === "terrainBlobs" || k === "terrain"), `${keys}`);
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
		warn: () => {},
	};
	return {
		host,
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

test("locations are thinned to about one per kilometre", () => {
	assert.equal(thin(places([1, 10, 20], [2, 10.001, 20.001], [3, 10.02, 20], [4, NaN, 0])).length, 2);
});
