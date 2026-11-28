// Enrichment: hands a chunk of rows to the bundled sidecar, which prints one JSON line per row:
// {id, example} or {id, error}.

const PLUGIN_ID = "test";
const COMMAND = "run";

interface Row {
	id: number;
	lat: number;
	lng: number;
	extra?: Record<string, unknown>;
}

export function run(rows: Row[]) {
	if (mma.aborted()) return [];

	const valid = rows.filter((r) => isFinite(r.lat) && isFinite(r.lng));
	for (const row of rows) if (!valid.includes(row)) mma.fail(row.id);
	if (valid.length === 0) return [];

	const ids = new Set(valid.map((r) => r.id));
	const answered = new Set<number>();
	const out: unknown[] = [];
	const payload = JSON.stringify(valid.map((r) => ({ id: r.id, lat: r.lat, lng: r.lng })));

	mma.sidecar(PLUGIN_ID, COMMAND, payload, (line: string) => {
		let reply: { id?: number; example?: number; error?: string };
		try {
			reply = JSON.parse(line);
		} catch {
			return;
		}
		if (typeof reply.id !== "number" || !ids.has(reply.id) || answered.has(reply.id)) return;
		answered.add(reply.id);
		if (typeof reply.example === "number") {
			out.push({ id: reply.id, patch: { extra: { example: reply.example } } });
		} else {
			mma.fail(reply.id);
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

/** Probe 2b: a read-only query the UI can call through MMA.Procedure.query. It tries the sidecar
 *  from inside the query and reports what happened instead of throwing. */
export function query(input: unknown) {
	try {
		const lines = mma.sidecar(PLUGIN_ID, COMMAND, JSON.stringify([{ id: 1, lat: 10, lng: 20 }]));
		return { ok: true, input, lines };
	} catch (e) {
		return { ok: false, input, error: String(e) };
	}
}
