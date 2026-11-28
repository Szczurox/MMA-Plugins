//! Land masks: small static elevation grids (-999 marks sea). They never change, so each is fetched
//! in one GET and kept on disk; later batches load it in about 0.1 s.

use crate::cache::Cache;
use crate::http;
use omfiles::reader::OmFileReader;
use omfiles::traits::OmArrayVariable;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, OnceLock};

/// Where masks are cached: `<data_dir>/weatherPlus-cache` when the host gives a data dir, else
/// `mma-weather-plus` in the system temp folder.
static CACHE: OnceLock<Cache> = OnceLock::new();

pub fn set_cache_dir(data_dir: &str) {
    let _ = CACHE.set(Cache::new(Path::new(data_dir).join("weatherPlus-cache")));
}

/// The sidecar's cache folder (land mask and satellite blocks).
pub fn cache() -> &'static Cache {
    CACHE.get_or_init(|| Cache::new(std::env::temp_dir().join("mma-weather-plus")))
}

pub fn is_sea(elevation: f32) -> bool {
    elevation.is_nan() || elevation <= -999.0
}

/// The cache key for a mask: its URL without the scheme (the cache flattens it to a file name).
fn key(url: &str) -> String {
    url.trim_start_matches("https://").to_string()
}

/// The whole elevation grid from `url`, whose array must have dimensions `dims`.
pub fn load_elevation(
    agent: &ureq::Agent,
    stats: &Arc<http::Stats>,
    url: &str,
    dims: &[u64],
) -> Result<Vec<f32>, String> {
    let cache = cache();
    let key = key(url);
    if let Some(mut file) = cache.open(&key) {
        let mut bytes = Vec::new();
        match file.read_to_end(&mut bytes).map_err(|e| e.to_string()).and_then(|_| decode(bytes, dims)) {
            Ok(v) => return Ok(v),
            Err(e) => {
                eprintln!("lookup: dropping bad cached {}: {e}", cache.path(&key).display());
                cache.remove(&key);
            }
        }
    }
    let t0 = std::time::Instant::now();
    let backend = http::MemBackend::download(agent, url, stats)?;
    eprintln!("lookup: downloaded {url} in {:.1}s", t0.elapsed().as_secs_f64());
    let decoded = decode(backend.0.clone(), dims)?;
    // Keeping a copy is best effort: the mask is already decoded and in hand.
    if let Err(e) = cache.put(&key, |out| out.write_all(&backend.0), |_| Ok::<(), String>(())) {
        eprintln!("lookup: could not cache {url}: {e}");
    }
    Ok(decoded)
}

fn decode(bytes: Vec<u8>, dims: &[u64]) -> Result<Vec<f32>, String> {
    let reader = OmFileReader::new(Arc::new(http::MemBackend(bytes))).map_err(|e| e.to_string())?;
    let arr = reader.expect_array().map_err(|e| e.to_string())?;
    if arr.get_dimensions() != dims {
        return Err(format!("unexpected elevation dims {:?}", arr.get_dimensions()));
    }
    let ranges: Vec<std::ops::Range<u64>> = dims.iter().map(|&d| 0..d).collect();
    let data = arr.read::<f32>(&ranges).map_err(|e| e.to_string())?;
    Ok(data.iter().copied().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sea_is_minus_999_or_missing() {
        assert!(is_sea(-999.0));
        assert!(is_sea(f32::NAN));
        assert!(!is_sea(0.0));
        assert!(!is_sea(-50.0), "below sea level is still land");
    }

    #[test]
    fn cache_names_are_flat_and_distinct_per_url() {
        let c = Cache::new("cache");
        let a = c.path(&key("https://openmeteo.s3.amazonaws.com/data/copernicus_era5/static/HSURF.om"));
        let b = c.path(&key("https://openmeteo.s3.amazonaws.com/data/ecmwf_ifs/static/HSURF.om"));
        assert_ne!(a, b);
        let name = a.file_name().unwrap().to_string_lossy().to_string();
        assert!(!name.contains('/') && !name.contains(':'), "{name}");
        // The same names the hand-rolled cache used, so masks already on disk stay valid.
        assert_eq!(name, "openmeteo.s3.amazonaws.com_data_copernicus_era5_static_HSURF.om");
    }

    #[test]
    fn a_corrupt_mask_is_rejected_not_trusted() {
        assert!(decode(vec![1, 2, 3, 4], &[1, 4]).is_err());
        assert!(decode(Vec::new(), &[1, 4]).is_err());
    }
}
