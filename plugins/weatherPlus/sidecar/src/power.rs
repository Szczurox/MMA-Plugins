//! NASA POWER's copy of CERES SYN1deg hourly cloud amount (satellite-based, 1 degree grid, 2001
//! on), read from the public Zarr store without downloading whole chunks.
//!
//! A chunk file covers 96000 hours of a 4 x 4 degree area and is a Blosc frame: a 16-byte header, a
//! table of block offsets, then independently compressed blocks (zstd after a bit shuffle) of
//! 128 KiB, about 85 days each. A run fetches the header and table of each chunk it needs, then
//! only the blocks that hold a wanted hour. Compressed blocks are kept on disk up to a size cap.

use crate::cache::Cache;
use crate::http;
use crate::model::Row;
use crate::time::days_from_civil;
use rayon::prelude::*;
use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;

const STORE: &str =
    "https://nasa-power.s3.us-west-2.amazonaws.com/syn1deg/temporal/power_syn1deg_hourly_temporal_utc.zarr/CLOUD_AMT";

const NLAT: i64 = 180;
const NLON: i64 = 360;
/// Zarr chunk shape: [hours, lat, lon].
const CHUNK_HOURS: i64 = 96_000;
const CHUNK_SIDE: i64 = 4;
const CHUNK_BYTES: usize = (CHUNK_HOURS * CHUNK_SIDE * CHUNK_SIDE) as usize * 4;
/// The store's "fixedscaleoffset" filter: stored = round((value - OFFSET) * SCALE), as f32.
const OFFSET: f32 = 1000.0;
const SCALE: f32 = 100.0;

/// Blocks kept on disk, oldest dropped first.
pub const CACHE_MAX_BYTES: u64 = 256 * 1024 * 1024;
pub const CACHE_PREFIX: &str = "syn1deg_";

/// Hour 0 of the store's time axis (2000-12-31 00:00 UTC), in hours since 1970.
fn epoch_hour() -> i64 {
    days_from_civil(2000, 12, 31) * 24
}

/// A chunk file, as its [time, lat, lon] chunk numbers.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct Chunk(pub i64, pub i64, pub i64);

/// One value: the chunk file and the element's index inside it.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct PowerKey {
    pub chunk: Chunk,
    pub element: usize,
}

/// Where the row's value is, or `None` when the time is before the data starts. The grid cells are
/// whole degrees (centres at half degrees); the observations cover sea too, so there is no land snap.
pub fn key(row: &Row, hour_abs: i64) -> Option<PowerKey> {
    let t = hour_abs - epoch_hour();
    if t < 24 {
        // The data starts on 2001-01-01; the first day of the axis has none.
        return None;
    }
    let i = ((row.lat + 90.0).floor() as i64).clamp(0, NLAT - 1);
    let j = ((row.lng + 180.0).floor() as i64).rem_euclid(NLON);
    let chunk = Chunk(t / CHUNK_HOURS, i / CHUNK_SIDE, j / CHUNK_SIDE);
    let element = ((t % CHUNK_HOURS) * CHUNK_SIDE * CHUNK_SIDE + (i % CHUNK_SIDE) * CHUNK_SIDE + j % CHUNK_SIDE) as usize;
    Some(PowerKey { chunk, element })
}

fn url(c: Chunk) -> String {
    format!("{STORE}/{}.{}.{}", c.0, c.1, c.2)
}

/// A chunk's block layout, and the version of the file it was read from.
struct Layout {
    block_size: usize,
    compressed_len: usize,
    starts: Vec<usize>,
    version: String,
}

impl Layout {
    /// Byte range of block `b` in the file. Offsets need not be in block order.
    fn range(&self, b: usize) -> Result<(usize, usize), String> {
        let from = *self.starts.get(b).ok_or("block out of range")?;
        let to = self.starts.iter().copied().filter(|&s| s > from).min().unwrap_or(self.compressed_len);
        if to <= from + 4 || to > self.compressed_len {
            return Err(format!("bad block offsets {from}..{to}"));
        }
        Ok((from, to))
    }

    fn block_len(&self, b: usize) -> usize {
        (CHUNK_BYTES - b * self.block_size).min(self.block_size)
    }
}

fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize
}

/// Parse the Blosc header (16 bytes). Anything but the one layout this reads is refused, so a
/// change in how the store is written fails loudly instead of giving wrong values.
fn parse_header(h: &[u8]) -> Result<(usize, usize), String> {
    if h.len() < 16 {
        return Err("short header".into());
    }
    let (version, flags, type_size) = (h[0], h[2], h[3]);
    let (n_bytes, block_size, compressed_len) = (u32_at(h, 4), u32_at(h, 8), u32_at(h, 12));
    // flags: 0x01 byte shuffle, 0x02 stored raw, 0x04 bit shuffle, 0x10 blocks not split,
    // top three bits: codec (4 = zstd).
    let expected_flags = flags >> 5 == 4 && flags & 0x1f == 0x14;
    if version != 2 || !expected_flags || type_size != 4 || n_bytes != CHUNK_BYTES {
        return Err(format!("unsupported chunk layout (version {version}, flags {flags:#x}, type {type_size}, {n_bytes} bytes)"));
    }
    if block_size == 0 || block_size % 32 != 0 {
        return Err(format!("unsupported block size {block_size}"));
    }
    Ok((block_size, compressed_len))
}

fn open_layout(agent: &ureq::Agent, stats: &http::Stats, c: Chunk) -> Result<Layout, String> {
    let url = url(c);
    // 16 bytes of header plus the offset table; 1 KiB covers up to 252 blocks.
    let (head, version) = http::get_range(agent, &url, 0, 1024, stats)?;
    let (block_size, compressed_len) = parse_header(&head).map_err(|e| format!("{url}: {e}"))?;
    let blocks = CHUNK_BYTES.div_ceil(block_size);
    if head.len() < 16 + 4 * blocks {
        return Err(format!("{url}: offset table does not fit"));
    }
    let starts = (0..blocks).map(|b| u32_at(&head, 16 + 4 * b)).collect();
    Ok(Layout { block_size, compressed_len, starts, version })
}

/// Undo Blosc's bit shuffle for 4-byte elements: the input holds 32 bit planes (byte 0 bit 0
/// first), each with one bit per element. The element count must be a multiple of 8.
fn bit_unshuffle(input: &[u8]) -> Vec<u8> {
    let elements = input.len() / 4;
    let plane = elements / 8;
    let mut out = vec![0u8; input.len()];
    for byte in 0..4 {
        for bit in 0..8 {
            let row = &input[(byte * 8 + bit) * plane..][..plane];
            for (k, &packed) in row.iter().enumerate() {
                if packed == 0 {
                    continue;
                }
                for e in 0..8 {
                    out[(k * 8 + e) * 4 + byte] |= ((packed >> e) & 1) << bit;
                }
            }
        }
    }
    out
}

/// A compressed block as stored in the file (4-byte length, then the data) to its element bytes.
fn decode_block(stored: &[u8], len: usize) -> Result<Vec<u8>, String> {
    if stored.len() < 4 {
        return Err("short block".into());
    }
    let n = u32_at(stored, 0);
    let data = stored.get(4..4 + n).ok_or("truncated block")?;
    // Blosc keeps a block that did not shrink as it is (still shuffled).
    let raw = if n == len {
        data.to_vec()
    } else {
        let mut raw = Vec::with_capacity(len);
        zstd::stream::read::Decoder::new(data)
            .and_then(|d| d.take(len as u64 + 1).read_to_end(&mut raw))
            .map_err(|e| format!("zstd: {e}"))?;
        raw
    };
    if raw.len() != len {
        return Err(format!("block is {} bytes, expected {len}", raw.len()));
    }
    Ok(bit_unshuffle(&raw))
}

/// A stored element to cloud cover, NaN when missing or not a percentage.
fn value(block: &[u8], at: usize) -> f32 {
    let stored = f32::from_le_bytes([block[at], block[at + 1], block[at + 2], block[at + 3]]);
    let v = stored / SCALE + OFFSET;
    if (-0.01..=100.01).contains(&v) { v.clamp(0.0, 100.0) } else { f32::NAN }
}

/// The block's decoded bytes, from the disk cache or the store. The cache name carries the file's
/// version, so a rewritten chunk (the newest one grows every month) is never read from old blocks.
fn load_block(
    agent: &ureq::Agent,
    stats: &http::Stats,
    cache: &Cache,
    c: Chunk,
    layout: &Layout,
    b: usize,
) -> Result<Vec<u8>, String> {
    let len = layout.block_len(b);
    let name = format!("{CACHE_PREFIX}{}.{}.{}_{b}_{}", c.0, c.1, c.2, layout.version);
    if let Some(mut file) = cache.open(&name) {
        let mut stored = Vec::new();
        match file.read_to_end(&mut stored).map_err(|e| e.to_string()).and_then(|_| decode_block(&stored, len)) {
            Ok(v) => return Ok(v),
            Err(e) => {
                eprintln!("lookup: dropping bad cached block {name}: {e}");
                cache.remove(&name);
            }
        }
    }
    let url = url(c);
    let (from, to) = layout.range(b).map_err(|e| format!("{url}: {e}"))?;
    let (stored, version) = http::get_range(agent, &url, from, to - from, stats)?;
    if version != layout.version {
        return Err(format!("{url}: changed while being read"));
    }
    let decoded = decode_block(&stored, len).map_err(|e| format!("{url}: {e}"))?;
    // Keeping a copy is best effort: the block is already decoded and in hand.
    if let Err(e) = cache.put(&name, |out| std::io::Write::write_all(out, &stored), |_| Ok::<(), String>(())) {
        eprintln!("lookup: could not cache {name}: {e}");
    }
    Ok(decoded)
}

/// Read every distinct key. Returns the values and the number of blocks used.
pub fn read_keys(
    pool: &rayon::ThreadPool,
    agent: &ureq::Agent,
    stats: &Arc<http::Stats>,
    cache: &Cache,
    mut keys: Vec<PowerKey>,
) -> (HashMap<PowerKey, Result<f32, String>>, usize) {
    keys.sort();
    keys.dedup();
    let mut chunks: Vec<Chunk> = keys.iter().map(|k| k.chunk).collect();
    chunks.dedup();
    let layouts: HashMap<Chunk, Result<Layout, String>> =
        pool.install(|| chunks.par_iter().map(|&c| (c, open_layout(agent, stats, c))).collect());

    // Keys by the block that holds them, so each block is loaded and unpacked once.
    let mut groups: HashMap<(Chunk, usize), Vec<PowerKey>> = HashMap::new();
    let mut values = HashMap::with_capacity(keys.len());
    for k in keys {
        match &layouts[&k.chunk] {
            Ok(l) => groups.entry((k.chunk, k.element * 4 / l.block_size)).or_default().push(k),
            Err(e) => {
                values.insert(k, Err(e.clone()));
            }
        }
    }
    let blocks = groups.len();
    let read: Vec<(PowerKey, Result<f32, String>)> = pool.install(|| {
        groups
            .into_par_iter()
            .flat_map_iter(|((c, b), keys)| {
                let layout = layouts[&c].as_ref().ok().expect("grouped only with a layout");
                let block = load_block(agent, stats, cache, c, layout, b);
                keys.into_iter().map(move |k| {
                    let v = match &block {
                        Ok(bytes) => Ok(value(bytes, k.element * 4 - b * layout.block_size)),
                        Err(e) => Err(e.clone()),
                    };
                    (k, v)
                })
            })
            .collect()
    });
    values.extend(read);
    (values, blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::ts;

    fn at(lat: f64, lng: f64, t: f64) -> Option<PowerKey> {
        key(&Row::at(lat, lng, t), (t / 3600.0).floor() as i64)
    }

    #[test]
    fn data_starts_in_2001() {
        assert!(at(0.0, 0.0, ts(2000, 12, 31, 23)).is_none());
        let k = at(-89.5, -179.5, ts(2001, 1, 1, 0)).unwrap();
        assert_eq!(k, PowerKey { chunk: Chunk(0, 0, 0), element: 24 * 16 });
    }

    #[test]
    fn a_point_lands_in_its_whole_degree_cell() {
        // 21.5 S is row 68 (chunk 17, row 0 in it); 121.5 E is column 301 (chunk 75, column 1).
        let t = ts(2001, 1, 1, 0);
        let k = at(-21.7, 121.2, t).unwrap();
        assert_eq!(k.chunk, Chunk(0, 17, 75));
        assert_eq!(k.element, 24 * 16 + 1);
    }

    #[test]
    fn the_poles_and_the_antimeridian_stay_on_the_grid() {
        let t = ts(2020, 1, 1, 0);
        assert_eq!(at(90.0, 0.0, t).unwrap().chunk.1, 44);
        assert_eq!(at(0.0, 180.0, t).unwrap().chunk.2, 0);
        assert_eq!(at(0.0, -180.0, t).unwrap().chunk.2, 0);
        assert_eq!(at(0.0, 179.9, t).unwrap().chunk.2, 89);
    }

    #[test]
    fn bit_unshuffle_restores_elements() {
        // Shuffle a known pattern the way Blosc does, then undo it.
        let original: Vec<u8> = (0..64u32).flat_map(|v| (v.wrapping_mul(2_654_435_761)).to_le_bytes()).collect();
        let plane = original.len() / 4 / 8;
        let mut shuffled = vec![0u8; original.len()];
        for element in 0..original.len() / 4 {
            for byte in 0..4 {
                for bit in 0..8 {
                    let set = (original[element * 4 + byte] >> bit) & 1;
                    shuffled[(byte * 8 + bit) * plane + element / 8] |= set << (element % 8);
                }
            }
        }
        assert_eq!(bit_unshuffle(&shuffled), original);
    }

    #[test]
    fn stored_values_are_unscaled_and_missing_ones_are_nan() {
        let bytes = |v: f32| ((v - OFFSET) * SCALE).round().to_le_bytes();
        assert!((value(&bytes(37.25), 0) - 37.25).abs() < 0.01);
        assert_eq!(value(&bytes(0.0), 0), 0.0);
        assert_eq!(value(&bytes(100.0), 0), 100.0);
        assert!(value(&f32::NAN.to_le_bytes(), 0).is_nan());
        assert!(value(&bytes(-999.0), 0).is_nan());
    }

    #[test]
    fn an_unexpected_layout_is_refused() {
        let mut h = [0u8; 16];
        h[0] = 2;
        h[2] = 0x94;
        h[3] = 4;
        h[4..8].copy_from_slice(&(CHUNK_BYTES as u32).to_le_bytes());
        h[8..12].copy_from_slice(&131_072u32.to_le_bytes());
        h[12..16].copy_from_slice(&1000u32.to_le_bytes());
        assert_eq!(parse_header(&h), Ok((131_072, 1000)));
        h[2] = 0x91; // byte shuffle instead of bit shuffle
        assert!(parse_header(&h).is_err());
        assert!(parse_header(&h[..8]).is_err());
    }

    #[test]
    fn block_ranges_do_not_assume_file_order() {
        let l = Layout { block_size: 131_072, compressed_len: 500, starts: vec![300, 100, 200], version: String::new() };
        assert_eq!(l.range(0), Ok((300, 500)));
        assert_eq!(l.range(1), Ok((100, 200)));
        assert!(l.range(3).is_err());
    }
}
