//! Terrain sidecar. The first argument is the command. MMA passes the payload as a temp file
//! named by `--input <path>` (stdin is closed), plus `--data-dir`, which holds the tile cache;
//! other arguments (such as `--model-dir`) are ignored. By hand, stdin is read when there is no
//! `--input`, and an MMA map export works as the input.
//!
//!   blobs   [--max-km <n>]: what sticks out around the given locations (see find.rs)
//!   sight   [--max-km <n>]: which locations can see which features (see sight.rs)
//!
//! One JSON object per line on stdout; diagnostics go to stderr.

mod blobs;
#[path = "../../../../scaffold/sidecar/cache.rs"]
mod cache;
mod config;
mod dem;
mod find;
mod http;
mod outline;
mod polar;
mod pyramid;
mod sight;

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

/// The payload's JSON text: the `--input` file the host writes, else stdin.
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

/// Reads the payload and the tile store the way every command does, and hands them to `work`.
fn with_store<R>(
    args: &[String],
    parse: impl FnOnce(&str, Option<f64>) -> Result<R, String>,
    work: impl FnOnce(&dem::Store, R),
) -> Result<(), String> {
    let max_km = arg_value(args, "--max-km")
        .map(|v| v.parse::<f64>().map_err(|_| format!("--max-km wants a number, not {v}")))
        .transpose()?;
    let request = parse(&read_input(args)?, max_km)?;
    let data_dir = arg_value(args, "--data-dir");
    let store = dem::Store::new(cache::Cache::for_plugin(data_dir.as_deref(), "terrain"));
    work(&store, request);
    store.prune();
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("blobs") => with_store(&args, find::parse, find::run),
        Some("sight") => with_store(&args, sight::parse, sight::run),
        other => Err(format!("unknown command {other:?}; expected blobs or sight")),
    };
    if let Err(e) = result {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_payload_comes_from_the_input_file_the_host_names() {
        let path = std::env::temp_dir().join(format!("mma-terrain-input-{}.json", std::process::id()));
        std::fs::write(&path, r#"{"points":[[10,20]],"maxKm":25}"#).unwrap();
        let args: Vec<String> = ["blobs", "--model-dir", "m", "--input", path.to_str().unwrap(), "--data-dir=d"]
            .map(String::from)
            .to_vec();
        let request = find::parse(&read_input(&args).unwrap(), None).unwrap();
        assert_eq!(request.points, vec![(10.0, 20.0)]);
        assert_eq!(arg_value(&args, "--data-dir").as_deref(), Some("d"));
        let _ = std::fs::remove_file(&path);
    }
}
