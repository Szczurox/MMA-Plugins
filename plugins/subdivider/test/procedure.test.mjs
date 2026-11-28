import { test } from "node:test";
import assert from "node:assert/strict";

const failed = [];
const requests = [];
const sidecarCalls = [];
let respond = () => ({ status: 500, text: "" });
let sidecarReply = () => [];
const enc = new TextEncoder();
globalThis.mma = {
	fail: (id) => failed.push(id),
	log: () => {},
	aborted: () => false,
	progress: () => {},
	fetch: (reqs) =>
		reqs.map((req) => {
			requests.push(req);
			const { status, text } = respond(req);
			return { status, body: enc.encode(text) };
		}),
	sidecar: (plugin, command, payload, onLine) => {
		const rows = JSON.parse(payload);
		sidecarCalls.push({ plugin, command, rows });
		for (const line of sidecarReply(rows)) onLine(line);
		return [];
	},
};
const { run } = await import(new URL("../build/procedure.js", import.meta.url).href);

const street = { config: JSON.stringify({ kind: "street" }) };
const county = { config: JSON.stringify({ kind: "county" }) };

const reset = () => {
	failed.length = 0;
	requests.length = 0;
	sidecarCalls.length = 0;
};

// ---- locality and road -----------------------------------------------------------------------

/**
 * One entry of a GetMetadata reply, shaped like the real ones: the pano id at [1][1], the
 * description parts at [3][2], the copyright at [4][0][0][0][0] and the first link's name at
 * [5][0][12][0][0][0][2][0].
 */
function entry(id, { road, parts, official = true } = {}) {
	const e = [];
	e[1] = [2, id];
	if (parts) e[3] = [null, null, parts.map((t) => [t, "en"])];
	e[4] = [[[[official ? "© 2026 Google" : "© Someone"]]]];
	if (road) {
		const links = [];
		links[12] = [[[[null, null, [road]]]]];
		e[5] = [links];
	}
	return e;
}

/** A reply for whichever ids the request asked about, describing them from `known`. */
function streetView(known) {
	return (req) => {
		const ids = JSON.parse(req.body)[2].map((x) => x[0][1]);
		return { status: 200, text: JSON.stringify([[0], ids.map((id) => entry(id, known[id] ?? {}))]) };
	};
}

const row = (id, panoId) => ({ id, lat: 0, lng: 0, panoId });

test("locality and road are read from the pano's metadata", () => {
	reset();
	respond = streetView({
		A: { road: "Marszałkowska", parts: ["Rondo Romana Dmowskiego", "Warsaw, Masovian Voivodeship"] },
		B: { road: "Elizabeth St", parts: ["210 Elizabeth St", "Melbourne, Victoria"] },
	});
	const out = run([row(1, "A"), row(2, "B")], street);
	assert.deepEqual(out, [
		{ id: 1, extra: { locality: "Warsaw", road: "Marszałkowska" } },
		{ id: 2, extra: { locality: "Melbourne", road: "Elizabeth St" } },
	]);
	assert.deepEqual(failed, []);
	assert.equal(sidecarCalls.length, 0);
});

test("locality takes the last part's text before its last comma", () => {
	reset();
	respond = streetView({
		A: { parts: ["Galway, County Galway"] }, // one part, no street
		B: { parts: ["253 Av. Manuel Rodríguez", "Santiago, Santiago Metropolitan Region"] },
		C: { parts: ["Winston-Salem, North Carolina"] },
		D: { parts: ["Bangkok"] }, // a lone name with no comma could be a street: not a place
		E: { parts: ["A8"] },
		F: { parts: ["Main St", "Tasmania"] }, // a region only
		G: { parts: [] },
		H: {}, // no description at all
	});
	const out = run("ABCDEFGH".split("").map((p, i) => row(i, p)), street);
	assert.deepEqual(
		out.map((o) => o.extra.locality),
		["Galway", "Santiago", "Winston-Salem", undefined, undefined, undefined, undefined, undefined],
	);
});

test("an unofficial pano gets no names, a pano with none still answers", () => {
	reset();
	respond = streetView({
		A: { road: "X St", parts: ["Home, Somewhere"], official: false },
		B: {},
	});
	assert.deepEqual(run([row(1, "A"), row(2, "B")], street), [
		{ id: 1, extra: {} },
		{ id: 2, extra: {} },
	]);
	assert.deepEqual(failed, []);
});

test("only the fields the run asked for are written", () => {
	reset();
	respond = streetView({ A: { road: "X St", parts: ["Y St", "Town, Region"] } });
	const only = (fields) => ({ ...street, fields });
	assert.deepEqual(run([row(1, "A")], only(["road"])), [{ id: 1, extra: { road: "X St" } }]);
	assert.deepEqual(run([row(1, "A")], only(["locality"])), [{ id: 1, extra: { locality: "Town" } }]);
	assert.deepEqual(run([row(1, "A")], only([])), [{ id: 1, extra: { locality: "Town", road: "X St" } }]);
});

test("Street View is asked the way the userscript asks it", () => {
	reset();
	respond = streetView({});
	run([row(1, "A"), row(2, "A"), row(3, "B")], street);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].method, "POST");
	assert.ok(requests[0].url.startsWith("https://maps.googleapis.com/$rpc/"));
	assert.ok(requests[0].url.endsWith("MapsJsInternalService/GetMetadata"));
	assert.equal(requests[0].headers["content-type"], "application/json+protobuf");
	// A pano shared by two rows is asked about once.
	assert.deepEqual(JSON.parse(requests[0].body)[2], [[[2, "A"]], [[2, "B"]]]);
});

test("pano ids go 50 to a request, and every row is answered", () => {
	reset();
	respond = streetView({});
	const rows = [];
	for (let i = 0; i < 120; i++) rows.push(row(i, `P${i}`));
	const out = run(rows, street);
	assert.deepEqual(
		requests.map((r) => JSON.parse(r.body)[2].length),
		[50, 50, 20],
	);
	assert.equal(out.length, 120);
	assert.deepEqual(failed, []);
});

test("rows without a pano id fail", () => {
	reset();
	respond = streetView({ A: { road: "X St" } });
	const out = run([row(1, "A"), row(2, ""), row(3, null), { id: 4, lat: 0, lng: 0 }], street);
	assert.deepEqual(out, [{ id: 1, extra: { road: "X St" } }]);
	assert.deepEqual(failed.sort(), [2, 3, 4]);
});

test("a failed request fails only its panos", () => {
	reset();
	const ok = streetView({});
	// The second group of 50 gets an HTTP error.
	respond = (req) => (JSON.parse(req.body)[2][0][0][1] === "P50" ? { status: 503, text: "busy" } : ok(req));
	const rows = [];
	for (let i = 0; i < 120; i++) rows.push(row(i, `P${i}`));
	const out = run(rows, street);
	assert.equal(out.length, 70);
	assert.deepEqual(
		failed.sort((a, b) => a - b),
		Array.from({ length: 50 }, (_, i) => 50 + i),
	);
});

test("an error status or a reply for the wrong number of panos fails the group", () => {
	reset();
	respond = () => ({ status: 200, text: "[[3]]" });
	assert.deepEqual(run([row(1, "A")], street), []);
	respond = () => ({ status: 200, text: JSON.stringify([[0], []]) });
	assert.deepEqual(run([row(2, "B")], street), []);
	respond = () => ({ status: 0, text: "" });
	assert.deepEqual(run([row(3, "C")], street), []);
	assert.deepEqual(failed, [1, 2, 3]);
});

// ---- county ----------------------------------------------------------------------------------

const crow = (id, countryCode) => ({ id, lat: -40.1, lng: 148.0, extra: countryCode ? { countryCode } : {} });

test("county: rows go to the sidecar with their country, and its answers become the field", () => {
	reset();
	sidecarReply = (rows) => [
		JSON.stringify({ id: rows[0].id, secondarySubdivision: "Flinders" }),
		JSON.stringify({ id: rows[1].id }), // no area found
	];
	const out = run([crow(1, "AU"), crow(2, "AU")], county);
	assert.deepEqual(sidecarCalls, [
		{
			plugin: "subdivider",
			command: "lookup",
			rows: [
				{ id: 1, lat: -40.1, lng: 148.0, country: "AU" },
				{ id: 2, lat: -40.1, lng: 148.0, country: "AU" },
			],
		},
	]);
	assert.deepEqual(out, [
		{ id: 1, extra: { secondarySubdivision: "Flinders" } },
		{ id: 2, extra: {} },
	]);
	assert.deepEqual(failed, []);
	assert.equal(requests.length, 0);
});

test("county: rows without a country code or coordinates fail without being sent", () => {
	reset();
	sidecarReply = (rows) => rows.map((r) => JSON.stringify({ id: r.id, secondarySubdivision: "X" }));
	const out = run(
		[crow(1, "AU"), crow(2, undefined), { id: 3, lat: NaN, lng: 0, extra: { countryCode: "AU" } }, { id: 4, lat: 0, lng: 0 }],
		county,
	);
	assert.deepEqual(out, [{ id: 1, extra: { secondarySubdivision: "X" } }]);
	assert.deepEqual(failed.sort(), [2, 3, 4]);
	assert.deepEqual(sidecarCalls[0].rows.map((r) => r.id), [1]);
});

test("county: sidecar errors, unanswered rows, junk lines and repeats", () => {
	reset();
	sidecarReply = () => [
		JSON.stringify({ id: 1, error: "country data unavailable" }),
		"not json",
		JSON.stringify({ id: 99, secondarySubdivision: "Stranger" }), // not one of ours
		JSON.stringify({ id: 3, secondarySubdivision: "Real" }),
		JSON.stringify({ id: 3, secondarySubdivision: "Again" }), // a repeat is ignored
	];
	const out = run([crow(1, "AU"), crow(2, "AU"), crow(3, "AU")], county);
	assert.deepEqual(out, [{ id: 3, extra: { secondarySubdivision: "Real" } }]);
	assert.deepEqual(failed.sort(), [1, 2]); // 1 errored, 2 was never answered
});

test("the provider kind comes from the config, its JSON text, or the requested fields", () => {
	reset();
	sidecarReply = () => [];
	respond = streetView({});
	run([crow(1, "AU")], { config: { kind: "county" } });
	run([crow(1, "AU")], { config: null, fields: ["secondarySubdivision"] });
	assert.equal(sidecarCalls.length, 2);
	run([{ ...row(1, "A") }], { config: { kind: "street" } });
	run([{ ...row(1, "A") }], { config: null, fields: ["road"] });
	assert.equal(requests.length, 2);
});

test("no config and no fields is an error", () => {
	assert.throws(() => run([row(1, "A")], { config: null }));
	assert.throws(() => run([row(1, "A")], undefined));
});
