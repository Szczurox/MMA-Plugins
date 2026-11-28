//! Subdivider sidecar: the second-level subdivision (county) of each row, from geoBoundaries ADM2
//! polygons. The host writes the rows, a JSON array `[{id, lat, lng, country}]` with `country` the
//! two-letter code, to a temp file and passes its path as `--input <file>` (stdin is used when
//! there is no `--input`, for running it by hand). It also passes `--data-dir <dir>`, where
//! downloads are cached, and `--model-dir`; unknown arguments are ignored. Prints one JSON object
//! per row on stdout: `{id, secondarySubdivision}`, `{id}` when no area is found, or
//! `{id, error}`. Diagnostics go to stderr.

// The cache is shared by every sidecar and lives in scaffold/; see its header.
#[path = "../../../../scaffold/sidecar/cache.rs"]
mod cache;
mod fetch;
mod index;
mod iso;

use cache::Cache;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io::Read;

#[derive(Deserialize)]
struct Row {
    id: i64,
    lat: f64,
    lng: f64,
    country: Option<String>,
}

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

fn answer(id: i64, county: Option<&str>) {
    let mut v = serde_json::json!({ "id": id });
    if let Some(c) = county {
        v["secondarySubdivision"] = c.into();
    }
    println!("{v}");
}

fn fail(id: i64, why: &str) {
    println!("{}", serde_json::json!({ "id": id, "error": why }));
}

/// The rows' JSON text: the `--input` file the host writes, else stdin.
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

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let input = match read_input(&args) {
        Ok(text) => text,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    let rows: Vec<Row> = match serde_json::from_str(&input) {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("invalid input: {e}");
            std::process::exit(1);
        }
    };

    // Rows grouped by country, so each country's file is read once.
    let mut by_country: BTreeMap<&'static str, Vec<&Row>> = BTreeMap::new();
    for row in &rows {
        if !row.lat.is_finite() || !row.lng.is_finite() {
            fail(row.id, "bad coordinates");
            continue;
        }
        match row.country.as_deref().and_then(iso::iso3) {
            Some(iso3) => by_country.entry(iso3).or_default().push(row),
            None => fail(row.id, "no country"),
        }
    }

    let cache = Cache::for_plugin(arg_value(&args, "--data-dir").as_deref(), "subdivider");
    let agent = fetch::agent();
    for (iso3, rows) in by_country {
        match fetch::load(&agent, iso3, &cache) {
            Ok(Some(index)) => {
                for row in rows {
                    answer(row.id, index.lookup(row.lat, row.lng));
                }
            }
            // The country has no ADM2 data: nothing to say about any of its rows.
            Ok(None) => {
                eprintln!("{iso3}: no ADM2 data");
                for row in rows {
                    answer(row.id, None);
                }
            }
            Err(e) => {
                eprintln!("{iso3}: {e}");
                for row in rows {
                    fail(row.id, "country data unavailable");
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_an_argument_in_both_forms() {
        let a = args(&["lookup", "--model-dir", "m", "--data-dir", "d"]);
        assert_eq!(arg_value(&a, "--data-dir").as_deref(), Some("d"));
        assert_eq!(arg_value(&args(&["--data-dir=x"]), "--data-dir").as_deref(), Some("x"));
        assert_eq!(arg_value(&a, "--nothing"), None);
    }

    #[test]
    fn rows_are_read_from_the_input_file_the_host_names() {
        let path = std::env::temp_dir().join("mma-subdivider-input-test.json");
        std::fs::write(&path, r#"[{"id":1,"lat":0,"lng":0,"country":"AU"}]"#).unwrap();
        let a = args(&["lookup", "--input", path.to_str().unwrap(), "--data-dir", "d"]);
        let text = read_input(&a).unwrap();
        let rows: Vec<Row> = serde_json::from_str(&text).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].country.as_deref(), Some("AU"));
        let _ = std::fs::remove_file(&path);
        // A named file that is missing is an error, not a silent fall back to stdin.
        assert!(read_input(&args(&["--input", "does-not-exist.json"])).is_err());
    }
}
