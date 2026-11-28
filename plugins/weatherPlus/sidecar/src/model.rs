//! An input row.

use serde::Deserialize;

#[derive(Deserialize)]
pub struct Row {
    pub id: serde_json::Value,
    pub lat: f64,
    pub lng: f64,
    /// Unix seconds; floored to the UTC hour.
    pub t: f64,
}

#[cfg(test)]
impl Row {
    pub fn at(lat: f64, lng: f64, t: f64) -> Row {
        Row { id: serde_json::Value::Null, lat, lng, t }
    }
}
