// Enrichment: the tree cover, canopy height, built-up share, tree heights by direction and
// vegetation type beside the road at each location. The bundled helper reads Meta's canopy height
// and ESA WorldCover (both public maps, in blocks fetched by range request, cached on disk) and
// counts pixels; the rules that turn counts into values are here (rules.ts, types.ts).

import { DEFAULTS, type Rules } from "./rules";
import { CODES, DIRECTIONS, RAYS_FIELD, RAY_ANGLES, classify } from "./types";

const PLUGIN_ID = "vegetation";
const COMMAND = "run";

interface Row {
	id: number;
	lat: number;
	lng: number;
}

interface Config {
	/** The fields this run wants. */
	fields?: string[];
	/** The settings the interface read from settings.json and checked; see index.ts. */
	config?: Partial<Rules> | null;
}

const TYPE_FIELD = "vegetationType";
const COVER_FIELD = "treeCover";
const HEIGHT_FIELD = "canopyHeight";
const BUILT_FIELD = "builtUpCover";
/** WorldCover's class for built-up land. */
const BUILT_UP = 50;

/**
 * Canopy numbers in a reply: pixels, low, trees, their heights added up, then for each direction
 * the percent of sight lines blocked at each of `RAY_ANGLES`.
 */
const CANOPY_VALUES = 4 + RAY_ANGLES.length * DIRECTIONS.length;

type Extra = Record<string, string | number>;

/** One location as the helper counted it: `[id, [[class, pixels], ...], canopy numbers or null]`. */
type Counted = [number, [number, number][], number[] | null];

/** The wanted fields of a counted location. What cannot be told is left out. */
function result(classes: [number, number][], values: number[] | null, wanted: (field: string) => boolean, rules: Rules): Extra {
	const extra: Extra = {};
	const counts = new Uint32Array(CODES);
	for (const [code, pixels] of classes) if (code >= 0 && code < CODES) counts[code] = pixels;
	// The average over the ground under trees only; 0 where there is none.
	const known = values !== null && values.length === CANOPY_VALUES && values[0] > 0;
	const canopy = known
		? { cover: values[2] / values[0], height: values[3] / Math.max(values[2], 1), low: values[1] / values[0] }
		: null;
	const type = classify(counts, canopy, rules);
	if (wanted(TYPE_FIELD) && type !== null) extra[TYPE_FIELD] = type;
	// Of every classified pixel, rounded down like the tree cover. None means no WorldCover tile.
	let classified = 0;
	for (let code = 1; code < counts.length; code++) classified += counts[code];
	if (wanted(BUILT_FIELD) && classified > 0) extra[BUILT_FIELD] = Math.floor((100 * counts[BUILT_UP]) / classified);
	if (canopy === null || values === null) return extra;
	// Both rounded down, so a saved value is on the same side of each limit as the type.
	if (wanted(COVER_FIELD)) extra[COVER_FIELD] = Math.floor(100 * canopy.cover);
	if (wanted(HEIGHT_FIELD)) extra[HEIGHT_FIELD] = Math.floor(10 * canopy.height) / 10;
	if (wanted(RAYS_FIELD)) {
		const n = RAY_ANGLES.length;
		extra[RAYS_FIELD] = DIRECTIONS.map((_, i) => values.slice(4 + n * i, 4 + n * (i + 1)).join(",")).join(" ");
	}
	return extra;
}

export function run(rows: Row[], cfg?: Config) {
	if (mma.aborted()) return [];
	const wanted = (field: string) => !cfg?.fields || cfg.fields.includes(field);
	const rules: Rules = { ...DEFAULTS, ...cfg?.config };

	const valid = rows.filter((r) => isFinite(r.lat) && isFinite(r.lng) && Math.abs(r.lat) <= 85);
	for (const row of rows) {
		if (valid.includes(row)) continue;
		mma.fail(row.id);
		mma.progress(1);
	}
	if (valid.length === 0) return [];

	const ids = new Set(valid.map((r) => r.id));
	const answered = new Set<number>();
	const out: { id: number; extra: Extra }[] = [];
	const payload = JSON.stringify({
		rows: valid.map((r) => [r.id, r.lat, r.lng]),
		land: rules.landRadiusMetres,
		trees: rules.treeRadiusMetres,
		treeHeight: rules.treeHeightMetres,
		lowHeight: rules.lowVegetationHeightMetres,
		reach: rules.lookOutMetres,
	});

	const fail = (id: unknown) => {
		if (typeof id !== "number" || !ids.has(id) || answered.has(id)) return;
		answered.add(id);
		mma.fail(id);
		mma.progress(1);
	};

	try {
		mma.sidecar(PLUGIN_ID, COMMAND, payload, (line: string) => {
			let reply: { r?: Counted[]; f?: number[] };
			try {
				reply = JSON.parse(line);
			} catch {
				return;
			}
			for (const counted of Array.isArray(reply.r) ? reply.r : []) {
				const [id, classes, values] = counted;
				if (typeof id !== "number" || !ids.has(id) || answered.has(id)) continue;
				answered.add(id);
				out.push({ id, extra: result(classes ?? [], values, wanted, rules) });
				mma.progress(1);
			}
			for (const id of Array.isArray(reply.f) ? reply.f : []) fail(id);
		});
	} catch (e) {
		mma.log(2, `vegetation: the helper failed: ${e}`);
	}

	// A helper that died part-way leaves locations unanswered; they must not look enriched.
	for (const id of ids) fail(id);
	return out;
}
