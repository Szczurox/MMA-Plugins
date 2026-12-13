//! The `blobs` command: the blobs worth showing around a set of locations.
//!
//! Input is `{"points": [[lat, lng], ...], "maxKm": 40}`, or an MMA map export (for running by
//! hand). Output is one JSON object per line: `{"blob": {...}}`, `{"progress": [done, total]}`,
//! `{"warn": "..."}` and at the end `{"done": {"tiles", "failed", "blobs"}}`.

use crate::blobs::{self, Blob, Coarse, Surroundings};
use crate::config::*;
use crate::dem::{cells_within, wrap_lon, Cell, Store, METRES_PER_DEGREE};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

#[derive(Deserialize)]
struct Place {
    lat: f64,
    lng: f64,
}

#[derive(Deserialize)]
struct Input {
    points: Option<Vec<(f64, f64)>>,
    #[serde(rename = "maxKm")]
    max_km: Option<f64>,
    #[serde(rename = "customCoordinates")]
    export: Option<Vec<Place>>,
}

pub struct Request {
    /// Locations, thinned to about one per kilometre.
    pub points: Vec<(f64, f64)>,
    /// Metres beyond which nothing is of interest.
    pub max_reach: f64,
}

pub fn parse(text: &str, max_km: Option<f64>) -> Result<Request, String> {
    let input: Input = serde_json::from_str(text).map_err(|e| format!("invalid input: {e}"))?;
    let all = match (input.points, input.export) {
        (Some(points), _) => points,
        (None, Some(places)) => places.iter().map(|p| (p.lat, p.lng)).collect(),
        (None, None) => return Err("invalid input: no points".into()),
    };
    let mut taken = HashSet::new();
    let points = all
        .into_iter()
        .filter(|&(lat, lng)| lat.abs() <= 90.0 && lng.abs() <= 180.0)
        .filter(|&(lat, lng)| taken.insert(((lat * 100.0).round() as i32, (lng * 100.0).round() as i32)))
        .collect();
    let km = max_km.or(input.max_km).unwrap_or(DEFAULT_MAX_KM).clamp(MIN_REACH / 1000.0, MAX_KM);
    Ok(Request { points, max_reach: km * 1000.0 })
}

/// How near a location must be for a blob to be worth showing: the taller, the farther.
pub fn reach(height: i32, max_reach: f64) -> f64 {
    (height as f64 * REACH_PER_METRE).clamp(MIN_REACH, max_reach.max(MIN_REACH))
}

/// Locations by half-degree square, to find those near a blob without looking at all of them.
pub struct Nearby {
    squares: HashMap<(i32, i32), Vec<(f64, f64)>>,
}

impl Nearby {
    pub fn new(points: &[(f64, f64)]) -> Nearby {
        let mut squares: HashMap<_, Vec<_>> = HashMap::new();
        for &(lat, lng) in points {
            squares.entry(Self::square(lat, lng)).or_default().push((lat, lng));
        }
        Nearby { squares }
    }

    fn square(lat: f64, lng: f64) -> (i32, i32) {
        ((lat * 2.0).floor() as i32, (wrap_lon(lng) * 2.0).floor() as i32)
    }

    /// True when a location lies within `radius` metres of one of the points.
    pub fn touches(&self, points: &[(f64, f64)], radius: f64) -> bool {
        let reach_lat = radius / METRES_PER_DEGREE;
        let mut looked = HashSet::new();
        // Squares each outline point can reach, then the locations in them against all points.
        points.iter().any(|&(lat, lng)| {
            let reach_lng = reach_lat / lat.to_radians().cos().max(0.02);
            let (south, west) = Self::square(lat - reach_lat, lng - reach_lng);
            let rows = Self::square(lat + reach_lat, lng).0 - south;
            let columns = (2.0 * reach_lng * 2.0).ceil() as i32;
            (0..=rows).any(|j| {
                (0..=columns).any(|i| {
                    let key = (south + j, (west + i + 360).rem_euclid(720) - 360);
                    looked.insert(key)
                        && self.squares.get(&key).is_some_and(|here| {
                            here.iter().any(|&place| points.iter().any(|&p| metres(place, p) <= radius))
                        })
                })
            })
        })
    }
}

/// Distance in metres, flat-earth, good to a few percent at these ranges.
pub fn metres(a: (f64, f64), b: (f64, f64)) -> f64 {
    let east = wrap_lon(b.1 - a.1) * a.0.to_radians().cos();
    (b.0 - a.0).hypot(east) * METRES_PER_DEGREE
}

/// The tiles with land within reach of any location.
pub fn tiles_for(request: &Request) -> Vec<Cell> {
    let cells: BTreeSet<Cell> = request
        .points
        .iter()
        .flat_map(|&(lat, lng)| cells_within(lat, lng, request.max_reach))
        .filter(|c| c.exists())
        .collect();
    cells.into_iter().collect()
}

/// The tiles the surroundings of `cell` are measured on.
fn around(cell: Cell) -> Vec<Cell> {
    let widest = (cell.south.abs().max((cell.south + 1).abs()) as f64).min(89.0).to_radians().cos();
    let columns = (SURROUNDINGS / (METRES_PER_DEGREE * widest)).ceil().min(4.0) as i32;
    let mut out = Vec::new();
    for south in (cell.south - 1).max(-90)..=(cell.south + 1).min(89) {
        for west in cell.west - columns..=cell.west + columns {
            out.push(Cell { south, west: wrap_lon(west as f64) as i32 });
        }
    }
    out
}

pub fn run(store: &Store, request: Request) {
    let tiles = tiles_for(&request);
    let nearby = Nearby::new(&request.points);
    // Averaged tiles are small, so every one is kept for the whole run.
    let mut coarse: HashMap<Cell, Option<Arc<Coarse>>> = HashMap::new();
    let (mut failed, mut count) = (0, 0);
    println!("{}", json!({ "progress": [0, tiles.len()] }));
    for (done, &cell) in tiles.iter().enumerate() {
        match analyse(store, cell, &mut coarse) {
            Ok(found) => {
                let shown: Vec<&Blob> = found
                    .par_iter()
                    .filter(|b| nearby.touches(&b.points, reach(b.height, request.max_reach)))
                    .collect();
                for blob in shown {
                    count += 1;
                    println!("{}", json!({ "blob": blob }));
                }
            }
            Err(e) => {
                failed += 1;
                println!("{}", json!({ "warn": format!("tile {} {}: {e}", cell.south, cell.west) }));
            }
        }
        println!("{}", json!({ "progress": [done + 1, tiles.len()] }));
    }
    println!("{}", json!({ "done": { "tiles": tiles.len(), "failed": failed, "blobs": count } }));
}

fn analyse(store: &Store, cell: Cell, coarse: &mut HashMap<Cell, Option<Arc<Coarse>>>) -> Result<Vec<Blob>, String> {
    let missing: Vec<Cell> = around(cell).into_iter().filter(|c| !coarse.contains_key(c)).collect();
    let loaded: Result<Vec<_>, String> = missing
        .par_iter()
        .map(|&c| Ok((c, store.tile(c)?.map(|t| Arc::new(Coarse::of(&t))))))
        .collect();
    coarse.extend(loaded?);
    let Some(tile) = store.tile(cell)? else { return Ok(Vec::new()) };
    let surroundings = Surroundings::of(cell, |c| coarse.get(&c).and_then(|t| t.as_deref()));
    Ok(blobs::find(&tile, &surroundings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn points_come_from_a_list_or_an_export_and_are_thinned() {
        let r = parse(r#"{"points":[[10,20],[10.001,20.001],[10.5,20],[99,0]],"maxKm":30}"#, None).unwrap();
        assert_eq!(r.points, vec![(10.0, 20.0), (10.5, 20.0)]);
        assert_eq!(r.max_reach, 30_000.0);
        let r = parse(r#"{"name":"m","customCoordinates":[{"lat":1,"lng":2,"extra":{}}]}"#, Some(500.0)).unwrap();
        assert_eq!((r.points, r.max_reach), (vec![(1.0, 2.0)], MAX_KM * 1000.0));
        assert!(parse("{}", None).is_err());
    }

    #[test]
    fn taller_things_are_of_interest_from_farther_away() {
        assert_eq!(reach(60, 40_000.0), MIN_REACH);
        assert_eq!(reach(250, 40_000.0), 25_000.0);
        assert_eq!(reach(2_000, 40_000.0), 40_000.0);
        assert_eq!(reach(2_000, 5_000.0), MIN_REACH);
    }

    #[test]
    fn nearby_finds_locations_across_squares_and_the_antimeridian() {
        let nearby = Nearby::new(&[(10.0, 20.0), (-17.0, 179.95)]);
        assert!(nearby.touches(&[(10.2, 20.0)], 25_000.0)); // 22 km north
        assert!(!nearby.touches(&[(10.3, 20.0)], 25_000.0)); // 33 km
        assert!(nearby.touches(&[(50.0, 0.0), (10.0, 20.2)], 25_000.0)); // any point counts
        assert!(nearby.touches(&[(-17.0, -179.9)], 20_000.0));
    }

    #[test]
    fn only_tiles_near_a_location_are_analysed() {
        let r = Request { points: vec![(-25.2, 131.5)], max_reach: 40_000.0 };
        let tiles = tiles_for(&r);
        assert!(tiles.contains(&Cell { south: -26, west: 131 }) && tiles.len() <= 2, "{tiles:?}");
    }
}
