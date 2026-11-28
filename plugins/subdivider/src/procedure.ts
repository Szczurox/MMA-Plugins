// Enrichment. One procedure serves two providers; the provider's `config.kind` says which:
//   "street"  locality and road, from Street View's own metadata for the pano id (50 ids per
//             request, see google.ts)
//   "county"  secondarySubdivision, from the bundled sidecar, which looks the point up in the
//             country's second-level (ADM2) boundaries
// `run`, not `map`: the host only gives `mma.fetch` and `mma.sidecar` to `run`-shaped procedures.

import { ENDPOINT, HEADERS, IDS_PER_REQUEST, type Place, parse, payload } from "./google";
import { decodeUtf8 } from "./utf8";

interface Row {
	id: number;
	lat: number;
	lng: number;
	panoId?: string | null;
	extra?: Record<string, unknown> | null;
}

interface Config {
	kind?: string;
}

type Cfg = { config?: Config | string | null; fields?: string[] } | null | undefined;

const PLUGIN_ID = "subdivider";
const COMMAND = "lookup";

/** Requests sent in one `mma.fetch` list. */
const REQUESTS_AT_ONCE = 4;

const STREET_FIELDS = ["locality", "road"] as const;

const bodyText = (r: { status: number; body: Uint8Array }): string => decodeUtf8(r.body);

/** The provider's kind from its config (an object or JSON text), else from the fields it was asked for. */
function kindOf(cfg: Cfg): "street" | "county" | null {
	let config = cfg?.config;
	if (typeof config === "string") {
		try {
			config = JSON.parse(config) as Config;
		} catch {
			config = null;
		}
	}
	const kind = typeof config === "object" && config ? config.kind : undefined;
	if (kind === "street" || kind === "county") return kind;
	const fields = Array.isArray(cfg?.fields) ? cfg.fields : [];
	if (fields.includes("secondarySubdivision")) return "county";
	if (fields.some((f) => (STREET_FIELDS as readonly string[]).includes(f))) return "street";
	return null;
}

/** Place per pano id; ids whose request failed are left out. */
function placesFor(panoIds: string[]) {
	const groups: string[][] = [];
	for (let i = 0; i < panoIds.length; i += IDS_PER_REQUEST) groups.push(panoIds.slice(i, i + IDS_PER_REQUEST));

	const results = new Map<string, Place>();
	for (let i = 0; i < groups.length; i += REQUESTS_AT_ONCE) {
		if (mma.aborted()) break;
		const batch = groups.slice(i, i + REQUESTS_AT_ONCE);
		const replies = mma.fetch(
			batch.map((ids) => ({ method: "POST", url: ENDPOINT, headers: HEADERS, body: payload(ids) })),
		);
		batch.forEach((ids, j) => {
			if (replies[j].status !== 200) {
				const why = bodyText(replies[j]).replace(/\s+/g, " ").slice(0, 200);
				mma.log(2, `subdivider: Street View answered HTTP ${replies[j].status} for ${ids.length} panos: ${why}`);
				return;
			}
			try {
				for (const [id, place] of parse(bodyText(replies[j]), ids)) results.set(id, place);
			} catch (e) {
				mma.log(2, `subdivider: unusable Street View reply for ${ids.length} panos: ${e}`);
			}
		});
		mma.progress(batch.reduce((n, ids) => n + ids.length, 0));
	}
	return results;
}

function runStreet(rows: Row[], cfg: Cfg) {
	// Write only the fields this run asked for; all of them when it names none.
	const asked = Array.isArray(cfg?.fields) && cfg.fields.length > 0 ? cfg.fields : null;
	const want = STREET_FIELDS.filter((f) => asked === null || asked.includes(f));

	const withPano = rows.filter((r) => typeof r.panoId === "string" && r.panoId.length > 0);
	for (const row of rows) if (!withPano.includes(row)) mma.fail(row.id);
	if (withPano.length === 0) return [];

	const places = placesFor([...new Set(withPano.map((r) => r.panoId as string))]);
	const out: { id: number; extra: Record<string, string> }[] = [];
	for (const r of withPano) {
		const place = places.get(r.panoId as string);
		if (place === undefined) {
			mma.fail(r.id);
			continue;
		}
		// A pano with no name to give is still answered, just with no fields.
		const extra: Record<string, string> = {};
		for (const f of want) {
			const value = place[f];
			if (value) extra[f] = value;
		}
		out.push({ id: r.id, extra });
	}
	return out;
}

function parseLine(line: string): { id?: number; secondarySubdivision?: string; error?: string } | null {
	try {
		const v = JSON.parse(line);
		return v && typeof v === "object" ? v : null;
	} catch {
		return null;
	}
}

function runCounty(rows: Row[]) {
	const sent: { id: number; lat: number; lng: number; country: string }[] = [];
	for (const row of rows) {
		const country = row.extra?.countryCode;
		if (typeof country === "string" && country && isFinite(row.lat) && isFinite(row.lng)) {
			sent.push({ id: row.id, lat: row.lat, lng: row.lng, country });
		} else {
			mma.fail(row.id);
		}
	}
	if (sent.length === 0) return [];

	const ids = new Set(sent.map((r) => r.id));
	const answered = new Set<number>();
	const out: { id: number; extra: Record<string, string> }[] = [];
	mma.sidecar(PLUGIN_ID, COMMAND, JSON.stringify(sent), (line: string) => {
		const reply = parseLine(line);
		if (!reply || typeof reply.id !== "number" || !ids.has(reply.id) || answered.has(reply.id)) return;
		answered.add(reply.id);
		if (typeof reply.error === "string") {
			mma.fail(reply.id);
		} else {
			// A point in no area (or a country with no data) is still answered, just with no field.
			const county = reply.secondarySubdivision;
			out.push({ id: reply.id, extra: typeof county === "string" && county ? { secondarySubdivision: county } : {} });
		}
		mma.progress(1);
	});

	// A sidecar that died part-way leaves rows unanswered; they must not look enriched.
	for (const id of ids) {
		if (!answered.has(id)) {
			mma.fail(id);
			mma.progress(1);
		}
	}
	return out;
}

export function run(rows: Row[], cfg?: Cfg) {
	const kind = kindOf(cfg);
	if (kind === null) {
		mma.log(3, `subdivider: no provider kind in ${JSON.stringify(cfg)}`);
		throw new Error("unknown provider kind");
	}
	if (mma.aborted()) return [];
	return kind === "county" ? runCounty(rows) : runStreet(rows, cfg);
}
