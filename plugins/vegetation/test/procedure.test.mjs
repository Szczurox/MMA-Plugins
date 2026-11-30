// The built procedure against made-up tiles with both source maps' layouts, served from memory.

import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

const HEADER = 65536;

const failed = [];
let progress = 0;
const requests = [];
/** url -> file bytes. A URL not listed answers 404. */
const files = new Map();
/** url -> status to answer instead. */
const broken = new Map();

globalThis.mma = {
	fail: (id) => failed.push(id),
	log: () => {},
	progress: (n) => (progress += n),
	aborted: () => false,
	fetch: (list) =>
		list.map(({ url, headers }) => {
			const [, from, to] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
			requests.push({ url, from });
			if (broken.has(url)) return { status: broken.get(url), body: new Uint8Array() };
			const file = files.get(url);
			if (!file) return { status: 404, body: new Uint8Array() };
			return { status: 206, body: new Uint8Array(file.subarray(from, to + 1)) };
		}),
};

const { run } = await import(new URL("../build/procedure.js", import.meta.url).href);

const mercator = (lat) => {
	const sin = Math.sin((lat * Math.PI) / 180);
	return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
};
const pad = (n, width) => String(n).padStart(width, "0");

/** The two maps: tile and block sizes, a point's global pixel, and the tile's address. */
const MAPS = {
	classes: {
		tilePixels: 36000,
		block: 1024,
		metres: () => 111195 / 12000,
		pixel: (lat, lng) => [(lng + 180) * 12000, (90 - lat) * 12000],
		url: (col, row) => {
			const west = col * 3 - 180;
			const south = 90 - (row + 1) * 3;
			const name = `${south < 0 ? "S" : "N"}${pad(Math.abs(south), 2)}${west < 0 ? "W" : "E"}${pad(Math.abs(west), 3)}`;
			return `https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_${name}_Map.tif`;
		},
	},
	heights: {
		tilePixels: 32768,
		block: 512,
		metres: (lat) => (40075016.686 / 2 ** 25) * Math.cos((lat * Math.PI) / 180),
		pixel: (lat, lng) => [((lng + 180) / 360) * 2 ** 25, mercator(lat) * 2 ** 25],
		url: (col, row) => {
			let key = "";
			for (let z = 9; z >= 0; z--) key += String(((col >> z) & 1) + 2 * ((row >> z) & 1));
			return `https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/${key}.tif`;
		},
	},
};

/** A TIFF of one tile with the given blocks' pixels; the other blocks are sparse. */
function tiff(map, blocks) {
	const total = Math.ceil(map.tilePixels / map.block) ** 2;
	const tags = [
		[256, 4, [map.tilePixels]],
		[257, 4, [map.tilePixels]],
		[258, 3, [8]],
		[259, 3, [8]],
		[322, 3, [map.block]],
		[323, 3, [map.block]],
		[324, 4, new Array(total).fill(0)],
		[325, 4, new Array(total).fill(0)],
	];
	const data = [];
	let at = HEADER;
	for (const [index, pixels] of blocks) {
		const packed = deflateSync(pixels, { level: 1 });
		tags[6][2][index] = at;
		tags[7][2][index] = packed.length;
		data.push(packed);
		at += packed.length;
	}
	const head = Buffer.alloc(HEADER);
	head.write("II");
	head.writeUInt16LE(42, 2);
	head.writeUInt32LE(8, 4);
	head.writeUInt16LE(tags.length, 8);
	let extra = 1024;
	tags.forEach(([tag, type, values], i) => {
		const entry = 10 + i * 12;
		head.writeUInt16LE(tag, entry);
		head.writeUInt16LE(type, entry + 2);
		head.writeUInt32LE(values.length, entry + 4);
		const write = (v, o) => (type === 3 ? head.writeUInt16LE(v, o) : head.writeUInt32LE(v, o));
		if (values.length === 1) return write(values[0], entry + 8);
		head.writeUInt32LE(extra, entry + 8);
		for (const v of values) {
			write(v, extra);
			extra += 4;
		}
	});
	return Buffer.concat([head, ...data]);
}

/**
 * Puts one map's tile under a point. `valueAt(east, north, column)` gives the pixel that many
 * metres east and north of the point; `column` is the pixel's own column, for even stripes. The
 * point must be well inside a tile.
 */
function lay(name, lat, lng, valueAt) {
	const map = MAPS[name];
	const [px, py] = map.pixel(lat, lng);
	const size = map.metres(lat);
	const shrink = name === "classes" ? Math.cos((lat * Math.PI) / 180) : 1;
	const col = Math.floor(px / map.tilePixels);
	const row = Math.floor(py / map.tilePixels);
	const reach = [Math.ceil(80 / (size * shrink)), Math.ceil(80 / size)];
	const across = Math.ceil(map.tilePixels / map.block);
	const blocks = new Map();
	for (let y = py - reach[1]; y <= py + reach[1] + map.block; y += map.block) {
		for (let x = px - reach[0]; x <= px + reach[0] + map.block; x += map.block) {
			const bx = Math.floor((Math.min(x, px + reach[0]) - col * map.tilePixels) / map.block);
			const by = Math.floor((Math.min(y, py + reach[1]) - row * map.tilePixels) / map.block);
			const index = by * across + bx;
			if (blocks.has(index)) continue;
			const pixels = Buffer.alloc(map.block * map.block);
			const left = col * map.tilePixels + bx * map.block;
			const top = row * map.tilePixels + by * map.block;
			for (let j = 0; j < map.block; j++) {
				const north = (py - (top + j + 0.5)) * size;
				for (let i = 0; i < map.block; i++) pixels[j * map.block + i] = valueAt((left + i + 0.5 - px) * size * shrink, north, left + i);
			}
			blocks.set(index, pixels);
		}
	}
	files.set(map.url(col, row), tiff(map, blocks));
}

function reset() {
	failed.length = 0;
	requests.length = 0;
	progress = 0;
	broken.clear();
}

// Each case gets tiles of its own: the procedure keeps what it has downloaded.
let next = 10.2;
const fresh = () => {
	next += 3;
	if (next > 175) next -= 345; // on to the unused western half
	return { lat: 43.5, lng: next };
};

/** The values of a location whose maps are `classes` and `heights`; null leaves that map out. */
function only(classes, heights = () => 0, cfg) {
	const { lat, lng } = fresh();
	if (classes !== null) lay("classes", lat, lng, typeof classes === "number" ? () => classes : classes);
	if (heights !== null) lay("heights", lat, lng, heights);
	return run([{ id: 1, lat, lng }], cfg)[0].extra;
}

/** Heights with trees `tall` metres high over `share` of every 50 columns. */
const stripes = (share, tall = 6) => (_e, _n, column) => (column % 50 < share * 50 ? tall : 0);

test("without trees the type is WorldCover's commonest", () => {
	reset();
	const types = {
		20: "shrubs", 30: "grass", 40: "cropland", 50: "builtUp", 60: "bare", 70: "snowIce",
		80: "water", 90: "wetland", 95: "mangroves", 100: "mossLichen",
	};
	for (const [code, type] of Object.entries(types)) {
		assert.deepEqual(only(Number(code)), { vegetationType: type, treeCover: 0, canopyHeight: 0 }, type);
	}
	// WorldCover saw trees, but nothing there is tall enough to be one.
	assert.deepEqual(only(10), { vegetationType: "shrubs", treeCover: 0, canopyHeight: 0 });
});

test("where WorldCover sees only grass, the height map finds the trees", () => {
	reset();
	const grass = (share) => only(30, stripes(share));
	// One round crown at the location: its share of the 50 m circle is (radius / 50) squared.
	const crown = (radius) => only(30, (east, north) => (Math.hypot(east, north) < radius ? 6 : 0));
	assert.deepEqual(crown(6.5), { vegetationType: "grass", treeCover: 1, canopyHeight: 6 }, "under 2 % is still grass");
	assert.deepEqual(crown(9), { vegetationType: "woodland", treeCover: 3, canopyHeight: 6 }, "from 2 % it is wooded");
	const sparse = grass(0.1);
	assert.equal(sparse.vegetationType, "woodland");
	assert.ok(sparse.treeCover >= 8 && sparse.treeCover <= 12, `${sparse.treeCover}`);
	assert.equal(grass(0.4).vegetationType, "woodland");
	assert.equal(grass(0.6).vegetationType, "trees", "more ground under trees than not");
	assert.deepEqual(only(30, () => 6), { vegetationType: "trees", treeCover: 100, canopyHeight: 6 });
});

test("the average canopy height makes a wooded place low, regular or tall", () => {
	reset();
	for (const [tall, low, high] of [[4, "lowForest", "lowWoodland"], [5, "trees", "woodland"], [13, "trees", "woodland"], [14, "tallForest", "tallWoodland"]]) {
		assert.equal(only(30, () => tall).vegetationType, low, `${tall} m, dense`);
		assert.equal(only(30, stripes(0.3, tall)).vegetationType, high, `${tall} m, sparse`);
	}
});

test("the average is over the ground under trees only, by area", () => {
	reset();
	// Trees on 30 of every 50 columns: 27 of them 4 m high and 3 of them 20 m. The grass between
	// them does not pull the average down, and the few tall ones do not make the place regular.
	const mixed = only(30, (_e, _n, column) => (column % 50 < 3 ? 20 : column % 50 < 30 ? 4 : 0));
	assert.ok(mixed.canopyHeight > 5.2 && mixed.canopyHeight < 6, `${mixed.canopyHeight}`);
	const fewer = only(30, (_e, _n, column) => (column % 100 < 1 ? 20 : column % 100 < 60 ? 4 : 0));
	assert.ok(fewer.canopyHeight > 4 && fewer.canopyHeight < 4.5, `${fewer.canopyHeight}`);
	assert.equal(fewer.vegetationType, "lowForest");
});

/** WorldCover classes mixed by area: `share` of every 20 columns is `some`, the rest `rest`. */
const mix = (some, share, rest) => (_e, _n, column) => (column % 20 < share * 20 ? some : rest);

test("with hardly any trees, shrubs come before grass", () => {
	reset();
	const type = (classes, heights) => only(classes, heights).vegetationType;
	assert.equal(type(mix(20, 0.05, 30)), "grass", "very few shrubs");
	assert.equal(type(mix(20, 0.2, 30)), "shrubs", "shrubs need not outnumber grass");
	assert.equal(type(mix(10, 0.2, 30)), "shrubs", "nor what WorldCover took for trees");
	// The height map's 1 m vegetation, which WorldCover may have taken for grass.
	assert.equal(type(30, stripes(0.04, 1)), "shrubs");
	assert.equal(type(30, (east, north) => (Math.hypot(east, north) < 3.5 ? 1 : 0)), "grass", "a single bush");
});

test("bare ground is only where there is next to nothing", () => {
	reset();
	const type = (classes, heights) => only(classes, heights).vegetationType;
	assert.equal(type(60), "bare");
	// Grass in narrow stripes, so the circle gets close to the share meant.
	const grass = (of5) => (_e, _n, column) => (column % 5 < of5 ? 30 : 60);
	assert.equal(type(grass(1)), "bare", "about 20% grass is still bare ground");
	assert.equal(type(grass(3)), "grass", "about 60% grass");
	assert.equal(type(mix(20, 0.05, 60)), "bare", "very few shrubs");
	assert.equal(type(mix(20, 0.2, 60)), "shrubs");
	assert.equal(type(60, stripes(0.04, 1)), "shrubs", "low vegetation on bare ground");
});

test("the settings handed to a run change what places are called", () => {
	reset();
	// 10 % tree cover is woodland by default.
	assert.equal(only(30, stripes(0.1)).vegetationType, "woodland");
	assert.equal(only(30, stripes(0.1), { config: { woodedCover: 0.2, shrubLowVegetation: 0.5 } }).vegetationType, "grass");
	assert.equal(only(30, () => 6, { config: { lowBelowMetres: 7 } }).vegetationType, "lowForest");
	assert.equal(only(30, () => 6, { config: { treeHeightMetres: 7 } }).treeCover, 0);
});

test("among wooded places, the shrubs' share against trees decides on shrubland", () => {
	reset();
	// WorldCover in narrow stripes of shrubs (20) and trees (10): about `of5` fifths shrubs.
	const shrubs = (of5) => (_e, _n, column) => (column % 5 < of5 ? 20 : 10);
	const type = (classes, shrubsVsTrees) =>
		only(classes, stripes(0.3), shrubsVsTrees === undefined ? undefined : { config: { shrubsVsTrees } }).vegetationType;
	assert.equal(type(shrubs(4)), "shrubs");
	assert.equal(type(shrubs(1)), "woodland");
	assert.equal(type(shrubs(4), 0.95), "woodland", "a higher limit favours woodland");
	assert.equal(type(shrubs(1), 0.05), "shrubs", "a lower one favours shrubland");
	assert.equal(type(20, 1), "woodland", "at 100 % nothing is above it");
	assert.equal(type(30, 0), "woodland", "neither shrubs nor trees in WorldCover");
});

test("vegetation counts as tree cover from 2 m", () => {
	reset();
	assert.deepEqual(only(30, () => 1), { vegetationType: "shrubs", treeCover: 0, canopyHeight: 0 });
	assert.deepEqual(only(30, () => 2), { vegetationType: "lowForest", treeCover: 100, canopyHeight: 2 });
});

test("only the roadside counts: trees farther than 50 m are left out", () => {
	reset();
	assert.deepEqual(only(30, (east, north) => (Math.hypot(east, north) > 53 ? 9 : 0)), { vegetationType: "grass", treeCover: 0, canopyHeight: 0 });
	assert.equal(only(30, (east, north) => (Math.hypot(east, north) < 47 ? 9 : 0)).vegetationType, "trees");
});

test("shrubs, bare ground and other covers with trees", () => {
	reset();
	assert.equal(only(20, stripes(0.3)).vegetationType, "shrubs", "WorldCover sees more shrubs than trees");
	assert.equal(only(60, stripes(0.3)).vegetationType, "woodland");
	assert.equal(only(10, stripes(0.3)).vegetationType, "woodland");
	const farm = only(40, stripes(0.3));
	assert.equal(farm.vegetationType, "cropland", "farmland stays farmland");
	assert.ok(farm.treeCover > 25 && farm.treeCover < 35, "its trees still show in the cover");
});

test("a coast takes the type of its land; only nearly all water is water", () => {
	reset();
	assert.equal(only((east) => (east < 20 ? 80 : 30)).vegetationType, "grass");
	assert.equal(only((east) => (east < 47 ? 80 : 30)).vegetationType, "water");
});

test("without the height map there is no tree cover, and no type that would need it", () => {
	reset();
	assert.deepEqual(only(30, null), {});
	assert.deepEqual(only(40, null), { vegetationType: "cropland" });
	assert.deepEqual(only(80, null), { vegetationType: "water" });
});

test("no data at all gives no values rather than 0", () => {
	reset();
	assert.deepEqual(run([{ id: 1, lat: 0.5, lng: -140.5 }]), [{ id: 1, extra: {} }]);
	assert.deepEqual(failed, []);
});

test("only the fields asked for are returned", () => {
	reset();
	assert.deepEqual(only(30, () => 0, { fields: ["treeCover"] }), { treeCover: 0 });
	assert.deepEqual(only(30, () => 0, { fields: ["vegetationType"] }), { vegetationType: "grass" });
});

test("each map's tile for a place is asked for by its name", () => {
	reset();
	run([{ id: 1, lat: -16.3911685, lng: 131.8893162 }]);
	const names = requests.map((r) => r.url.split("/").pop()).sort();
	assert.deepEqual(names, ["3101312333.tif", "ESA_WorldCover_10m_2021_v200_S18E129_Map.tif"]);
});

test("a circle across the antimeridian reads the tiles on both sides", () => {
	reset();
	run([{ id: 1, lat: -16.5, lng: 180 }]);
	assert.equal(new Set(requests.map((r) => r.url)).size, 4);
});

test("nearby locations share the headers and blocks, also with later batches", () => {
	reset();
	const { lat, lng } = fresh();
	lay("classes", lat, lng, () => 30);
	lay("heights", lat, lng, () => 0);
	const out = run([
		{ id: 1, lat, lng },
		{ id: 2, lat: lat + 0.0001, lng },
	]);
	assert.equal(out.length, 2);
	assert.equal(progress, 2);
	const asked = requests.length;
	assert.equal(new Set(requests.map((r) => `${r.url} ${r.from}`)).size, asked, "nothing is asked twice");
	run([{ id: 3, lat, lng }]);
	assert.equal(requests.length, asked);
});

test("a later batch can read farther into a kept block without downloading it again", () => {
	reset();
	const { lat, lng } = fresh();
	// Trees only well south of the first location, where the second one is.
	lay("classes", lat, lng, () => 30);
	lay("heights", lat, lng, (_east, north) => (north < -60 ? 9 : 0));
	const south = { id: 2, lat: lat - 0.0011, lng };
	assert.equal(run([{ id: 1, lat, lng }])[0].extra.treeCover, 0);
	const asked = requests.length;
	assert.deepEqual(run([south])[0].extra, { vegetationType: "trees", treeCover: 100, canopyHeight: 9 });
	assert.equal(requests.length, asked);
});

test("only the most recently used tile headers are remembered", () => {
	reset();
	const { lat, lng } = fresh();
	lay("classes", lat, lng, () => 30);
	lay("heights", lat, lng, () => 0);
	const tile = [...files.keys()].at(-1);
	const headerRequests = () => requests.filter((r) => r.url === tile && r.from === 0).length;
	run([{ id: 1, lat, lng }]);
	// Another block of the same tile: its header is still known.
	run([{ id: 2, lat, lng: lng + 0.01 }]);
	assert.equal(headerRequests(), 1);
	// 600 other places, each in a height tile of its own.
	run(Array.from({ length: 600 }, (_, i) => ({ id: 10 + i, lat: 0.5, lng: -170 + i * 0.4 })));
	// A block of the first tile not read yet, so its header is needed again.
	run([{ id: 3, lat, lng: lng + 0.02 }]);
	assert.equal(headerRequests(), 2);
});

test("a block that cannot be unpacked fails its locations", () => {
	reset();
	const { lat, lng } = fresh();
	lay("classes", lat, lng, () => 30);
	[...files.values()].at(-1).fill(0xff, HEADER);
	assert.deepEqual(run([{ id: 1, lat, lng }]), []);
	assert.deepEqual(failed, [1]);
});

test("a failed download fails its locations and is asked again", () => {
	reset();
	const { lat, lng } = fresh();
	lay("classes", lat, lng, () => 30);
	lay("heights", lat, lng, () => 0);
	const heights = [...files.keys()].at(-1);
	broken.set(heights, 500);
	assert.deepEqual(run([{ id: 1, lat, lng }]), []);
	assert.deepEqual(failed, [1]);
	broken.clear();
	assert.deepEqual(run([{ id: 1, lat, lng }]), [{ id: 1, extra: { vegetationType: "grass", treeCover: 0, canopyHeight: 0 } }]);
});

test("a server that ignores the range is not believed", () => {
	reset();
	const { lat, lng } = fresh();
	lay("classes", lat, lng, () => 30);
	broken.set([...files.keys()].at(-1), 200);
	assert.deepEqual(run([{ id: 1, lat, lng }]), []);
	assert.deepEqual(failed, [1]);
});

test("rows without usable coordinates fail", () => {
	reset();
	assert.deepEqual(run([{ id: 1, lat: NaN, lng: 20 }]), []);
	assert.deepEqual(failed, [1]);
	assert.equal(progress, 1);
});
