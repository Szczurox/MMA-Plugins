//! The `sight` command: which locations can see which features.
//!
//! Input is `{"places": [[id, lat, lng], ...], "targets": [{"h": 324, "s": [[lat, lng], ...]}, ...],
//! "maxKm": 40}`. A target is a feature: its height above its surroundings and the points that
//! stand for it (the summit first). Output is one JSON object per line: `{"r": [[id, [[target,
//! percent, tenths of a degree up, bearing in degrees], ...]], ...]}` for locations that were
//! answered (an empty list sees nothing),
//! `{"progress": [done, total]}`, `{"warn": "..."}` and at the end `{"done": {"places", "failed"}}`.
//!
//! A location sees a feature when it sees any part of it: the percent is how sure it is of the
//! best of the feature's points, in line of sight over the elevation data (polar.rs). Only
//! features within the same reach as in find.rs are looked at, and percents under `MIN_SHARE`
//! are left out. What stands closer to the
//! camera than the elevation data can say (trees, roofs) is not known here; the interface adjusts
//! for it from the vegetation data.

use crate::config::*;
use crate::dem::{cells_within, wrap_lon, Cell, Mosaic, Store, METRES_PER_DEGREE};
use crate::find::{metres, reach};
use crate::polar::{course, ground, look, Ground};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Deserialize)]
struct InTarget {
    h: i32,
    s: Vec<(f64, f64)>,
}

#[derive(Deserialize)]
struct Input {
    places: Vec<(u64, f64, f64)>,
    targets: Vec<InTarget>,
    #[serde(rename = "maxKm")]
    max_km: Option<f64>,
    /// Places known to stand on open land (no forest around): their camera height comes from
    /// the middle pixel around them, not the lowest.
    #[serde(default)]
    open: Vec<u64>,
}

pub struct Target {
    height: i32,
    /// The summit first.
    samples: Vec<(f64, f64)>,
}

pub struct Request {
    pub places: Vec<(u64, f64, f64)>,
    pub targets: Vec<Target>,
    /// Metres beyond which nothing is looked at.
    pub max_reach: f64,
    pub open: std::collections::HashSet<u64>,
}

pub fn parse(text: &str, max_km: Option<f64>) -> Result<Request, String> {
    let input: Input = serde_json::from_str(text).map_err(|e| format!("invalid input: {e}"))?;
    let km = max_km.or(input.max_km).unwrap_or(DEFAULT_MAX_KM).clamp(MIN_REACH / 1000.0, MAX_KM);
    Ok(Request {
        places: input
            .places
            .into_iter()
            .filter(|&(_, lat, lng)| lat.abs() <= 90.0 && lng.abs() <= 180.0)
            .collect(),
        targets: input
            .targets
            .into_iter()
            .map(|t| Target {
                height: t.h,
                samples: t.s.into_iter().filter(|&(lat, lng)| lat.abs() <= 90.0 && lng.abs() <= 180.0).collect(),
            })
            .collect(),
        max_reach: km * 1000.0,
        open: input.open.into_iter().collect(),
    })
}

/// Squares of a quarter degree holding the points of each target.
struct Grid {
    squares: HashMap<(i32, i32), Vec<u32>>,
}

const PER_DEGREE: f64 = 4.0;
const COLUMNS: i32 = 360 * PER_DEGREE as i32;

fn column(lng: f64) -> i32 {
    (wrap_lon(lng) * PER_DEGREE).floor() as i32
}

impl Grid {
    fn new(targets: &[Target]) -> Grid {
        let mut squares: HashMap<_, Vec<u32>> = HashMap::new();
        for (i, target) in targets.iter().enumerate() {
            let keys: BTreeSet<_> = target.samples.iter().map(|&(lat, lng)| ((lat * PER_DEGREE).floor() as i32, column(lng))).collect();
            for key in keys {
                squares.entry(key).or_default().push(i as u32);
            }
        }
        Grid { squares }
    }

    /// The targets with a point in a square within `radius` metres of a location.
    fn near(&self, lat: f64, lng: f64, radius: f64) -> Vec<u32> {
        let reach_lat = radius / METRES_PER_DEGREE;
        let reach_lng = reach_lat / lat.to_radians().cos().max(0.02);
        let south = ((lat - reach_lat) * PER_DEGREE).floor() as i32;
        let north = ((lat + reach_lat) * PER_DEGREE).floor() as i32;
        let west = ((lng - reach_lng) * PER_DEGREE).floor() as i32;
        let east = ((lng + reach_lng) * PER_DEGREE).floor() as i32;
        let mut found = Vec::new();
        for row in south..=north {
            for i in west..=east.min(west + COLUMNS - 1) {
                let key = (row, (i + COLUMNS / 2).rem_euclid(COLUMNS) - COLUMNS / 2);
                if let Some(here) = self.squares.get(&key) {
                    found.extend_from_slice(here);
                }
            }
        }
        found.sort_unstable();
        found.dedup();
        found
    }
}

/// A target worth looking at from one location, and how far its farthest point is.
#[derive(Debug, PartialEq)]
struct Candidate {
    target: u32,
    far: f64,
}

fn candidates(grid: &Grid, request: &Request, lat: f64, lng: f64) -> Vec<Candidate> {
    grid.near(lat, lng, request.max_reach)
        .into_iter()
        .filter_map(|i| {
            let target = &request.targets[i as usize];
            let summit = *target.samples.first()?;
            if metres((lat, lng), summit) > reach(target.height, request.max_reach) {
                return None;
            }
            let far = target.samples.iter().map(|&s| metres((lat, lng), s)).fold(0.0, f64::max);
            Some(Candidate { target: i, far })
        })
        .collect()
}

/// How sure each candidate is to be seen, in percent, for those at `MIN_SHARE` or more, and how
/// high it stands above the camera's horizontal, in tenths of a degree: the best of its points,
/// since seeing any part of a feature is seeing it (the highest, among equals, which trees
/// close to the camera hide least).
fn see(m: &Mosaic, place: (f64, f64), mode: Ground, candidates: &[Candidate], targets: &[Target]) -> Vec<(u32, u8, i32, u16)> {
    if candidates.is_empty() {
        return Vec::new();
    }
    let z_eye = ground(m, place.0, place.1, mode) + CAMERA_HEIGHT;
    candidates
        .iter()
        .filter_map(|c| {
            let (mut best, mut angle, mut bearing) = (0.0_f64, f64::MIN, 0.0_f64);
            for &s in &targets[c.target as usize].samples {
                let (sure, up) = look(m, place, z_eye, s);
                if sure > best || (sure == best && up > angle) {
                    (best, angle) = (sure, up);
                    bearing = course(place, s).0;
                }
                if best >= 1.0 {
                    break;
                }
            }
            let percent = (best * 100.0).round() as u8;
            // Degrees clockwise from north, 0 to 359: which way the trees beside the road must be
            // looked at.
            let degrees = (bearing.rem_euclid(360.0).round() as u16) % 360;
            (percent >= MIN_SHARE).then_some((c.target, percent, (angle * 10.0).round() as i32, degrees))
        })
        .collect()
}

pub fn run(store: &Store, request: Request) {
    let grid = Grid::new(&request.targets);
    // By the tile a location is on, so that the tiles around it are loaded once for all of them.
    let mut groups: BTreeMap<Cell, Vec<usize>> = BTreeMap::new();
    for (i, &(_, lat, lng)) in request.places.iter().enumerate() {
        groups.entry(Cell::of(lat, lng)).or_default().push(i);
    }
    let total = request.places.len();
    let (mut done, mut failed) = (0, 0);
    println!("{}", json!({ "progress": [0, total] }));
    for (cell, members) in groups {
        let found: Vec<Vec<Candidate>> = members
            .par_iter()
            .map(|&i| candidates(&grid, &request, request.places[i].1, request.places[i].2))
            .collect();
        // Every tile a sight line from here can cross.
        let mut needed = BTreeSet::new();
        for (&i, here) in members.iter().zip(&found) {
            let far = here.iter().map(|c| c.far).fold(0.0, f64::max);
            if far > 0.0 {
                needed.extend(cells_within(request.places[i].1, request.places[i].2, far).into_iter().filter(|c| c.exists()));
            }
        }
        let tiles: Result<Vec<_>, String> = needed.into_iter().collect::<Vec<_>>().par_iter().map(|&c| store.tile(c)).collect();
        match tiles {
            Ok(tiles) => {
                let mosaic = Mosaic::new(tiles.into_iter().flatten());
                let answers: Vec<_> = members
                    .par_iter()
                    .zip(&found)
                    .map(|(&i, here)| {
                        let (id, lat, lng) = request.places[i];
                        let mode = if request.open.contains(&id) { Ground::Middle } else { Ground::Lowest };
                        json!([id, see(&mosaic, (lat, lng), mode, here, &request.targets)])
                    })
                    .collect();
                for part in answers.chunks(LINE_PLACES) {
                    println!("{}", json!({ "r": part }));
                }
            }
            Err(e) => {
                failed += members.len();
                println!("{}", json!({ "warn": format!("tile near {} {}: {e}", cell.south, cell.west) }));
            }
        }
        done += members.len();
        println!("{}", json!({ "progress": [done, total] }));
    }
    println!("{}", json!({ "done": { "places": total, "failed": failed } }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dem::synthetic;
    use crate::polar::destination;
    use crate::polar::tests::cone;

    fn request(places: &str, targets: &str) -> Request {
        parse(&format!(r#"{{"places":{places},"targets":{targets},"maxKm":40}}"#), None).unwrap()
    }

    #[test]
    fn the_input_is_read_and_bad_points_are_dropped() {
        let r = request("[[7,10,20],[8,99,0]]", r#"[{"h":300,"s":[[10.1,20.1],[200,0]]}]"#);
        assert_eq!(r.places, vec![(7, 10.0, 20.0)]);
        assert_eq!((r.targets[0].height, r.targets[0].samples.clone()), (300, vec![(10.1, 20.1)]));
        assert_eq!(r.max_reach, 40_000.0);
        assert!(r.open.is_empty());
        assert!(parse("{}", None).is_err());
        let r = parse(r#"{"places":[[7,10,20]],"targets":[],"open":[7]}"#, None).unwrap();
        assert!(r.open.contains(&7));
    }

    #[test]
    fn targets_are_candidates_within_their_reach_across_squares_and_the_antimeridian() {
        // 60 m tall: 8 km. 300 m tall: 30 km.
        let r = request(
            "[]",
            r#"[{"h":60,"s":[[10.05,20.0]]},{"h":300,"s":[[10.2,20.0],[10.25,20.0]]},{"h":300,"s":[[-17.0,-179.95]]}]"#,
        );
        let grid = Grid::new(&r.targets);
        let at = |lat, lng| candidates(&grid, &r, lat, lng).into_iter().map(|c| c.target).collect::<Vec<_>>();
        assert_eq!(at(10.0, 20.0), vec![0, 1], "5.5 km and 22 km away");
        assert_eq!(at(10.0, 20.1), vec![1], "the low one is now 12 km away, beyond its 8 km");
        assert_eq!(at(10.0, 20.5), Vec::<u32>::new());
        assert_eq!(at(-17.0, 179.95), vec![2]);
        let far = candidates(&grid, &r, 10.0, 20.0)[1].far;
        assert!((far - 0.25 * METRES_PER_DEGREE).abs() < 200.0, "{far}");
    }

    #[test]
    fn seeing_any_point_of_a_feature_is_seeing_it() {
        let viewer = (0.5, 0.5);
        let summit = destination(viewer.0, viewer.1, 90.0, 12_000.0);
        // A second hill 20 km away behind a 400 m wall, and a third in the open.
        let hidden = destination(viewer.0, viewer.1, 270.0, 12_000.0);
        let wall = destination(viewer.0, viewer.1, 270.0, 6_000.0);
        let m = Mosaic::new([synthetic(Cell { south: 0, west: 0 }, 3600, 3600, |lat, lon| {
            let bank = if (lon - wall.1).abs() * METRES_PER_DEGREE < 400.0 && (lat - wall.0).abs() < 0.05 { 400.0 } else { 0.0 };
            cone(summit)(lat, lon).max(cone(hidden)(lat, lon)) + bank
        })]);
        let targets = vec![
            Target { height: 500, samples: vec![summit] },
            Target { height: 500, samples: vec![hidden, hidden, summit] },
            Target { height: 500, samples: vec![hidden] },
        ];
        let cands: Vec<_> = (0..3).map(|target| Candidate { target, far: 12_000.0 }).collect();
        let answer = see(&m, viewer, Ground::Lowest, &cands, &targets);
        // The second has two hidden points and one in sight: that is enough. The third is hidden.
        assert_eq!(answer.iter().map(|a| (a.0, a.1)).collect::<Vec<_>>(), vec![(0, 100), (1, 100)]);
        // The summit of a 500 m cone 12 km away stands at about 2.1 degrees (21 tenths).
        assert!((answer[0].2 - 21).abs() <= 2, "{}", answer[0].2);
        // It lies due east, and the second feature's best point (the summit) too.
        assert_eq!((answer[0].3, answer[1].3), (90, 90));
    }

    #[test]
    fn no_candidates_means_nothing_is_looked_up() {
        let m = Mosaic::new([]);
        assert!(see(&m, (0.5, 0.5), Ground::Lowest, &[], &[]).is_empty());
    }
}
