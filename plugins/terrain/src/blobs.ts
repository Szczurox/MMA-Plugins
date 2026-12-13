// What a blob is, how it is stored on locations and how it is drawn. Pure: no MMA calls.
//
// Each blob is stored once, in the `terrainBlobs` extra field of one location: its carrier, the
// location nearest to the blob's highest point.

export const FIELD = "terrainBlobs";
/** Set on every location a search has covered, whether or not anything was found near it. */
export const CHECKED = "terrain";

/** One thing that sticks out, as stored (short keys keep the map file small). */
export interface TerrainBlob {
	/** "t1_" and the geohash of its highest point: enough to say where it is. */
	i: string;
	/** Metres it stands above its surroundings. */
	h: number;
	/** Outline rings, encoded polylines with 4 decimals; clockwise rings are holes. */
	o: string[];
	/** Rings around the parts that reach orange, red and purple. A blob with purple is a landmark. */
	m?: string[];
	r?: string[];
	p?: string[];
	/** The one inner colour (red) of the first version; drawn until the next search. */
	c?: string[];
}

/** Carrier location id to the blobs it stores. */
export type Holdings = Map<number, TerrainBlob[]>;

export interface Places {
	ids: number[];
	lats: number[];
	lngs: number[];
}

/** One location edit. MMA merges `extra`, so only the keys here change; null removes one. */
export interface Row {
	put: { id: number; extra: { terrainBlobs?: TerrainBlob[] | null; terrain?: 1 | null; terrainSees?: [Record<string, number>] | null } };
}

const row = (id: number, blobs: TerrainBlob[] | null): Row => ({
	put: { id, extra: { terrainBlobs: blobs?.length ? blobs : null } },
});

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");

/** The blobs in a stored value. Extra fields are user-editable, so anything odd is skipped. */
export function parseBlobs(value: unknown): TerrainBlob[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(b): b is TerrainBlob =>
			typeof b?.i === "string" &&
			peakOf(b.i) !== null &&
			typeof b.h === "number" &&
			strings(b.o) &&
			[b.m, b.r, b.p, b.c].every((rings) => rings === undefined || strings(rings)),
	);
}

const GEOHASH = "0123456789bcdefghjkmnpqrstuvwxyz";

/** Where a blob's highest point is, read from its id alone. */
export function peakOf(id: string): { lat: number; lng: number } | null {
	const code = /^t1_([0-9bcdefghjkmnpqrstuvwxyz]{4,12})$/.exec(id)?.[1];
	if (!code) return null;
	const ranges = [
		[-180, 180],
		[-90, 90],
	];
	let axis = 0;
	for (const char of code) {
		const digit = GEOHASH.indexOf(char);
		for (let bit = 4; bit >= 0; bit--) {
			const range = ranges[axis];
			range[(digit >> bit) & 1 ? 0 : 1] = (range[0] + range[1]) / 2;
			axis = 1 - axis;
		}
	}
	return { lng: (ranges[0][0] + ranges[0][1]) / 2, lat: (ranges[1][0] + ranges[1][1]) / 2 };
}

/** An encoded polyline as [lng, lat] points, continuous across the antimeridian. */
export function decodeRing(text: string): [number, number][] {
	const out: [number, number][] = [];
	let at = 0;
	let lat = 0;
	let lng = 0;
	const next = () => {
		let value = 0;
		let shift = 0;
		let byte = 32;
		while (byte >= 32 && at < text.length) {
			byte = text.charCodeAt(at++) - 63;
			value |= (byte & 31) << shift;
			shift += 5;
		}
		return value & 1 ? ~(value >> 1) : value >> 1;
	};
	while (at < text.length) {
		lat += next();
		lng += next();
		let x = lng / 1e4;
		const previous = out.length ? out[out.length - 1][0] : x;
		if (x - previous > 180) x -= 360;
		if (previous - x > 180) x += 360;
		out.push([x, lat / 1e4]);
	}
	return out;
}

const KM_PER_DEGREE = 111.195;
const SQUARE = 0.25;

/** A lookup for the location nearest a point, within `maxKm`. */
export function nearestFinder(places: Places): (lat: number, lng: number, maxKm: number) => number | null {
	const columns = 360 / SQUARE;
	const column = (lng: number) => ((Math.floor(lng / SQUARE) % columns) + columns) % columns;
	const squares = new Map<string, number[]>();
	for (let i = 0; i < places.ids.length; i++) {
		const key = `${Math.floor(places.lats[i] / SQUARE)},${column(places.lngs[i])}`;
		const here = squares.get(key);
		if (here) here.push(i);
		else squares.set(key, [i]);
	}
	return (lat, lng, maxKm) => {
		const cos = Math.max(0.02, Math.cos((lat * Math.PI) / 180));
		const south = Math.floor(lat / SQUARE);
		const west = column(lng);
		let best: number | null = null;
		let bestKm = maxKm;
		let bestId = Infinity;
		// Rings of squares outwards, until no closer location can be in the next one.
		const lastRing = Math.ceil(maxKm / (KM_PER_DEGREE * SQUARE * cos)) + 1;
		for (let ring = 0; ring <= lastRing; ring++) {
			if (best !== null && (ring - 1) * SQUARE * KM_PER_DEGREE * cos > bestKm) break;
			for (let dy = -ring; dy <= ring; dy++) {
				const step = Math.abs(dy) === ring ? 1 : 2 * ring || 1;
				for (let dx = -ring; dx <= ring; dx += step) {
					const key = `${south + dy},${(((west + dx) % columns) + columns) % columns}`;
					for (const i of squares.get(key) ?? []) {
						let east = places.lngs[i] - lng;
						east -= 360 * Math.round(east / 360);
						const km = Math.hypot(places.lats[i] - lat, east * cos) * KM_PER_DEGREE;
						// Equally near locations go to the lowest id, so the choice is stable.
						if (km < bestKm || (km === bestKm && places.ids[i] < bestId)) {
							best = places.ids[i];
							bestKm = km;
							bestId = places.ids[i];
						}
					}
				}
			}
		}
		return best;
	};
}

/** Every stored blob once. A map merge or an unusual undo can leave copies. */
export function uniqueBlobs(held: Holdings): TerrainBlob[] {
	const byId = new Map<string, TerrainBlob>();
	for (const blobs of held.values()) for (const blob of blobs) byId.set(blob.i, blob);
	return [...byId.values()];
}

/** A blob farther than this from every location is not kept, km. */
export const CARRIER_KM = 150;

/** Gives each blob to the location nearest its highest point. */
export function assign(blobs: TerrainBlob[], places: Places): Holdings {
	const nearest = nearestFinder(places);
	const held: Holdings = new Map();
	const sorted = [...new Map(blobs.map((b) => [b.i, b])).values()].sort((a, b) => (a.i < b.i ? -1 : 1));
	for (const blob of sorted) {
		const peak = peakOf(blob.i);
		const carrier = peak && nearest(peak.lat, peak.lng, CARRIER_KM);
		if (carrier === null) continue;
		const here = held.get(carrier);
		if (here) here.push(blob);
		else held.set(carrier, [blob]);
	}
	return held;
}

/** The edits that turn the stored `current` into `next`, leaving unchanged carriers alone. */
export function changeRows(current: Holdings, next: Holdings): Row[] {
	const rows: Row[] = [];
	for (const id of current.keys()) if (!next.has(id)) rows.push(row(id, null));
	for (const [id, blobs] of next) {
		if (JSON.stringify(current.get(id)) !== JSON.stringify(blobs)) rows.push(row(id, blobs));
	}
	return rows;
}

/**
 * The edits that give blobs lost with deleted locations to surviving ones. `current` is what is
 * stored now; an orphan that some location still stores is left as it is.
 */
export function healRows(orphans: TerrainBlob[], current: Holdings, places: Places): Row[] {
	const stored = new Set(uniqueBlobs(current).map((b) => b.i));
	const lost = orphans.filter((b) => !stored.has(b.i));
	const adopted = assign(lost, places);
	return [...adopted].map(([id, blobs]) => row(id, [...(current.get(id) ?? []), ...blobs]));
}

/** The size the blobs add to the map file, bytes. */
export function storedBytes(held: Holdings): number {
	let total = 0;
	for (const blobs of held.values()) total += JSON.stringify(blobs).length + FIELD.length + 4;
	return total;
}

/** Adds, or with null removes, the checked mark on `ids`, in the same edits as `rows`. */
export function markRows(rows: Row[], ids: Iterable<number>, mark: 1 | null): Row[] {
	const byId = new Map(rows.map((r) => [r.put.id, r]));
	for (const id of ids) {
		const edit = byId.get(id);
		if (edit) edit.put.extra.terrain = mark;
		else byId.set(id, { put: { id, extra: { terrain: mark } } });
	}
	return [...byId.values()];
}

/** Colours from lowest to highest: yellow, orange, red, purple. */
export type Tier = 0 | 1 | 2 | 3;

export interface Shape {
	/** The outer ring, then its holes. */
	polygon: [number, number][][];
	tier: Tier;
	/** The blob it belongs to. */
	id: string;
}

function signedArea(ring: [number, number][]): number {
	let total = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i];
		const b = ring[(i + 1) % ring.length];
		total += a[0] * b[1] - b[0] * a[1];
	}
	return total / 2;
}

export function contains(ring: [number, number][], [x, y]: [number, number]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const a = ring[i];
		const b = ring[j];
		if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
	}
	return inside;
}

/** Outer rings with their holes, from a flat list of rings. */
export function polygons(encoded: string[]): [number, number][][][] {
	const rings = encoded.map(decodeRing).filter((r) => r.length >= 3);
	const outers = rings
		.filter((r) => signedArea(r) > 0)
		.map((ring) => ({ area: signedArea(ring), rings: [ring] }))
		.sort((a, b) => a.area - b.area);
	for (const hole of rings.filter((r) => signedArea(r) < 0)) {
		// The smallest outer ring around it.
		outers.find((o) => contains(o.rings[0], hole[0]))?.rings.push(hole);
	}
	return outers.map((o) => o.rings);
}

/** What to draw, lowest colour first, so the higher ones lie on top. */
export function shapes(blobs: TerrainBlob[]): Shape[] {
	const layers: [Tier, (b: TerrainBlob) => string[] | undefined][] = [
		[0, (b) => b.o],
		[1, (b) => b.m],
		[2, (b) => b.r ?? b.c],
		[3, (b) => b.p],
	];
	return layers.flatMap(([tier, rings]) =>
		blobs.flatMap((b) => polygons(rings(b) ?? []).map((polygon) => ({ polygon, tier, id: b.i }))),
	);
}

/** A point this close to a degree line (degrees) is on it: outlines end up to half a cell off it. */
const SEAM_NEAR = 0.0015;
/** Two seam edges must share more than this to be one landform, degrees. */
const SEAM_OVERLAP = 0.0006;

/**
 * Every part of each landform. The helper analyses each 1 degree tile on its own, so a mountain
 * across a degree line comes as two blobs that share an edge along it. Blobs whose outlines have
 * an edge on the same degree line, over the same stretch of it, are one landform. The map from
 * a blob's id gives all the ids of its landform, itself included.
 */
export function seamGroups(blobs: TerrainBlob[]): Map<string, string[]> {
	/** Seam edges by degree line, as [from, to, blob index] along the line. */
	const lines = new Map<string, [number, number, number][]>();
	const along = (key: string, a: number, b: number, blob: number) => {
		const list = lines.get(key);
		const edge: [number, number, number] = [Math.min(a, b), Math.max(a, b), blob];
		if (list) list.push(edge);
		else lines.set(key, [edge]);
	};
	const meridian = (x: number) => ((((Math.round(x) + 180) % 360) + 360) % 360) - 180;
	blobs.forEach((blob, index) => {
		for (const text of blob.o) {
			const ring = decodeRing(text);
			for (let i = 0; i < ring.length; i++) {
				const [x1, y1] = ring[i];
				const [x2, y2] = ring[(i + 1) % ring.length];
				if (Math.abs(x1 - Math.round(x1)) <= SEAM_NEAR && Math.abs(x2 - Math.round(x2)) <= SEAM_NEAR && Math.round(x1) === Math.round(x2)) {
					along(`x${meridian(x1)}`, y1, y2, index);
				}
				if (Math.abs(y1 - Math.round(y1)) <= SEAM_NEAR && Math.abs(y2 - Math.round(y2)) <= SEAM_NEAR && Math.round(y1) === Math.round(y2)) {
					along(`y${Math.round(y1)}`, x1, x2, index);
				}
			}
		}
	});
	const parent = blobs.map((_, i) => i);
	const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
	for (const edges of lines.values()) {
		edges.sort((a, b) => a[0] - b[0]);
		let active: [number, number, number][] = [];
		for (const edge of edges) {
			active = active.filter((o) => o[1] - edge[0] > SEAM_OVERLAP);
			for (const other of active) {
				if (other[2] !== edge[2] && Math.min(other[1], edge[1]) - edge[0] > SEAM_OVERLAP) parent[root(edge[2])] = root(other[2]);
			}
			active.push(edge);
		}
	}
	const members = new Map<number, string[]>();
	blobs.forEach((blob, i) => members.set(root(i), [...(members.get(root(i)) ?? []), blob.i]));
	return new Map(blobs.map((blob, i) => [blob.i, members.get(root(i)) as string[]]));
}

export interface Landmark {
	/** The id of its tallest part. */
	id: string;
	/** Metres its tallest part rises above the surroundings. */
	height: number;
	/** The tallest part's highest point. */
	lat: number;
	lng: number;
	/** Around all its parts. */
	bounds: { south: number; west: number; north: number; east: number };
}

/** Purple parts this near the tallest one belong to the same landmark, km. */
export const SAME_LANDMARK_KM = 15;

/**
 * The landmarks, tallest first. One range is often several blobs, so each blob with purple joins
 * the first, taller landmark whose summit is near. Distance is measured to that summit only, so
 * a long chain of peaks does not collapse into one entry.
 */
export function landmarks(blobs: TerrainBlob[]): Landmark[] {
	const found: Landmark[] = [];
	const marked = blobs.filter((b) => b.p?.length).sort((a, b) => b.h - a.h || (a.i < b.i ? -1 : 1));
	for (const blob of marked) {
		const peak = peakOf(blob.i);
		if (!peak) continue;
		const cos = Math.cos((peak.lat * Math.PI) / 180);
		const home = found.find((l) => {
			let east = peak.lng - l.lng;
			east -= 360 * Math.round(east / 360);
			return Math.hypot(peak.lat - l.lat, east * cos) * KM_PER_DEGREE <= SAME_LANDMARK_KM;
		});
		const landmark = home ?? {
			id: blob.i,
			height: blob.h,
			lat: peak.lat,
			lng: peak.lng,
			bounds: { south: peak.lat, west: peak.lng, north: peak.lat, east: peak.lng },
		};
		if (!home) found.push(landmark);
		const box = landmark.bounds;
		for (const [lng, lat] of blob.o.flatMap(decodeRing)) {
			// On the same side of the antimeridian as the summit.
			const x = lng - 360 * Math.round((lng - landmark.lng) / 360);
			box.south = Math.min(box.south, lat);
			box.north = Math.max(box.north, lat);
			box.west = Math.min(box.west, x);
			box.east = Math.max(box.east, x);
		}
	}
	return found;
}
