//! `lookup`: read cloud cover for a batch of (lat, lng, time) rows from two public archives.
//!
//! First every row is looked up in the satellite-based CERES cloud amount from NASA POWER (`power`,
//! 1 degree, 2001 on). Only then are the rows it did not answer (the latest months, earlier times,
//! gaps and failed reads) looked up together in ERA5 (`era5`, 0.25 degree, 1940 on), so that rows
//! far apart but in the same hour share what is downloaded. Both are read with range requests.

use crate::cache::Cache;
use crate::model::Row;
use crate::power::{self, PowerKey};
use crate::{era5, http};
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::Ordering;

/// The names a reply says its value came from; the plugin declares the same ones (src/sources.ts).
const SATELLITE: &str = "satellite";
const ERA5: &str = "era5";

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

pub fn run(input: Option<&str>, threads: usize, data_dir: Option<&str>) {
    let cache = Cache::for_plugin(data_dir, "weatherPlus");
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
    process(&rows, threads, &cache, out);
}

/// A row's value and where it came from: the satellite value, else what ERA5 gave.
fn answer(satellite: Option<f32>, era5: Option<&Result<f32, String>>) -> Result<(f32, &'static str), String> {
    if let Some(v) = satellite {
        return Ok((v, SATELLITE));
    }
    match era5 {
        Some(Ok(v)) if v.is_finite() => Ok((*v, ERA5)),
        Some(Err(e)) => Err(e.clone()),
        _ => Err("no data".into()),
    }
}

/// Resolve every row and write one JSON line per row, then a `done` line, to `out`.
fn process(rows: &[Row], threads: usize, cache: &Cache, mut out: impl Write) {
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
    let (satellite, satellite_blocks) = if wanted.is_empty() {
        Default::default()
    } else {
        let read = power::read_keys(&pool, &agent, &stats, cache, wanted);
        cache.prune(power::CACHE_PREFIX, power::CACHE_MAX_BYTES);
        read
    };
    eprintln!("lookup: satellite values from {satellite_blocks} blocks done at {:.1}s", started.elapsed().as_secs_f64());
    if let Some(e) = satellite.values().find_map(|v| v.as_ref().err()) {
        emit(&mut out, serde_json::json!({ "warn": format!("satellite data failed for some rows, using ERA5: {e}") }));
    }

    let satellite_value =
        |l: &Located| l.satellite.and_then(|k| satellite[&k].as_ref().ok().copied()).filter(|v| v.is_finite());

    // Everything the satellite data did not answer goes to ERA5, all together.
    let backup: HashMap<usize, Result<era5::Era5Key, String>> = located
        .iter()
        .filter(|l| satellite_value(l).is_none())
        .map(|l| (l.n, era5::key(&rows[l.n], l.hour)))
        .collect();
    let wanted: Vec<era5::Era5Key> = backup.values().filter_map(|k| k.as_ref().ok().copied()).collect();
    let (values, era5_blocks) = if wanted.is_empty() {
        Default::default()
    } else {
        let read = era5::read_keys(&pool, &agent, &stats, cache, wanted);
        cache.prune(era5::CACHE_PREFIX, era5::CACHE_MAX_BYTES);
        read
    };
    eprintln!("lookup: ERA5 values from {era5_blocks} blocks done at {:.1}s", started.elapsed().as_secs_f64());
    if let Some(e) = values.values().find_map(|v| v.as_ref().err()) {
        emit(&mut out, serde_json::json!({ "warn": format!("ERA5 failed for some rows: {e}") }));
    }

    for l in &located {
        let id = &rows[l.n].id;
        let era5: Option<Result<f32, String>> = backup.get(&l.n).map(|key| match key {
            Ok(k) => values[k].clone(),
            Err(e) => Err(e.clone()),
        });
        match answer(satellite_value(l), era5.as_ref()) {
            Ok((v, source)) => emit(
                &mut out,
                serde_json::json!({ "id": id, "cloudCover": (v as f64 * 10.0).round() / 10.0, "source": source }),
            ),
            Err(e) => emit(&mut out, serde_json::json!({ "id": id, "error": e })),
        }
    }
    emit(
        &mut out,
        serde_json::json!({ "done": true, "rows": rows.len(), "satelliteBlocks": satellite_blocks,
            "era5Rows": backup.len(), "era5Blocks": era5_blocks,
            "requests": stats.requests.load(Ordering::Relaxed),
            "bytes": stats.bytes.load(Ordering::Relaxed) }),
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

    #[test]
    fn every_value_says_where_it_came_from() {
        assert_eq!(answer(Some(0.0), None), Ok((0.0, "satellite")));
        assert_eq!(answer(None, Some(&Ok(0.0))), Ok((0.0, "era5")));
        assert_eq!(answer(None, Some(&Ok(f32::NAN))), Err("no data".into()));
        assert_eq!(answer(None, Some(&Err("not found".into()))), Err("not found".into()));
    }
}
