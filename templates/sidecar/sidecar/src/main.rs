//! __TITLE__ sidecar. The host writes the rows (a JSON array) to a temp file and passes its path
//! as `--input <file>`; with no `--input` they are read from stdin, which is handy when running
//! the binary by hand. Other arguments the host adds (such as `--data-dir` and `--model-dir`) are
//! ignored here. Prints one JSON object per row on stdout; diagnostics go to stderr.

use serde::Deserialize;
use std::io::Read;

#[derive(Deserialize)]
struct Row {
    id: i64,
    lat: f64,
    lng: f64,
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
    for row in rows {
        // TODO: compute the real value.
        let example = row.lat + row.lng;
        println!("{}", serde_json::json!({ "id": row.id, "example": example }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_come_from_the_input_file_the_host_names() {
        let path = std::env::temp_dir().join("mma-__SLUG__-input-test.json");
        std::fs::write(&path, r#"[{"id":1,"lat":10,"lng":20}]"#).unwrap();
        let args = vec!["run".to_string(), "--input".to_string(), path.to_str().unwrap().to_string()];
        let rows: Vec<Row> = serde_json::from_str(&read_input(&args).unwrap()).unwrap();
        assert_eq!(rows.len(), 1);
        let _ = std::fs::remove_file(&path);
        assert!(read_input(&["--input".to_string(), "does-not-exist.json".to_string()]).is_err());
    }
}
