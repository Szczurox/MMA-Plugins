//! Test sidecar (capability probe). Prints one JSON object per row on stdout; diagnostics go to
//! stderr. To find out how the host hands over the payload, it logs its arguments and reads the
//! rows from `--input <file>` when given, else from stdin.

use serde::Deserialize;
use std::io::Read;

#[derive(Deserialize)]
struct Row {
    id: i64,
    lat: f64,
    lng: f64,
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
        .or_else(|| {
            let prefix = format!("{name}=");
            args.iter().find_map(|a| a.strip_prefix(&prefix).map(str::to_string))
        })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    eprintln!("args: {args:?}");

    let input = match arg_value(&args, "--input") {
        Some(path) => match std::fs::read_to_string(&path) {
            Ok(text) => {
                eprintln!("read {} bytes from --input {path}", text.len());
                text
            }
            Err(e) => {
                eprintln!("could not read --input {path}: {e}");
                std::process::exit(1);
            }
        },
        None => {
            let mut text = String::new();
            if let Err(e) = std::io::stdin().read_to_string(&mut text) {
                eprintln!("could not read stdin: {e}");
                std::process::exit(1);
            }
            eprintln!("read {} bytes from stdin", text.len());
            text
        }
    };

    // Accept a plain array of rows or a JSON string that contains one.
    let parsed: Result<Vec<Row>, _> = serde_json::from_str(&input).or_else(|e| {
        serde_json::from_str::<String>(&input)
            .map_err(|_| e)
            .and_then(|inner| serde_json::from_str(&inner))
    });
    let rows = match parsed {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("invalid input: {e}; first 200 bytes: {:?}", &input.chars().take(200).collect::<String>());
            std::process::exit(1);
        }
    };
    for row in rows {
        let example = row.lat + row.lng;
        println!("{}", serde_json::json!({ "id": row.id, "example": example }));
    }
}

#[cfg(test)]
mod tests {
    use super::arg_value;

    #[test]
    fn finds_input_in_both_forms() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(arg_value(&a(&["--input", "x.json"]), "--input").as_deref(), Some("x.json"));
        assert_eq!(arg_value(&a(&["--input=y.json"]), "--input").as_deref(), Some("y.json"));
        assert_eq!(arg_value(&a(&["--model-dir", "m"]), "--input"), None);
    }
}
