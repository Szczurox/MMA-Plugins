// Enrichment: runs in MMA's QuickJS guest (no DOM, no Node APIs).

interface Row {
	id: number;
	lat: number;
	lng: number;
	extra?: Record<string, unknown>;
}

/** Every entry point receives `{ fields, force, config }` as its last argument. */
export function map(rows: Row[], _cfg?: unknown) {
	const out: unknown[] = [];
	for (const row of rows) {
		if (!isFinite(row.lat) || !isFinite(row.lng)) {
			mma.fail(row.id);
			continue;
		}
		// TODO: compute the real value.
		out.push({ id: row.id, extra: { example: 0 } });
	}
	return out;
}
