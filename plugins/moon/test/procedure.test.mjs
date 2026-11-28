import { test } from "node:test";
import assert from "node:assert/strict";

const failed = [];
globalThis.mma = { fail: (id) => failed.push(id), log: () => {} };
const { map } = await import(new URL("../build/procedure.js", import.meta.url).href);
const t = (s) => Date.parse(s) / 1000;
const cfg = (config = null) => ({ fields: [], force: false, config });
const run = (extra, lat = -23.7, lng = 133.88) => map([{ id: 1, lat, lng, extra }], cfg())[0]?.extra;

test("first-quarter afternoon moon over Alice Springs is visible, E, ~60° up", () => {
	const p = run({ datetime: t("2024-10-10T06:30:00Z"), cloudCover: 10 });
	assert.equal(p.moonVisibility, "yes");
	assert.equal(p.moonDirection, "E");
	assert.ok(Math.abs(p.moonAltitude - 60.6) < 2); // astropy reference
});

// JPL Horizons, apparent (refracted) azimuth and altitude seen from the ground: low, middle, high.
// The Moon is 0.5 degrees wide, and moonAzimuth/moonAltitude are rounded to 0.1.
test("position matches JPL Horizons within a third of a Moon width", () => {
	for (const [lat, lng, time, az, alt] of [
		[-34, -58, "2018-03-27T20:00:00Z", 68.45, 2.93],
		[52, 21, "2021-12-15T16:00:00Z", 106.19, 30.51],
		[0, 0, "2018-03-27T22:00:00Z", 321.79, 70.06],
	]) {
		const p = run({ datetime: t(time) }, lat, lng);
		assert.ok(Math.abs(p.moonAltitude - alt) < 0.17, `${time} altitude ${p.moonAltitude}, JPL ${alt}`);
		const dAz = (((p.moonAzimuth - az + 540) % 360) - 180) * Math.cos((alt * Math.PI) / 180);
		assert.ok(Math.abs(dAz) < 0.17, `${time} azimuth ${p.moonAzimuth}, JPL ${az}`);
	}
});

test("heavy cloud hides it", () => {
	assert.equal(run({ datetime: t("2024-10-10T06:30:00Z"), cloudCover: 90 }).moonVisibility, "no");
});

test("cloud cover: visible below 20 %, marginal below 60 %, otherwise not visible", () => {
	for (const [cloudCover, verdict] of [[0, "yes"], [19.9, "yes"], [20, "low"], [59.9, "low"], [60, "no"], [100, "no"]]) {
		assert.equal(run({ datetime: t("2024-10-10T06:30:00Z"), cloudCover }).moonVisibility, verdict, `${cloudCover} %`);
	}
});

test("new moon is never visible", () => {
	assert.equal(run({ datetime: t("2024-10-02T02:00:00Z"), cloudCover: 10 }, -42.88, 147.33).moonVisibility, "no");
});

test("missing datetime fails the row", () => {
	assert.equal(run({}), undefined);
});

test("each provider group writes only its own fields", () => {
	const rowIn = [{ id: 1, lat: -23.7, lng: 133.88, extra: { datetime: t("2024-10-10T06:30:00Z"), cloudCover: 10 } }];
	const pos = Object.keys(map(rowIn, cfg({ group: "position" }))[0].extra).sort();
	assert.deepEqual(pos, ["moonAltitude", "moonAzimuth", "moonDirection", "moonIllumination", "moonPhase"]);
	assert.deepEqual(Object.keys(map(rowIn, cfg({ group: "visibility" }))[0].extra), ["moonVisibility"]);
});

test("visibility without cloud cover is not guessed: the row fails, position rows still work", () => {
	const rowIn = [{ id: 7, lat: -23.7, lng: 133.88, extra: { datetime: t("2024-10-10T06:30:00Z") } }];
	failed.length = 0;
	assert.deepEqual(map(rowIn, cfg({ group: "visibility" })), []);
	assert.deepEqual(failed, [7]);
	assert.ok(map(rowIn, cfg({ group: "position" }))[0].extra.moonAzimuth !== undefined);
});
