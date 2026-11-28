//! `lookup`: read cloud cover for a batch of (lat, lng, time) rows from two public archives.
//!
//! Per row:
//!   * first the satellite-based CERES cloud amount from NASA POWER (`power`, 1 degree, 2001 on);
//!   * ERA5 from Open-Meteo (`era5`, 0.25 degree, 1940 on) when that has no value: earlier times,
//!     the latest months (the satellite data runs about three months behind) and failed reads.
//!
//! Both are read with range requests.

use crate::model::{Key, Row};
use crate::power::{self, PowerKey};
use crate::reader::read_keys;
use crate::statics::{cache, load_elevation, set_cache_dir};
use crate::{BASE, era5, http};
use omfiles::reader::OmFileReader;
use omfiles::traits::OmArrayVariable;
use std::io::Write;
use std::sync::Arc;

/// A valid row: its index, its hour since 1970 and its satellite key (none before 2001).
struct Located {
    n: usize,
    hour: i64,
    satellite: Option<PowerKey>,
}

fn locate(n: usize, row: &Row) -> Result<Located, String> {
    if !(row.lat.is_finite() && row.lng.is_finite() && row.t.is_finite()) {
        return Err("not a number".into());
    }
    if !(-90.0..=90.0).contains(&row.lat) || !(-180.0..=180.0).contains(&row.lng) {
        return Err("coordinates out of range".into());
    }
    let hour = (row.t / 3600.0).floor() as i64;
    Ok(Located { n, hour, satellite: power::key(row, hour) })
}

fn emit(out: &mut impl Write, v: serde_json::Value) {
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

/// Print the dimensions of a remote file (a full URL, or a name under the ERA5 base).
pub fn inspect(file: &str) {
    let stats = Arc::new(http::Stats::default());
    let agent = http::agent(4);
    let url = if file.starts_with("http") { file.to_string() } else { format!("{BASE}/{file}") };
    let backend = http::HttpBackend::open(agent, url, stats).expect("open");
    let reader = OmFileReader::new(Arc::new(backend)).expect("om reader");
    let arr = reader.expect_array().expect("array");
    println!("{file}: dims {:?} chunks {:?}", arr.get_dimensions(), arr.get_chunk_dimensions());
}

pub fn run(input: Option<&str>, threads: usize, data_dir: Option<&str>) {
    if let Some(dir) = data_dir {
        set_cache_dir(dir);
    }
    let mut out = std::io::stdout().lock();
    eprintln!("lookup: input {:?}, {threads} threads", input);
    let text = match input {
        Some(path) => std::fs::read_to_string(path).map_err(|e| e.to_string()),
        None => {
            let mut s = String::new();
            std::io::Read::read_to_string(&mut std::io::stdin(), &mut s).map(|_| s).map_err(|e| e.to_string())
        }
    };
    let rows: Vec<Row> = match text.and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string())) {
        Ok(r) => r,
        Err(e) => {
            emit(&mut out, serde_json::json!({ "fatal": format!("bad input: {e}") }));
            std::process::exit(2);
        }
    };
    process(&rows, threads, out);
}

/// Resolve every row and write one JSON line per row, then a `done` line, to `out`.
fn process(rows: &[Row], threads: usize, mut out: impl Write) {
    let started = std::time::Instant::now();
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads.max(1)).build().unwrap();
    let stats = Arc::new(http::Stats::default());
    let agent = http::agent(threads);

    // Locate every row; bad rows are reported straight away.
    let mut located: Vec<Located> = Vec::with_capacity(rows.len());
    for (n, row) in rows.iter().enumerate() {
        match locate(n, row) {
            Ok(l) => located.push(l),
            Err(e) => emit(&mut out, serde_json::json!({ "id": row.id, "error": e })),
        }
    }

    let wanted: Vec<PowerKey> = located.iter().filter_map(|l| l.satellite).collect();
    let (satellite, blocks) = if wanted.is_empty() {
        Default::default()
    } else {
        let read = power::read_keys(&pool, &agent, &stats, cache(), wanted);
        cache().prune(power::CACHE_PREFIX, power::CACHE_MAX_BYTES);
        read
    };
    eprintln!("lookup: satellite values from {blocks} blocks done at {:.1}s", started.elapsed().as_secs_f64());
    if let Some(e) = satellite.values().find_map(|v| v.as_ref().err()) {
        emit(&mut out, serde_json::json!({ "warn": format!("satellite data failed for some rows, using ERA5: {e}") }));
    }

    let satellite_value =
        |l: &Located| l.satellite.and_then(|k| satellite[&k].as_ref().ok().copied()).filter(|v| v.is_finite());

    // Everything the satellite data did not answer goes to ERA5. Its land mask is only needed then.
    let rest: Vec<&Located> = located.iter().filter(|l| satellite_value(l).is_none()).collect();
    let elevation = if rest.is_empty() {
        None
    } else {
        match load_elevation(&agent, &stats, era5::ELEVATION, &[era5::NY as u64, era5::NX as u64]) {
            Ok(e) => Some(e),
            Err(e) => {
                emit(&mut out, serde_json::json!({ "warn": format!("no ERA5 land mask, using nearest cell: {e}") }));
                None
            }
        }
    };
    let backup: std::collections::HashMap<usize, Result<Key, String>> =
        rest.iter().map(|l| (l.n, era5::key(&rows[l.n], l.hour, elevation.as_deref()))).collect();
    let (values, reads) =
        read_keys(&pool, &agent, &stats, backup.values().filter_map(|k| k.as_ref().ok().copied()).collect());
    eprintln!("lookup: {reads} ERA5 reads done at {:.1}s", started.elapsed().as_secs_f64());

    for l in &located {
        let id = &rows[l.n].id;
        let value = match satellite_value(l) {
            Some(v) => Ok(v),
            None => match &backup[&l.n] {
                Ok(k) => values[k].clone(),
                Err(e) => Err(e.clone()),
            },
        };
        match value {
            Ok(v) if v.is_finite() => {
                emit(&mut out, serde_json::json!({ "id": id, "cloudCover": (v as f64 * 10.0).round() / 10.0 }))
            }
            Ok(_) => emit(&mut out, serde_json::json!({ "id": id, "error": "no data" })),
            Err(e) => emit(&mut out, serde_json::json!({ "id": id, "error": e })),
        }
    }
    emit(
        &mut out,
        serde_json::json!({ "done": true, "rows": rows.len(), "blocks": blocks, "era5": rest.len(),
            "requests": stats.requests.load(std::sync::atomic::Ordering::Relaxed),
            "bytes": stats.bytes.load(std::sync::atomic::Ordering::Relaxed) }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::ts;

    fn at(lat: f64, lng: f64, t: f64) -> Result<Located, String> {
        locate(0, &Row::at(lat, lng, t))
    }

    #[test]
    fn rows_before_2001_have_no_satellite_value() {
        assert!(at(52.5, 13.4, ts(2000, 12, 31, 23)).ok().unwrap().satellite.is_none());
        assert!(at(52.5, 13.4, ts(2001, 1, 1, 0)).ok().unwrap().satellite.is_some());
    }

    #[test]
    fn times_are_floored_to_the_utc_hour() {
        let a = at(0.0, 0.0, ts(2020, 1, 1, 5) + 3599.0).ok().unwrap();
        let b = at(0.0, 0.0, ts(2020, 1, 1, 5)).ok().unwrap();
        let c = at(0.0, 0.0, ts(2020, 1, 1, 6)).ok().unwrap();
        assert!(a.hour == b.hour && a.satellite == b.satellite);
        assert!(a.hour != c.hour && a.satellite != c.satellite);
    }

    #[test]
    fn bad_rows_are_rejected() {
        let t = ts(2020, 1, 1, 0);
        assert!(at(f64::NAN, 0.0, t).is_err());
        assert!(at(0.0, f64::INFINITY, t).is_err());
        assert!(at(0.0, 0.0, f64::NAN).is_err());
        assert!(at(90.5, 0.0, t).is_err());
        assert!(at(0.0, 180.5, t).is_err());
    }
}
