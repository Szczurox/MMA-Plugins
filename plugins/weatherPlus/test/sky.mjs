// Shared helpers for the hand-labelled sky tests (labels.test.mjs, tracks.test.mjs).
// Not a test itself: the npm script only runs test/*.test.mjs.

import { readFileSync } from "node:fs";

export const BINS = ["clear", "partly", "mostly", "overcast"];

/**
 * Cloud cover range (%) each `cc:` tag stands for (see validation/LABELLING.md). The first four
 * are the four-step system of labels-map.json, the rest the finer one of tracks-map.json; both
 * are accepted everywhere, and `clear` and `overcast` mean the same in both.
 */
export const RANGES = {
	clear: [0, 5],
	partly: [10, 50],
	mostly: [50, 90],
	overcast: [90, 100],
	"almost-clear": [5, 20],
	slight: [20, 50],
	cloudy: [50, 70],
	"almost-overcast": [70, 90],
};

/** Cloud cover (%) to a bin index (clear / partly / mostly / overcast). */
export const binOf = (cc) => (cc < 10 ? 0 : cc < 50 ? 1 : cc < 90 ? 2 : 3);

/**
 * Calling a clear sky overcast (or the reverse) is not an averaging error, so the extremes are
 * judged separately: tags in the bottom fifth (clear, almost-clear) and the top (almost-overcast,
 * overcast) against a model value in the opposite fifth.
 */
export const LOW_EDGE = 20;
export const HIGH_EDGE = 80;
export const extremeOf = (range) => (range[1] <= LOW_EDGE ? "low" : range[0] >= 70 ? "high" : null);
/** A scored row (with `extreme` and `cc`) the model puts at the opposite end of what the tag says. */
export const opposite = (r) => (r.extreme === "low" && r.cc >= HIGH_EDGE) || (r.extreme === "high" && r.cc < LOW_EDGE);

/** How many percentage points `cc` lies outside the range (0 when inside). */
export const distance = (cc, [lo, hi]) => (cc < lo ? lo - cc : cc > hi ? cc - hi : 0);

/** Absolute path of a file in validation/, as a plain Windows or POSIX path. */
export const validationFile = (name) => new URL(`../validation/${name}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

export function load(file) {
	const data = JSON.parse(readFileSync(file, "utf8"));
	return (data.customCoordinates ?? []).map((loc, i) => ({ i, loc, extra: loc.extra ?? {} }));
}

/** The location's single tag with this prefix, or an error string. */
export function tagged(extra, prefix) {
	const tags = (Array.isArray(extra.tags) ? extra.tags : []).filter((t) => typeof t === "string" && t.startsWith(prefix));
	return tags.length === 1 ? { name: tags[0].slice(prefix.length), tag: tags[0] } : { error: `${tags.length} ${prefix} tags`, count: tags.length };
}

/**
 * The location's single `cc:` label as `{ bin, range }`, `{ unknown }` or `{ error }`. A location
 * without any `cc:` tag is an error, or `{ none }` when `allowNone` is set (a big map where only
 * some panos are labelled).
 */
export function label(extra, { allowNone = false } = {}) {
	const t = tagged(extra, "cc:");
	if (t.error) return allowNone && t.count === 0 ? { none: true } : t;
	if (t.name === "unknown") return { unknown: true };
	const range = RANGES[t.name];
	if (!range) return { error: `unknown tag ${t.tag}` };
	return { name: t.name, range, bin: binOf((range[0] + range[1]) / 2) };
}

/** The capture time must fall in the pano's month (a check on Exact dates, not on this plugin). */
export function dateProblem(extra) {
	const shown = extra.imageDate ?? extra.panoDate;
	const month = new Date(extra.datetime * 1000).toISOString().slice(0, 7);
	return typeof shown === "string" && shown !== month ? `pano is ${shown}, capture time is ${month}` : null;
}

/** Scored-row statistics; `rows` carry `truth` and `pred` as bin indexes. */
export function summarise(rows) {
	const n = rows.length;
	const exact = rows.filter((r) => r.truth === r.pred).length;
	const near = rows.filter((r) => Math.abs(r.truth - r.pred) <= 1).length;
	const gross = rows.filter((r) => Math.abs(r.truth - r.pred) === 3);
	const pct = (k) => (n ? `${((100 * k) / n).toFixed(1)}%` : "-");
	return { n, exact: pct(exact), withinOne: pct(near), gross: gross.length, grossShare: n ? gross.length / n : 0, grossRows: gross };
}
