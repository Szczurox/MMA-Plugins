// What both source maps share: world grids cut into Cloud Optimized GeoTIFF tiles of one byte per
// pixel, in deflate-compressed square blocks listed in each file's header. The header and single
// blocks are fetched with range requests, so a whole file never is. Pure.

/** One source map. */
export interface Source {
	/** Short name, for cache keys and the log. */
	name: string;
	/** Pixels across and down one tile. */
	tilePixels: number;
	/** Pixels across and down one block. */
	block: number;
	/** Pixels around the globe, and from the grid's top edge to its bottom. */
	columns: number;
	rows: number;
	/** `col` and `row` count tiles east and south from the grid's top left corner. */
	tileUrl(col: number, row: number): string;
	/** The pixels whose centres are within `radius` metres of a point. */
	circle(lat: number, lng: number, radius: number): Span[];
}

/** The header read: the full-resolution block lists of both maps end before byte 36000. */
export const HEADER_BYTES = 36 * 1024;

/** Typed arrays, 4 bytes a number: a tile has thousands of blocks and many tiles are remembered. */
export interface Blocks {
	offsets: Uint32Array;
	counts: Uint32Array;
}

/** Where the full-resolution blocks are, from the start of a file. Throws on any other layout. */
export function parseHeader(bytes: Uint8Array, source: Source): Blocks {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 8 || bytes[0] !== 0x49 || bytes[1] !== 0x49 || view.getUint16(2, true) !== 42) {
		throw new Error("not a little-endian TIFF");
	}
	const ifd = view.getUint32(4, true);
	const tags = new Map<number, { type: number; count: number; at: number }>();
	const entries = view.getUint16(ifd, true);
	for (let i = 0; i < entries; i++) {
		const entry = ifd + 2 + i * 12;
		const type = view.getUint16(entry + 2, true);
		const count = view.getUint32(entry + 4, true);
		const inline = (type === 3 ? 2 : 4) * count <= 4;
		tags.set(view.getUint16(entry, true), { type, count, at: inline ? entry + 8 : view.getUint32(entry + 8, true) });
	}
	const values = (tag: number): Uint32Array => {
		const t = tags.get(tag);
		if (!t || (t.type !== 3 && t.type !== 4)) throw new Error(`unusable TIFF tag ${tag}`);
		const out = new Uint32Array(t.count);
		for (let i = 0; i < t.count; i++) {
			out[i] = t.type === 3 ? view.getUint16(t.at + i * 2, true) : view.getUint32(t.at + i * 4, true);
		}
		return out;
	};
	const expect = (tag: number, wanted: number) => {
		const found = values(tag)[0];
		if (found !== wanted) throw new Error(`TIFF tag ${tag} is ${found}, expected ${wanted}`);
	};
	expect(256, source.tilePixels); // width
	expect(257, source.tilePixels); // height
	expect(258, 8); // bits per pixel
	expect(259, 8); // deflate
	expect(322, source.block);
	expect(323, source.block);
	if (tags.has(317)) expect(317, 1); // no predictor
	const offsets = values(324);
	const counts = values(325);
	const total = Math.ceil(source.tilePixels / source.block) ** 2;
	if (offsets.length !== total || counts.length !== total) throw new Error("unexpected number of blocks");
	return { offsets, counts };
}

/** One row of pixels of a circle: columns `from`..`to` inclusive (not wrapped) of global row `y`. */
export interface Span {
	y: number;
	from: number;
	to: number;
}

/**
 * The spans of a circle on a grid: its centre at column `x` and row `y`, in pixels, with a row's
 * distance from the centre measured by `north(row)` in the same unit as `reach`, and `perUnit`
 * columns to one such unit going east.
 */
export function spans(source: Source, x: number, rows: [number, number], reach: number, north: (row: number) => number, perUnit: number): Span[] {
	const out: Span[] = [];
	for (let y = rows[0]; y <= rows[1]; y++) {
		if (y < 0 || y >= source.rows) continue;
		const half = Math.sqrt(Math.max(reach * reach - north(y) ** 2, 0)) * perUnit;
		const from = Math.ceil(x - half - 0.5);
		const to = Math.floor(x + half - 0.5);
		if (to >= from) out.push({ y, from, to });
	}
	return out;
}

export interface BlockId {
	source: Source;
	/** Tile column and row, see `Source.tileUrl`. */
	col: number;
	row: number;
	/** Block number inside the tile. */
	index: number;
}

export const blockKey = (b: BlockId): string => `${b.source.name}_${b.col}_${b.row}_${b.index}`;

/** The part of a span that lies in one block: `length` pixels starting at `start` within it. */
export interface Piece {
	block: BlockId;
	start: number;
	length: number;
}

/** Cuts spans at block and tile edges, and wraps them around the antimeridian. */
export function pieces(source: Source, list: Span[]): Piece[] {
	const { tilePixels, block, columns } = source;
	const across = Math.ceil(tilePixels / block);
	const out: Piece[] = [];
	for (const { y, from, to } of list) {
		const row = Math.floor(y / tilePixels);
		const inTileY = y - row * tilePixels;
		let x = from;
		while (x <= to) {
			const wrapped = ((x % columns) + columns) % columns;
			const col = Math.floor(wrapped / tilePixels);
			const inTileX = wrapped - col * tilePixels;
			const blockX = Math.floor(inTileX / block);
			const blockEnd = Math.min((blockX + 1) * block, tilePixels);
			const length = Math.min(to - x + 1, blockEnd - inTileX);
			out.push({
				block: { source, col, row, index: Math.floor(inTileY / block) * across + blockX },
				start: (inTileY % block) * block + (inTileX - blockX * block),
				length,
			});
			x += length;
		}
	}
	return out;
}
