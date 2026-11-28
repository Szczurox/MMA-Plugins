// Place names from Street View's own metadata, the way the "Map-Making Helper" userscript reads
// them: `GetMetadata` answers a list of pano ids at once.
//   road      the description of the pano's first link (the street name Street View shows on its
//             arrows), as the script does
//   locality  the place in the pano's own description, which ends in "<Locality>, <Region>"
// Only official coverage has either, and some areas have no street labels.

export const ENDPOINT =
	"https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/GetMetadata";

/** Pano ids per request. */
export const IDS_PER_REQUEST = 50;

export const HEADERS = {
	"content-type": "application/json+protobuf",
	"x-user-agent": "grpc-web-javascript/0.1",
};

export interface Place {
	road: string | null;
	locality: string | null;
}

export function payload(ids: string[]): string {
	return JSON.stringify([
		["apiv3", null, null, null, "US", null, null, null, null, null, [[0]]],
		["en", "US"],
		ids.map((id) => [[2, id]]),
		[[1, 2, 3, 4, 8, 6]],
	]);
}

/** Follows `path` through nested arrays; undefined when any step is missing. */
function at(x: unknown, ...path: number[]): unknown {
	let cur = x;
	for (const i of path) {
		if (!Array.isArray(cur)) return undefined;
		cur = cur[i];
	}
	return cur;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The locality from a description's parts, e.g. ["248 26th Rd", "Little River, Kansas"] gives
 * "Little River". Only the last part is read, and only when it has the "<Locality>, <Region>"
 * comma; a lone name without one could be a street, so it is not taken as a place.
 */
export function localityOf(parts: unknown): string | null {
	if (!Array.isArray(parts) || parts.length === 0) return null;
	const last = text(at(parts[parts.length - 1], 0));
	if (!last) return null;
	const comma = last.lastIndexOf(",");
	return comma > 0 ? text(last.slice(0, comma)) : null;
}

/**
 * Parses a `GetMetadata` reply for `ids` into id -> place (null fields when the pano has none or is
 * not official coverage). Throws when the reply is not a success for the whole request.
 */
export function parse(body: string, ids: string[]): Map<string, Place> {
	const reply = JSON.parse(body) as unknown;
	if (at(reply, 0, 0) !== 0) throw new Error(`Street View answered ${JSON.stringify(at(reply, 0))}`);
	const entries = at(reply, 1);
	if (!Array.isArray(entries) || entries.length !== ids.length) {
		throw new Error(`Street View answered ${Array.isArray(entries) ? entries.length : "no"} entries for ${ids.length} ids`);
	}
	const places = new Map<string, Place>();
	ids.forEach((id, i) => {
		const entry = entries[i];
		const copyright = at(entry, 4, 0, 0, 0, 0);
		const official = typeof copyright === "string" && copyright.includes("Google");
		places.set(
			id,
			official
				? { road: text(at(entry, 5, 0, 12, 0, 0, 0, 2, 0)), locality: localityOf(at(entry, 3, 2)) }
				: { road: null, locality: null },
		);
	});
	return places;
}
