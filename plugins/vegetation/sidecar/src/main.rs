//! Vegetation sidecar. `run --input <file> --data-dir <dir>`: the file holds
//! `{"rows": [[id, lat, lng], ...], "land": m, "trees": m, "treeHeight": m, "lowHeight": m, "reach": m}`.
//! For each location it counts the WorldCover classes within `land` metres and the canopy-height
//! pixels within `trees` metres, and traces sight lines over the canopy heights out to `reach`
//! metres in each of 8 compass directions, and prints lines on stdout:
//!
//! - `{"r": [[id, [[class, pixels], ...], [pixels, low, trees, metres, blocked0, tenths0 .. blocked7, tenths7] | null], ...]}`
//!   (`blockedN`: percent of the direction's sight lines blocked by canopy; `tenthsN`: tenths of a
//!   degree above the horizontal that a blocked one typically needs to clear)
//! - `{"f": [id, ...]}` for locations that could not be worked
//!
//! Diagnostics go to stderr. Downloads are cached under `--data-dir`.

#[path = "../../../../scaffold/sidecar/cache.rs"]
mod cache;
mod count;
mod fetch;
mod grid;
mod run;
mod tiff;

use std::io::Read;

/// The value after `--name`, or after `--name=`.
fn arg_value(args: &[String], name: &str) -> Option<String> {
    let eq = format!("{name}=");
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == name {
            return it.next().cloned();
        }
        if let Some(v) = a.strip_prefix(&eq) {
            return Some(v.to_string());
        }
    }
    None
}

/// The payload text: the `--input` file the host writes, else stdin.
fn read_input(args: &[String]) -> Result<String, String> {
    match arg_value(args, "--input") {
        Some(path) => std::fs::read_to_string(&path).map_err(|e| format!("could not read {path}: {e}")),
        None => {
            let mut text = String::new();
            std::io::stdin().read_to_string(&mut text).map_err(|e| format!("could not read stdin: {e}"))?;
            Ok(text)
        }
    }
}

/// Saved blocks are kept within this many bytes, the oldest going first.
const BLOCKS_KEPT: u64 = 2 * 1024 * 1024 * 1024;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("run") {
        eprintln!("usage: mma-vegetation run --input <file> [--data-dir <dir>]");
        std::process::exit(2);
    }
    let payload: run::Payload = match read_input(&args).and_then(|t| serde_json::from_str(&t).map_err(|e| format!("invalid input: {e}"))) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    let store = fetch::Store::new(cache::Cache::for_plugin(arg_value(&args, "--data-dir").as_deref(), "vegetation"));
    let started = std::time::Instant::now();
    run::run(&payload, &store, |line| println!("{line}"));
    use std::sync::atomic::Ordering::Relaxed;
    eprintln!(
        "vegetation: {} locations, {} requests, {:.1} MB, {:.1} s",
        payload.rows.len(),
        store.http.requests.load(Relaxed),
        store.http.bytes.load(Relaxed) as f64 / 1e6,
        started.elapsed().as_secs_f64()
    );
    store.cache().prune("blk_", BLOCKS_KEPT);
}
