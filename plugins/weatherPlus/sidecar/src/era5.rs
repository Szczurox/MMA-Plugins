//! ERA5 total cloud cover (0.25 degree grid, 1940 on) from Google's public ARCO-ERA5 Zarr store.
//!
//! Each hour is one chunk file holding the whole globe (about 2 MB), split into 8 blocks of about
//! 91 rows of latitude. A run fetches only the blocks that hold a wanted value, about 200 KB each,
//! and reads each (hour, block) once however many rows want it. On disk a block is kept cut down to
//! what is used, one byte of whole percent per cell, compressed again, so that a later batch wanting
//! the same hour and latitudes does not download it again.

use crate::blosc::{self, Layout, u32_at};
use crate::cache::Cache;
use crate::http;
use crate::model::Row;
use crate::time::days_from_civil;
use rayon::prelude::*;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;

const STORE: &str =
    "https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3/total_cloud_cover";

/// Rows run from 90 N southwards, columns from 0 E eastwards.
const NY: usize = 721;
const NX: usize = 1440;
const CHUNK_BYTES: usize = NY * NX * 4;
/// Blosc flags: LZ4 after a byte shuffle, blocks split into one stream per byte.
const FLAGS: u8 = 0x21;

/// Blocks kept on disk, oldest dropped first.
pub const CACHE_MAX_BYTES: u64 = 64 * 1024 * 1024;
pub const CACHE_PREFIX: &str = "era5_";

/// A cell without a value, in a block cut down to percent.
const NO_VALUE: u8 = 255;

/// One value: the hour (since 1900, which also names the chunk file) and the element inside it.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
pub struct Era5Key {
    pub hour: i64,
    pub element: usize,
}

/// Where the row's value is: the nearest grid cell at `hour_abs` (hours since 1970).
pub fn key(row: &Row, hour_abs: i64) -> Result<Era5Key, String> {
    if hour_abs < days_from_civil(1940, 1, 1) * 24 {
        return Err("before 1940".into());
    }
    let i = (((90.0 - row.lat) / 0.25).round() as usize).min(NY - 1);
    let j = (row.lng.rem_euclid(360.0) / 0.25).round() as usize % NX;
    Ok(Era5Key { hour: hour_abs - days_from_civil(1900, 1, 1) * 24, element: i * NX + j })
}

fn url(hour: i64) -> String {
    format!("{STORE}/{hour}.0.0")
}

/// A block as stored in the file to its element bytes. A full block holds four streams, one per
/// byte of the elements; the chunk's last, shorter block holds one. Each stream is a 4-byte length
/// and LZ4 data, or the bytes themselves when they did not shrink.
fn unpack(stored: &[u8], len: usize, streams: usize) -> Result<Vec<u8>, String> {
    let size = len / streams;
    let mut shuffled = vec![0u8; len];
    let mut at = 0;
    for out in shuffled.chunks_mut(size) {
        let n = stored.get(at..at + 4).map(|b| u32_at(b, 0)).ok_or("short block")?;
        let data = stored.get(at + 4..at + 4 + n).ok_or("truncated block")?;
        at += 4 + n;
        if n == out.len() {
            out.copy_from_slice(data);
        } else {
            let written = lz4_flex::block::decompress_into(data, out).map_err(|e| format!("lz4: {e}"))?;
            if written != out.len() {
                return Err(format!("stream is {written} bytes, expected {}", out.len()));
            }
        }
    }
    if at != stored.len() {
        return Err("unexpected bytes after the block".into());
    }
    // Undo the byte shuffle: all first bytes, then all second bytes, and so on.
    let elements = len / 4;
    let mut out = vec![0u8; len];
    for (e, element) in out.chunks_exact_mut(4).enumerate() {
        for (b, byte) in element.iter_mut().enumerate() {
            *byte = shuffled[b * elements + e];
        }
    }
    Ok(out)
}

/// Element bytes (cloud cover as a fraction, f32) to one byte of whole percent per element.
fn to_percent(elements: &[u8]) -> Vec<u8> {
    elements
        .chunks_exact(4)
        .map(|b| {
            let v = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            // Packing leaves values a hair outside 0..1.
            if (-0.001..=1.001).contains(&v) { (v * 100.0).round().clamp(0.0, 100.0) as u8 } else { NO_VALUE }
        })
        .collect()
}

fn read_cached(cache: &Cache, name: &str, cells: usize) -> Option<Vec<u8>> {
    let file = cache.open(name)?;
    let mut tile = Vec::with_capacity(cells);
    let read = zstd::stream::read::Decoder::new(file).and_then(|d| d.take(cells as u64 + 1).read_to_end(&mut tile));
    if read.is_ok() && tile.len() == cells {
        return Some(tile);
    }
    eprintln!("lookup: dropping bad cached block {name}");
    cache.remove(name);
    None
}

/// The block's cells in percent, from the disk cache or the store. The cache name carries the file's
/// version, so an hour that is rewritten (preliminary data replaced by final) is fetched again.
fn load_block(
    agent: &ureq::Agent,
    stats: &http::Stats,
    cache: &Cache,
    hour: i64,
    layout: &Layout,
    b: usize,
) -> Result<Vec<u8>, String> {
    let len = layout.block_len(b);
    let name = format!("{CACHE_PREFIX}{hour}_{b}_{}", layout.version);
    if let Some(tile) = read_cached(cache, &name, len / 4) {
        return Ok(tile);
    }
    let url = url(hour);
    let stored = blosc::fetch(agent, stats, &url, layout, b)?;
    // Blosc splits every full block into one stream per element byte, but not a shorter last one.
    let streams = if len == layout.block_size { 4 } else { 1 };
    let tile = to_percent(&unpack(&stored, len, streams).map_err(|e| format!("{url}: {e}"))?);
    // Keeping a copy is best effort: the block is already in hand.
    let saved = zstd::stream::encode_all(&tile[..], 9)
        .map_err(|e| e.to_string())
        .and_then(|packed| cache.put(&name, |out| out.write_all(&packed), |_| Ok::<(), String>(())));
    if let Err(e) = saved {
        eprintln!("lookup: could not cache {name}: {e}");
    }
    Ok(tile)
}

/// Read every distinct key, fetching each hour's table and each wanted block once. Returns the
/// values (cloud cover in percent, NaN when the cell has none) and the number of blocks used.
pub fn read_keys(
    pool: &rayon::ThreadPool,
    agent: &ureq::Agent,
    stats: &Arc<http::Stats>,
    cache: &Cache,
    mut keys: Vec<Era5Key>,
) -> (HashMap<Era5Key, Result<f32, String>>, usize) {
    keys.sort();
    keys.dedup();
    let mut hours: Vec<i64> = keys.iter().map(|k| k.hour).collect();
    hours.dedup();
    // An hour that is not published yet has no file, so its rows fail and can be tried again.
    let layouts: HashMap<i64, Result<Layout, String>> = pool.install(|| {
        hours.par_iter().map(|&h| (h, blosc::open(agent, stats, &url(h), FLAGS, CHUNK_BYTES))).collect()
    });

    let mut groups: HashMap<(i64, usize), Vec<Era5Key>> = HashMap::new();
    let mut values = HashMap::with_capacity(keys.len());
    for k in keys {
        match &layouts[&k.hour] {
            Ok(l) => groups.entry((k.hour, k.element * 4 / l.block_size)).or_default().push(k),
            Err(e) => {
                values.insert(k, Err(e.clone()));
            }
        }
    }
    let blocks = groups.len();
    let read: Vec<(Era5Key, Result<f32, String>)> = pool.install(|| {
        groups
            .into_par_iter()
            .flat_map_iter(|((hour, b), keys)| {
                let layout = layouts[&hour].as_ref().ok().expect("grouped only with a layout");
                let tile = load_block(agent, stats, cache, hour, layout, b);
                let first = b * layout.block_size / 4;
                keys.into_iter().map(move |k| {
                    let v = match &tile {
                        Ok(cells) => Ok(match cells[k.element - first] {
                            NO_VALUE => f32::NAN,
                            percent => percent as f32,
                        }),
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

    fn at(lat: f64, lng: f64, t: f64) -> Result<Era5Key, String> {
        key(&Row::at(lat, lng, t), (t / 3600.0).floor() as i64)
    }

    #[test]
    fn rows_run_south_from_the_north_pole_and_columns_east_from_greenwich() {
        let t = ts(2020, 1, 1, 0);
        let cell = |lat, lng| {
            let e = at(lat, lng, t).unwrap().element;
            (e / NX, e % NX)
        };
        assert_eq!(cell(90.0, 0.0), (0, 0));
        assert_eq!(cell(-90.0, 0.25), (720, 1));
        assert_eq!(cell(0.0, -0.25), (360, 1439), "just west of Greenwich is the last column");
        assert_eq!(cell(51.5, 180.0), (154, 720));
        assert_eq!(cell(51.5, -180.0), (154, 720));
        assert_eq!(cell(0.0, 359.9).1, 0, "rounding up past the last column wraps");
    }

    #[test]
    fn hours_count_from_1900_and_nothing_is_older_than_1940() {
        assert_eq!(at(0.0, 0.0, ts(1940, 1, 1, 0)).unwrap().hour, (days_from_civil(1940, 1, 1) - days_from_civil(1900, 1, 1)) * 24);
        assert_eq!(at(0.0, 0.0, ts(2020, 1, 1, 7)).unwrap().hour % 24, 7);
        assert!(at(0.0, 0.0, ts(1939, 12, 31, 23)).is_err());
    }

    /// Packs elements the way Blosc does: byte shuffle, then one length-prefixed stream per part.
    fn pack(elements: &[u8], streams: usize) -> Vec<u8> {
        let n = elements.len() / 4;
        let mut shuffled = vec![0u8; elements.len()];
        for e in 0..n {
            for b in 0..4 {
                shuffled[b * n + e] = elements[e * 4 + b];
            }
        }
        let mut out = Vec::new();
        for part in shuffled.chunks(elements.len() / streams) {
            let packed = lz4_flex::block::compress(part);
            // A stream that does not shrink is stored as it is.
            let data = if packed.len() < part.len() { &packed[..] } else { part };
            out.extend((data.len() as u32).to_le_bytes());
            out.extend(data);
        }
        out
    }

    #[test]
    fn split_and_whole_blocks_unpack() {
        let elements: Vec<u8> = (0..512u32).flat_map(|v| ((v % 7) as f32 / 7.0).to_le_bytes()).collect();
        for streams in [4, 1] {
            let stored = pack(&elements, streams);
            assert_eq!(unpack(&stored, elements.len(), streams).unwrap(), elements, "{streams} streams");
            assert!(unpack(&stored[..stored.len() - 1], elements.len(), streams).is_err());
        }
        assert!(unpack(&pack(&elements, 4), elements.len(), 1).is_err(), "the wrong stream count");
    }

    #[test]
    fn fractions_become_whole_percent_and_missing_cells_stay_missing() {
        let bytes: Vec<u8> = [0.0f32, 1.0, 0.374, -0.0001, 1.0001, f32::NAN, 9999.0].iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(to_percent(&bytes), vec![0, 100, 37, 0, 100, NO_VALUE, NO_VALUE]);
    }

    #[test]
    fn a_cached_block_is_read_back_and_a_damaged_one_is_dropped() {
        let dir = std::env::temp_dir().join(format!("mma-weather-era5-test-{}", std::process::id()));
        let cache = Cache::new(&dir);
        let tile: Vec<u8> = (0..1000).map(|v| (v % 101) as u8).collect();
        let packed = zstd::stream::encode_all(&tile[..], 9).unwrap();
        cache.put("era5_a", |out| out.write_all(&packed), |_| Ok::<(), String>(())).unwrap();
        assert_eq!(read_cached(&cache, "era5_a", 1000), Some(tile));
        assert_eq!(read_cached(&cache, "era5_a", 999), None, "the wrong size");
        assert!(cache.open("era5_a").is_none(), "and it is removed");
        let _ = std::fs::remove_dir_all(dir);
    }
}
