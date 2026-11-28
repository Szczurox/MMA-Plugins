// Compares hand-made sky labels of panos along roads with the cloud cover the plugin wrote
// (see validation/LABELLING.md). A drive shares grid cells and hours, so one wrong value makes
// a whole stretch wrong; per-location figures (labels.test.mjs) hide that. A drive is a chain of
// panos captured on one local solar day, each within 40 minutes and 15 km of the one before, whatever
// the road is called (a road often changes name part-way), ordered by capture time. Per drive and overall this
// reports how far the stored cloud cover is from each tag's range and the longest run of
// consecutive panos that are far outside it. Skipped until validation/tracks-map.json exists.
// Needs no network.
//
// Set TRACKS=<path> to check another export. The ceilings below are report-only (null) until
// they are set from real data.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { HIGH_EDGE, LOW_EDGE, dateProblem, distance, extremeOf, label, load, opposite, validationFile } from "./sky.mjs";

const FILE = process.env.TRACKS ?? validationFile("tracks-map.json");

/** Points outside the tag's range that count as wrong; the run of such panos is the measure. */
const WRONG_DISTANCE = 30;
/** Drives with fewer scored panos say nothing about a stretch and are left out of the per-drive report. */
const MIN_DRIVE_ROWS = 5;
/** Longest run of consecutive wrong panos allowed in any drive. null: report only. */
const MAX_WRONG_RUN = null;
/** Highest share of cloudy-or-worse panos the model may call clear (below 10 %): Moon relies on it. */
const MAX_MOON_FALSE_POSITIVE_SHARE = null;
/** Share of cc:-tagged panos allowed to lack the enrichment before the file is called stale. */
const MAX_UNENRICHED_SHARE = 0.01;
const WORST_SHOWN = 15;
/** Coverage captured from this date on was mostly updated after it was tagged, so the tags are stale. */
const STALE_FROM = Date.UTC(2026, 1, 1) / 1000;

/** Local solar day (UTC shifted by longitude), so a daytime drive in Australia is not split at UTC midnight. */
const solarDay = (t, lng) => new Date((t + (lng / 15) * 3600) * 1000).toISOString().slice(0, 10);

/** A pano more than this many seconds or kilometres from the end of a drive starts another one. */
const MAX_GAP_SECONDS = 40 * 60;
const MAX_JUMP_KM = 15;

const km = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));

/** Split one day's panos into drives: each pano joins the nearest drive that ended just before it. */
function chainDrives(rows) {
	const open = [];
	for (const r of [...rows].sort((a, b) => a.t - b.t)) {
		let best = null;
		let bestKm = Infinity;
		for (const d of open) {
			const last = d[d.length - 1];
			if (r.t - last.t > MAX_GAP_SECONDS) continue;
			const dist = km(last, r);
			if (dist <= MAX_JUMP_KM && dist < bestKm) {
				best = d;
				bestKm = dist;
			}
		}
		if (best) best.push(r);
		else open.push([r]);
	}
	return open;
}

/** Longest run of consecutive `true` in `flags`: [length, start index]. */
function longestRun(flags) {
	let best = 0;
	let at = 0;
	let run = 0;
	let from = 0;
	flags.forEach((f, k) => {
		if (!f) {
			run = 0;
			return;
		}
		if (run === 0) from = k;
		run++;
		if (run > best) {
			best = run;
			at = from;
		}
	});
	return [best, at];
}

const pct = (k, n) => (n ? `${((100 * k) / n).toFixed(1)}%` : "-");

test("hand labels along drives vs stored cloud cover", { skip: !existsSync(FILE) && `no ${FILE} (see validation/LABELLING.md)` }, () => {
	const problems = [];
	const dateProblems = [];
	const days = new Map();
	const skipped = { untagged: 0, unknown: 0, unenriched: 0, stale: 0 };
	let tagged = 0;
	for (const { i, loc, extra } of load(FILE)) {
		const l = label(extra, { allowNone: true });
		if (l.none) {
			skipped.untagged++;
			continue;
		}
		if (l.error) {
			problems.push(`#${i} (${loc.lat}, ${loc.lng}): ${l.error}`);
			continue;
		}
		if (l.unknown) {
			skipped.unknown++;
			continue;
		}
		tagged++;
		if (typeof extra.datetime !== "number" || typeof extra.cloudCover !== "number") {
			skipped.unenriched++;
			continue;
		}
		if (extra.datetime >= STALE_FROM) {
			skipped.stale++;
			continue;
		}
		const dp = dateProblem(extra);
		if (dp) dateProblems.push(`#${i} (${loc.lat}, ${loc.lng}): ${dp}`);
		const day = solarDay(extra.datetime, loc.lng);
		if (!days.has(day)) days.set(day, []);
		days.get(day).push({ i, lat: loc.lat, lng: loc.lng, t: extra.datetime, cc: extra.cloudCover, road: typeof extra.road === "string" ? extra.road : "", name: l.name, range: l.range, extreme: extremeOf(l.range), d: distance(extra.cloudCover, l.range) });
	}

	const drives = new Map();
	for (const [day, rows] of days) {
		for (const d of chainDrives(rows)) {
			const roads = [...new Set(d.map((r) => r.road).filter(Boolean))].slice(0, 3);
			let key = `${roads.join(" + ") || "(no road)"} ${day}`;
			for (let k = 2; drives.has(key); k++) key = `${roads.join(" + ") || "(no road)"} ${day} #${k}`;
			drives.set(key, d);
		}
	}

	const all = [];
	const kept = [];
	let tooSmall = 0;
	for (const [key, rows] of drives) {
		all.push(...rows);
		if (rows.length < MIN_DRIVE_ROWS) {
			tooSmall++;
			continue;
		}
		const [run, at] = longestRun(rows.map(opposite));
		kept.push({ key, rows, run, at });
	}

	const n = all.length;
	const heavy = all.filter((r) => r.range[0] >= 40);
	const clear = all.filter((r) => r.name === "clear");
	const moonFalsePositives = heavy.length ? heavy.filter((r) => r.cc < 10).length / heavy.length : 0;
	const wrong = all.filter((r) => r.d >= WRONG_DISTANCE).length;
	const lines = [
		`tracks: ${all.length} scored panos on ${drives.size} drives (${kept.length} with ${MIN_DRIVE_ROWS}+ panos, ${tooSmall} smaller left out of the per-drive list)`,
		`skipped: ${Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(", ")}; ${problems.length} problems`,
		`all drives: inside range ${pct(all.filter((r) => r.d === 0).length, n)}, within 20 points ${pct(all.filter((r) => r.d <= 20).length, n)}, ${WRONG_DISTANCE}+ points off ${wrong} (${pct(wrong, n)})`,
		`moon: of ${heavy.length} cloudy-or-worse panos the model calls ${heavy.filter((r) => r.cc < 10).length} clear (${pct(heavy.filter((r) => r.cc < 10).length, heavy.length)}); of ${clear.length} clear panos it finds ${pct(clear.filter((r) => r.cc < 10).length, clear.length)}`,
	];
	const low = all.filter((r) => r.extreme === "low");
	const high = all.filter((r) => r.extreme === "high");
	lines.push(`extremes: bottom tags (clear, almost-clear) read ${HIGH_EDGE}%+: ${pct(low.filter(opposite).length, low.length)} of ${low.length}; top tags (almost-overcast, overcast) read below ${LOW_EDGE}%: ${pct(high.filter(opposite).length, high.length)} of ${high.length}`);
	const runs = kept.map((d) => d.run);
	lines.push(`drives with a wrong run of 3+: ${runs.filter((r) => r >= 3).length}, 5+: ${runs.filter((r) => r >= 5).length}, 10+: ${runs.filter((r) => r >= 10).length} of ${kept.length}`);
	lines.push(`worst ${WORST_SHOWN} drives by longest run of panos at the opposite end (bottom tag read ${HIGH_EDGE}%+, top tag read below ${LOW_EDGE}%):`);
	for (const d of [...kept].sort((a, b) => b.run - a.run || b.rows.length - a.rows.length).slice(0, WORST_SHOWN)) {
		if (d.run === 0) break;
		const a = d.rows[d.at];
		const b = d.rows[d.at + d.run - 1];
		const inside = d.rows.filter((r) => r.d === 0).length;
		lines.push(`  ${d.key}: n=${d.rows.length} inside=${pct(inside, d.rows.length)} run=${d.run} #${a.i} ${a.lat.toFixed(3)},${a.lng.toFixed(3)} ${new Date(a.t * 1000).toISOString().slice(0, 16)}Z .. #${b.i} ${b.lat.toFixed(3)},${b.lng.toFixed(3)} you=${a.name}..${b.name} plugin=${a.cc}%..${b.cc}%`);
	}
	console.log(lines.join("\n"));

	assert.deepEqual(problems.slice(0, 20), [], "each pano needs at most one cc: tag");
	assert.deepEqual(dateProblems.slice(0, 20), [], "capture time must fall in the pano's month");
	assert.ok(skipped.unenriched <= MAX_UNENRICHED_SHARE * tagged, `${skipped.unenriched} of ${tagged} tagged panos are not enriched (run Exact dates and Weather+, then export again)`);
	assert.ok(kept.length > 0, `no drive with ${MIN_DRIVE_ROWS}+ scored panos`);
	if (MAX_WRONG_RUN !== null) assert.ok(Math.max(...runs) <= MAX_WRONG_RUN, `a wrong run of ${Math.max(...runs)} panos exceeds ${MAX_WRONG_RUN}`);
	if (MAX_MOON_FALSE_POSITIVE_SHARE !== null) assert.ok(moonFalsePositives <= MAX_MOON_FALSE_POSITIVE_SHARE, `${(moonFalsePositives * 100).toFixed(1)}% of cloudy-or-worse panos read as clear`);
});
