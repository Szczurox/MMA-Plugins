// Enrichment: the tree cover, canopy height and vegetation type beside the road at each location, from Meta's
// canopy height (canopy.ts) and ESA WorldCover (worldcover.ts). `run`, not `map`: the host only
// gives `mma.fetch` to `run`-shaped procedures.

import { Unzlib } from "fflate";
import { CANOPY } from "./canopy";
import { type BlockId, type Blocks, HEADER_BYTES, type Piece, type Source, blockKey, parseHeader, pieces } from "./raster";
import { DEFAULTS, type Rules } from "./rules";
import { CODES, classify } from "./types";
import { WORLD_COVER } from "./worldcover";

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

/**
 * Blocks fetched in one `mma.fetch` list, so in practice all of a batch's. The host keeps up to 48
 * requests of a run in flight at once and returns when the whole list has answered, so short lists
 * leave it waiting for the slowest answer of each.
 */
const BLOCKS_AT_ONCE = 192;
/** Bytes of blocks each copy keeps, for nearby locations in this and later batches. */
const BYTES_KEPT = 16 * 1024 * 1024;
/**
 * Compressed bytes unpacked at a time. A block is only unpacked as far as its batch reads it, which
 * saves much of the work in QuickJS; smaller steps overshoot less.
 */
const UNPACK_STEP = 2048;
/**
 * Tile headers each copy remembers, the least recently used going first. One takes up to 32 KB, and
 * MMA ends a copy that passes 512 MB, which a map spread over thousands of tiles would reach.
 */
const HEADERS_KEPT = 512;

/** A block unpacked from its start, at least as far as it has been needed. */
interface Block {
	/** Room for the whole block; only the first `ready` bytes are filled. */
	pixels: Uint8Array;
	ready: number;
	/** The download, to unpack further for a later batch; null once all of it is unpacked. */
	packed: Uint8Array | null;
}
/** A block's pixels; "empty" where the file holds none; "failed" when it could not be had. */
type Pixels = Block | "empty" | "failed";
/** "missing" is a tile that does not exist. */
type Header = Blocks | "missing" | "failed";
/** What a block turned out to be: its pixels, none, or part of a tile that does not exist. */
type Got = Pixels | "missing";
type Kept = Exclude<Got, "failed">;

// Failures are never kept: the next batch asks again.
const headers = new Map<string, Blocks | "missing">();
const decoded = new Map<string, Kept>();
let keptBytes = 0;

const range = (url: string, from: number, length: number) => ({
	method: "GET",
	url,
	headers: { Range: `bytes=${from}-${from + length - 1}` },
});

const urlOf = (b: BlockId) => b.source.tileUrl(b.col, b.row);

/** Remembers a header as the most recently used. */
function keepHeader(url: string, header: Blocks | "missing") {
	headers.delete(url);
	headers.set(url, header);
	for (const old of headers.keys()) {
		if (headers.size <= HEADERS_KEPT) break;
		headers.delete(old);
	}
}

/** The headers of the tiles these blocks are in. */
function headersFor(blocks: BlockId[]): Map<string, Header> {
	const out = new Map<string, Header>();
	const wanted = new Map<string, Source>();
	for (const b of blocks) {
		const url = urlOf(b);
		const known = headers.get(url);
		if (known) {
			keepHeader(url, known);
			out.set(url, known);
		} else wanted.set(url, b.source);
	}
	if (wanted.size === 0) return out;
	const list = [...wanted];
	const replies = mma.fetch(list.map(([url]) => range(url, 0, HEADER_BYTES)));
	list.forEach(([url, source], i) => {
		const { status, body } = replies[i];
		let header: Header = "failed";
		if (status === 404) header = "missing";
		else if (status === 206) {
			try {
				header = parseHeader(body, source);
			} catch (e) {
				mma.log(2, `vegetation: unusable header in ${url}: ${e}`);
			}
		} else {
			mma.log(2, `vegetation: HTTP ${status} for ${url}`);
		}
		if (header !== "failed") keepHeader(url, header);
		out.set(url, header);
	});
	return out;
}

const sizeOf = (kept: Kept | undefined) =>
	typeof kept === "object" ? kept.pixels.length + (kept.packed?.length ?? 0) : 0;

function forget(key: string) {
	keptBytes -= sizeOf(decoded.get(key));
	decoded.delete(key);
}

function remember(key: string, kept: Kept) {
	forget(key);
	decoded.set(key, kept);
	keptBytes += sizeOf(kept);
	// A Map lists its keys oldest first.
	for (const old of decoded.keys()) {
		if (keptBytes <= BYTES_KEPT) break;
		forget(old);
	}
}

/** Unpacks a block from its start until at least its first `needed` bytes are out. Throws if it cannot. */
function unpack(packed: Uint8Array, size: number, needed: number): Block {
	const pixels = new Uint8Array(size);
	let ready = 0;
	const stream = new Unzlib((chunk) => {
		pixels.set(chunk, ready); // throws on more than a block's worth
		ready += chunk.length;
	});
	for (let at = 0; ready < needed && at < packed.length; at += UNPACK_STEP) {
		stream.push(packed.subarray(at, at + UNPACK_STEP), at + UNPACK_STEP >= packed.length);
	}
	if (ready < needed) throw new Error(`${ready} bytes`);
	return { pixels, ready, packed: ready < size ? packed : null };
}

/** A block and how many of its first bytes will be read. */
interface Wanted {
	block: BlockId;
	needed: number;
}

/** `unpack` for a downloaded block, logging what cannot be used. */
function usable({ block, needed }: Wanted, packed: Uint8Array): Block | "failed" {
	try {
		return unpack(packed, block.source.block ** 2, needed);
	} catch (e) {
		mma.log(2, `vegetation: unusable block ${block.index} of ${urlOf(block)}: ${e}`);
		return "failed";
	}
}

/** Up to a handful of blocks, from memory or downloaded together. */
function blocksFor(wanted: Wanted[]): Map<string, Got> {
	const out = new Map<string, Got>();
	const absent: Wanted[] = [];
	for (const w of wanted) {
		const key = blockKey(w.block);
		let known: Kept | "failed" | undefined = decoded.get(key);
		if (!known) {
			absent.push(w);
			continue;
		}
		if (typeof known === "object" && known.ready < w.needed) {
			// An earlier batch stopped short of this; only part-unpacked blocks keep their download.
			known = usable(w, known.packed!);
		}
		if (known === "failed") forget(key);
		else remember(key, known);
		out.set(key, known);
	}
	if (absent.length === 0) return out;

	const tileHeaders = headersFor(absent.map((w) => w.block));
	const asked: (Wanted & { url: string; from: number; length: number })[] = [];
	for (const { block, needed } of absent) {
		const url = urlOf(block);
		const header = tileHeaders.get(url) ?? "failed";
		if (header === "failed") out.set(blockKey(block), "failed");
		else if (header === "missing" || header.counts[block.index] === 0) {
			const kept = header === "missing" ? "missing" : "empty";
			remember(blockKey(block), kept);
			out.set(blockKey(block), kept);
		} else asked.push({ block, needed, url, from: header.offsets[block.index], length: header.counts[block.index] });
	}
	if (asked.length === 0) return out;

	const replies = mma.fetch(asked.map((a) => range(a.url, a.from, a.length)));
	asked.forEach((a, i) => {
		const { status, body } = replies[i];
		let pixels: Pixels = "failed";
		if (status === 206 && body.length === a.length) {
			pixels = usable(a, body);
		} else {
			mma.log(2, `vegetation: HTTP ${status}, ${body.length} of ${a.length} bytes, for ${a.url}`);
		}
		if (pixels !== "failed") remember(blockKey(a.block), pixels);
		out.set(blockKey(a.block), pixels);
	});
	return out;
}

interface Tally {
	row: Row;
	parts: Piece[];
	/** Blocks still to be counted. */
	left: Set<string>;
	/** WorldCover pixels by class number. */
	classes: Uint32Array;
	/** Canopy pixels in the circle, and how many of them are tall enough to be low vegetation or trees. */
	canopyPixels: number;
	lowPixels: number;
	treePixels: number;
	/** The heights of those, added up. */
	treeMetres: number;
	/** False when part of the circle is in a canopy tile that does not exist. */
	canopyKnown: boolean;
	failed: boolean;
}

function count(tally: Tally, key: string, got: Got, rules: Rules) {
	tally.left.delete(key);
	if (got === "failed") {
		tally.failed = true;
		return;
	}
	for (const part of tally.parts) {
		if (blockKey(part.block) !== key) continue;
		const canopy = part.block.source === CANOPY;
		if (canopy) {
			if (got === "missing") tally.canopyKnown = false;
			tally.canopyPixels += part.length;
		}
		if (typeof got !== "object") continue; // no trees, and no classes
		const { pixels } = got;
		for (let i = part.start; i < part.start + part.length; i++) {
			const value = pixels[i];
			if (!canopy) {
				if (value < CODES) tally.classes[value]++;
				continue;
			}
			if (value >= rules.lowVegetationHeightMetres) tally.lowPixels++;
			if (value >= rules.treeHeightMetres) {
				tally.treePixels++;
				tally.treeMetres += value;
			}
		}
	}
}

/** The wanted fields of a finished location. What cannot be told is left out. */
function result(tally: Tally, wanted: (field: string) => boolean, rules: Rules): Record<string, string | number> {
	const extra: Record<string, string | number> = {};
	// The average over the ground under trees only; 0 where there is none.
	const canopy = tally.canopyKnown
		? {
				cover: tally.treePixels / tally.canopyPixels,
				height: tally.treeMetres / Math.max(tally.treePixels, 1),
				low: tally.lowPixels / tally.canopyPixels,
			}
		: null;
	const type = classify(tally.classes, canopy, rules);
	if (wanted(TYPE_FIELD) && type !== null) extra[TYPE_FIELD] = type;
	if (canopy === null) return extra;
	// Both rounded down, so a saved value is on the same side of each limit as the type.
	if (wanted(COVER_FIELD)) extra[COVER_FIELD] = Math.floor(100 * canopy.cover);
	if (wanted(HEIGHT_FIELD)) extra[HEIGHT_FIELD] = Math.floor(10 * canopy.height) / 10;
	return extra;
}

export function run(rows: Row[], cfg?: Config) {
	if (mma.aborted()) return [];
	const out: { id: number; extra: Record<string, string | number> }[] = [];
	const wanted = (field: string) => !cfg?.fields || cfg.fields.includes(field);
	const rules: Rules = { ...DEFAULTS, ...cfg?.config };

	// Which locations need each block.
	const needed = new Map<string, Wanted & { tallies: Tally[] }>();
	// Neighbours one after another, in strips about 10 km high, so that the blocks of one place
	// are fetched together and its locations finish together.
	const nearby = [...rows].sort((a, b) => Math.floor(a.lat * 10) - Math.floor(b.lat * 10) || a.lng - b.lng);
	for (const row of nearby) {
		if (!isFinite(row.lat) || !isFinite(row.lng) || Math.abs(row.lat) > 85) {
			mma.fail(row.id);
			mma.progress(1);
			continue;
		}
		const parts = [WORLD_COVER, CANOPY].flatMap((s) => pieces(s, s.circle(row.lat, row.lng, rules.radiusMetres)));
		const tally: Tally = {
			row,
			parts,
			left: new Set(),
			classes: new Uint32Array(CODES),
			canopyPixels: 0,
			lowPixels: 0,
			treePixels: 0,
			treeMetres: 0,
			canopyKnown: true,
			failed: false,
		};
		for (const part of parts) {
			const key = blockKey(part.block);
			let entry = needed.get(key);
			if (!entry) needed.set(key, (entry = { block: part.block, needed: 0, tallies: [] }));
			entry.needed = Math.max(entry.needed, part.start + part.length);
			if (tally.left.has(key)) continue;
			tally.left.add(key);
			entry.tallies.push(tally);
		}
	}

	// In the order first needed. Each block is fetched once per batch.
	const order = [...needed.values()];
	for (let i = 0; i < order.length; i += BLOCKS_AT_ONCE) {
		if (mma.aborted()) break;
		const group = order.slice(i, i + BLOCKS_AT_ONCE);
		const blocks = blocksFor(group);
		for (const { block, tallies } of group) {
			const key = blockKey(block);
			for (const tally of tallies) {
				count(tally, key, blocks.get(key) ?? "failed", rules);
				if (tally.left.size > 0) continue;
				if (tally.failed) mma.fail(tally.row.id);
				else out.push({ id: tally.row.id, extra: result(tally, wanted, rules) });
				mma.progress(1);
			}
		}
	}
	return out;
}
