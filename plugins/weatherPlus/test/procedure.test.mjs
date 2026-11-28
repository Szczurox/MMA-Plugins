import { test } from "node:test";
import assert from "node:assert/strict";

const failed = [];
let progress = 0;
let sidecarCall = null;
let reply = () => [];
let provider = null;
globalThis.MMA = {
	registerPlugin: (plugin) => plugin.activate(),
	registerProvider: (p) => (provider = p),
};
globalThis.mma = {
	fail: (id) => failed.push(id),
	log: () => {},
	aborted: () => false,
	progress: (n) => (progress += n),
	sidecar: (plugin, command, payload, onLine) => {
		sidecarCall = { plugin, command, payload: JSON.parse(payload) };
		for (const line of reply(sidecarCall.payload)) onLine(line);
	},
};
const { run, captureTime } = await import(new URL("../build/procedure.js", import.meta.url).href);
await import(new URL("../build/index.js", import.meta.url).href);

const row = (id, lat, lng, secs) => ({ id, lat, lng, extra: secs === undefined ? {} : { datetime: secs } });
const value = (id, cloudCover, source = "satellite") => JSON.stringify({ id, cloudCover, source });
const written = (id, cloudCover, cloudSource = "satellite") => ({ id, extra: { cloudCover, cloudSource } });
const reset = () => {
	failed.length = 0;
	progress = 0;
	sidecarCall = null;
};

test("sends only rows with a time and valid coordinates, fails the rest", () => {
	reset();
	reply = (payload) => payload.map((p) => value(p.id, 40));
	const out = run([row(1, -33.9, 151.2, 1732655890), row(2, -33.9, 151.2), row(3, 95, 0, 1732655890)]);
	assert.equal(sidecarCall.plugin, "weatherPlus");
	assert.equal(sidecarCall.command, "lookup");
	assert.deepEqual(sidecarCall.payload, [{ id: 1, lat: -33.9, lng: 151.2, t: 1732655890 }]);
	assert.deepEqual(out, [written(1, 40)]);
	assert.deepEqual(failed, [2, 3]);
	assert.equal(progress, 3);
});

test("each value is written with the source it came from", () => {
	reset();
	reply = () => [value(1, 10, "satellite"), value(2, 90, "era5")];
	const out = run([row(1, 0, 0, 1e9), row(2, 0, 0, 1e9)]);
	assert.deepEqual(out, [written(1, 10, "satellite"), written(2, 90, "era5")]);
});

test("a value without a known source is not written", () => {
	reset();
	reply = () => [JSON.stringify({ id: 1, cloudCover: 10 }), value(2, 20, "guess")];
	assert.deepEqual(run([row(1, 0, 0, 1e9), row(2, 0, 0, 1e9)]), []);
	assert.deepEqual(failed, [1, 2]);
	assert.equal(progress, 2);
});

test("the source is a list field offering every source the sidecar reports", () => {
	const { cloudCover, cloudSource } = provider.fieldDefs;
	assert.equal(cloudCover.type, "number");
	assert.equal(cloudSource.type, "enum");
	assert.deepEqual(cloudSource.values, [
		{ value: "satellite", label: "Satellite" },
		{ value: "era5", label: "ERA5" },
	]);
	assert.equal(provider.defaultOff, true);
});

test("per-row errors fail only that row; zero cloud cover is a real value", () => {
	reset();
	reply = () => [value(1, 0), JSON.stringify({ id: 2, error: "no data" }), JSON.stringify({ done: true, rows: 2 })];
	const out = run([row(1, 0, 0, 1e9), row(2, 0, 0, 1e9)]);
	assert.deepEqual(out, [written(1, 0)]);
	assert.deepEqual(failed, [2]);
});

test("rows a dying sidecar never answered are failed, not left blank", () => {
	reset();
	reply = () => [value(1, 55)];
	const out = run([row(1, 0, 0, 1e9), row(2, 0, 0, 1e9)]);
	assert.equal(out.length, 1);
	assert.deepEqual(failed, [2]);
	assert.equal(progress, 2);
});

test("accepts arrays of replies on one line and ignores junk and unknown ids", () => {
	reset();
	reply = () => [
		"not json",
		JSON.stringify([
			{ id: 1, cloudCover: 10, source: "era5" },
			{ id: 99, cloudCover: 20, source: "era5" },
		]),
	];
	const out = run([row(1, 0, 0, 1e9)]);
	assert.deepEqual(out, [written(1, 10, "era5")]);
	assert.deepEqual(failed, []);
});

test("captureTime rejects non-numbers and bad coordinates", () => {
	assert.equal(captureTime(row(1, 0, 0, 5)), 5);
	assert.equal(captureTime(row(1, 0, 0, NaN)), null);
	assert.equal(captureTime(row(1, 0, 181, 5)), null);
	assert.equal(captureTime({ id: 1, lat: 0, lng: 0 }), null);
});
