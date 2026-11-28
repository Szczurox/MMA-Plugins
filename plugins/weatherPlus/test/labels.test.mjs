// Compares hand-made sky labels of random locations with the cloud cover the plugin wrote
// (see validation/LABELLING.md). It measures the error rate per location; runs of panos along one
// road are in tracks.test.mjs instead. Skipped until validation/labels-map.json exists. Reads the
// stored `extra.cloudCover`, so it measures how well the data matches reality and needs no network;
// re-export after the sidecar changes.
//
// Set LABELS=<path> to check another export. The report is always printed; the gross-error
// ceiling below is the only accuracy assertion.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { BINS, HIGH_EDGE, LOW_EDGE, RANGES, binOf, dateProblem, distance, extremeOf, label, load, opposite, summarise, validationFile } from "./sky.mjs";

const FILE = process.env.LABELS ?? validationFile("labels-map.json");

/**
 * Highest share of extreme-tagged panos (clear, almost-clear, almost-overcast, overcast) that the
 * model puts at the opposite end. null: report only.
 */
const MAX_OPPOSITE_EXTREME_SHARE = 0.1; // satellite values: 3 of 196 (1.5%); IFS gave 14 (7.1%)

/** Highest share of cloudy-or-worse panos the model may call clear (below 10 %): Moon relies on it. */
const MAX_MOON_FALSE_POSITIVE_SHARE = 0.05; // satellite values: 2 of 124 (1.6%); IFS gave 3 (2.4%)
const MOON_CUTOFFS = [10, 20, 30, 50];

test("hand labels vs stored cloud cover", { skip: !existsSync(FILE) && `no ${FILE} (see validation/LABELLING.md)` }, () => {
	const problems = [];
	const dateProblems = [];
	const scored = [];
	let unknown = 0;
	for (const { i, loc, extra } of load(FILE)) {
		const l = label(extra);
		if (l.error) {
			problems.push(`#${i} (${loc.lat}, ${loc.lng}): ${l.error}`);
			continue;
		}
		if (l.unknown) {
			unknown++;
			continue;
		}
		if (typeof extra.datetime !== "number" || typeof extra.cloudCover !== "number") {
			problems.push(`#${i} (${loc.lat}, ${loc.lng}): missing datetime or cloudCover (enrich before exporting)`);
			continue;
		}
		const dp = dateProblem(extra);
		if (dp) dateProblems.push(`#${i} (${loc.lat}, ${loc.lng}): ${dp}`);
		scored.push({
			i,
			lat: loc.lat,
			lng: loc.lng,
			t: extra.datetime,
			cc: extra.cloudCover,
			name: l.name,
			range: l.range,
				extreme: extremeOf(l.range),
			truth: l.bin,
			pred: binOf(extra.cloudCover),
		});
	}

	const lines = [`labels: ${scored.length} scored, ${unknown} unknown, ${problems.length} problems`];
	const matrix = (title, rows) => {
		const m = BINS.map(() => BINS.map(() => 0));
		for (const r of rows) m[r.truth][r.pred]++;
		lines.push(`${title} (rows = your label, columns = plugin): ` + BINS.join(" / "));
		m.forEach((row, k) => lines.push(`  ${BINS[k].padEnd(9)} ${row.map((v) => String(v).padStart(4)).join("")}`));
	};
	matrix("confusion", scored);
	const s = summarise(scored);
	lines.push(`all: n=${s.n} exact=${s.exact} within-one-bin=${s.withinOne}`);
	// Per tag: what the stored value looks like for each of your tags, against that tag's range.
	lines.push("per tag (your label): n, median stored %, inside its range, within 20 points of it");
	const names = Object.keys(RANGES).filter((k) => scored.some((r) => r.name === k));
	names.sort((a, b) => RANGES[a][0] + RANGES[a][1] - RANGES[b][0] - RANGES[b][1]);
	for (const name of names) {
		const rows = scored.filter((r) => r.name === name);
		const cc = rows.map((r) => r.cc).sort((a, b) => a - b);
		const d = rows.map((r) => distance(r.cc, r.range));
		const share = (k) => `${((100 * k) / rows.length).toFixed(0)}%`;
		lines.push(`  ${name.padEnd(16)} n=${String(rows.length).padStart(3)} median=${String(cc[Math.floor(cc.length / 2)]).padStart(3)}% inside=${share(d.filter((x) => x === 0).length).padStart(4)} within-20=${share(d.filter((x) => x <= 20).length).padStart(4)}`);
	}
	// Moon visibility: a false positive (model says low cloud, sky was cloudy or worse) is worse than a
	// false negative (model says cloud, sky was clear), and the moon is reliably visible only in 0-10 %.
	const heavy = scored.filter((r) => r.range[0] >= 40);
	const clear = scored.filter((r) => r.name === "clear");
	lines.push(`moon: model cover below X. false positives = of ${heavy.length} cloudy-or-worse panos; found clear = of ${clear.length} clear panos`);
	for (const x of MOON_CUTOFFS) {
		const fp = heavy.filter((r) => r.cc < x).length;
		const hit = clear.filter((r) => r.cc < x).length;
		lines.push(`  below ${String(x).padStart(2)}%: false positives ${fp} (${((100 * fp) / heavy.length).toFixed(1)}%), clear found ${hit} (${((100 * hit) / clear.length).toFixed(1)}%)`);
	}
	const moonFalsePositives = heavy.length ? heavy.filter((r) => r.cc < 10).length / heavy.length : 0;
	// The extremes: a clear sky called overcast (or the reverse) is not an averaging error.
	const low = scored.filter((r) => r.extreme === "low");
	const high = scored.filter((r) => r.extreme === "high");
	const lowWrong = low.filter(opposite);
	const highWrong = high.filter(opposite);
	const share = (k, n) => `${k}/${n} (${n ? ((100 * k) / n).toFixed(1) : "-"}%)`;
	lines.push(`extremes: bottom tags (clear, almost-clear) read ${HIGH_EDGE}%+: ${share(lowWrong.length, low.length)}; top tags (almost-overcast, overcast) read below ${LOW_EDGE}%: ${share(highWrong.length, high.length)}`);
	for (const r of [...lowWrong, ...highWrong].slice(0, 30)) {
		lines.push(`  #${r.i} ${r.lat.toFixed(4)},${r.lng.toFixed(4)} ${new Date(r.t * 1000).toISOString()} you=${r.name} plugin=${r.cc}%`);
	}
	const oppositeShare = low.length + high.length ? (lowWrong.length + highWrong.length) / (low.length + high.length) : 0;
	console.log(lines.join("\n"));

	assert.deepEqual(problems, [], "labels must be one cc: tag per location, on an enriched export");
	assert.deepEqual(dateProblems, [], "capture time must fall in the pano's month");
	assert.ok(scored.length > 0, "no scored locations");
	assert.ok(moonFalsePositives <= MAX_MOON_FALSE_POSITIVE_SHARE, `${(moonFalsePositives * 100).toFixed(1)}% of cloudy-or-worse panos read as clear (above ${MAX_MOON_FALSE_POSITIVE_SHARE * 100}%)`);
	if (MAX_OPPOSITE_EXTREME_SHARE !== null) {
		assert.ok(oppositeShare <= MAX_OPPOSITE_EXTREME_SHARE, `${(oppositeShare * 100).toFixed(1)}% of extreme-tagged panos read at the opposite end (above ${MAX_OPPOSITE_EXTREME_SHARE * 100}%)`);
	}
});
