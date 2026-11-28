//! A country's ADM2 polygons (geoBoundaries GeoJSON) and the point lookup over them.
//!
//! Polygons are listed in a coarse grid by bounding box. A point takes the polygon that contains
//! it; if none does (simplified borders can pull a coastline inland of a real road), it takes the
//! nearest one within NEAR_M.

use serde::de::{Deserializer, IgnoredAny, SeqAccess, Visitor};
use serde::Deserialize;
use std::collections::HashMap;
use std::fmt;

/// Grid cell size in degrees, for the bounding-box lists.
const CELL: f64 = 0.5;
/// How far outside every polygon a point may be and still take the nearest one.
const NEAR_M: f64 = 2000.0;

/// A longitude/latitude position; any elevation after them is ignored.
struct Pos(f64, f64);

impl<'de> Deserialize<'de> for Pos {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Pos;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a [lng, lat] position")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Pos, A::Error> {
                let x = seq.next_element::<f64>()?.ok_or_else(|| serde::de::Error::custom("short position"))?;
                let y = seq.next_element::<f64>()?.ok_or_else(|| serde::de::Error::custom("short position"))?;
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Pos(x, y))
            }
        }
        d.deserialize_seq(V)
    }
}

#[derive(Deserialize)]
struct Collection {
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    #[serde(default)]
    properties: Props,
    geometry: Option<Geometry>,
}

#[derive(Deserialize, Default)]
struct Props {
    #[serde(rename = "shapeName")]
    shape_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Geometry {
    Polygon { coordinates: Vec<Vec<Pos>> },
    MultiPolygon { coordinates: Vec<Vec<Vec<Pos>>> },
    #[serde(other)]
    Other,
}

struct Poly {
    /// Outer ring first, then holes; (lng, lat) pairs.
    rings: Vec<Vec<(f64, f64)>>,
    /// min lng, min lat, max lng, max lat.
    bbox: [f64; 4],
    name: u32,
}

pub struct Index {
    names: Vec<String>,
    polys: Vec<Poly>,
    grid: HashMap<(i32, i32), Vec<u32>>,
}

fn cell_of(lng: f64, lat: f64) -> (i32, i32) {
    ((lng / CELL).floor() as i32, (lat / CELL).floor() as i32)
}

/// Even-odd test over all rings, so holes cut the polygon out.
fn inside(rings: &[Vec<(f64, f64)>], x: f64, y: f64) -> bool {
    let mut odd = false;
    for ring in rings {
        let n = ring.len();
        if n < 3 {
            continue;
        }
        let mut j = n - 1;
        for i in 0..n {
            let (xi, yi) = ring[i];
            let (xj, yj) = ring[j];
            if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
                odd = !odd;
            }
            j = i;
        }
    }
    odd
}

/// Distance in metres from (x, y) to the nearest edge of the rings (local flat-earth estimate).
fn edge_distance_m(rings: &[Vec<(f64, f64)>], x: f64, y: f64) -> f64 {
    let kx = y.to_radians().cos() * 111_320.0;
    let ky = 110_540.0;
    let mut best = f64::INFINITY;
    for ring in rings {
        for w in ring.windows(2) {
            let (ax, ay) = ((w[0].0 - x) * kx, (w[0].1 - y) * ky);
            let (bx, by) = ((w[1].0 - x) * kx, (w[1].1 - y) * ky);
            let (dx, dy) = (bx - ax, by - ay);
            let len2 = dx * dx + dy * dy;
            let t = if len2 > 0.0 { ((-ax * dx - ay * dy) / len2).clamp(0.0, 1.0) } else { 0.0 };
            let (px, py) = (ax + t * dx, ay + t * dy);
            best = best.min((px * px + py * py).sqrt());
        }
    }
    best
}

impl Index {
    /// Parses a geoBoundaries GeoJSON collection of polygons or multipolygons.
    pub fn parse(reader: impl std::io::Read) -> Result<Index, String> {
        let collection: Collection =
            serde_json::from_reader(std::io::BufReader::new(reader)).map_err(|e| format!("bad GeoJSON: {e}"))?;
        let mut index = Index { names: Vec::new(), polys: Vec::new(), grid: HashMap::new() };
        for feature in collection.features {
            let name = feature.properties.shape_name.map(|s| s.trim().to_string()).unwrap_or_default();
            let parts: Vec<Vec<Vec<Pos>>> = match feature.geometry {
                Some(Geometry::Polygon { coordinates }) => vec![coordinates],
                Some(Geometry::MultiPolygon { coordinates }) => coordinates,
                _ => continue,
            };
            let name_id = index.names.len() as u32;
            index.names.push(name);
            for part in parts {
                let rings: Vec<Vec<(f64, f64)>> =
                    part.into_iter().map(|r| r.into_iter().map(|p| (p.0, p.1)).collect()).collect();
                if rings.first().map_or(true, |r| r.len() < 3) {
                    continue;
                }
                let mut bbox = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
                for &(x, y) in &rings[0] {
                    bbox = [bbox[0].min(x), bbox[1].min(y), bbox[2].max(x), bbox[3].max(y)];
                }
                let id = index.polys.len() as u32;
                let (c0, c1) = (cell_of(bbox[0], bbox[1]), cell_of(bbox[2], bbox[3]));
                for cx in c0.0..=c1.0 {
                    for cy in c0.1..=c1.1 {
                        index.grid.entry((cx, cy)).or_default().push(id);
                    }
                }
                index.polys.push(Poly { rings, bbox, name: name_id });
            }
        }
        if index.polys.is_empty() {
            return Err("no polygons in the file".into());
        }
        Ok(index)
    }

    /// The area's name for a point, or None when no area contains it or is close enough.
    /// An area with no name in the data gives None as well.
    pub fn lookup(&self, lat: f64, lng: f64) -> Option<&str> {
        let here = cell_of(lng, lat);
        if let Some(ids) = self.grid.get(&here) {
            for &id in ids {
                let p = &self.polys[id as usize];
                if lng >= p.bbox[0] && lng <= p.bbox[2] && lat >= p.bbox[1] && lat <= p.bbox[3] && inside(&p.rings, lng, lat) {
                    return self.name_of(p.name);
                }
            }
        }
        // Not inside any: the nearest polygon within NEAR_M, looking one cell around.
        let mut best: Option<(f64, u32)> = None;
        let mut seen: Vec<u32> = Vec::new();
        for dx in -1..=1 {
            for dy in -1..=1 {
                let Some(ids) = self.grid.get(&(here.0 + dx, here.1 + dy)) else { continue };
                for &id in ids {
                    if seen.contains(&id) {
                        continue;
                    }
                    seen.push(id);
                    let p = &self.polys[id as usize];
                    let d = edge_distance_m(&p.rings, lng, lat);
                    if d <= NEAR_M && best.map_or(true, |(b, _)| d < b) {
                        best = Some((d, p.name));
                    }
                }
            }
        }
        best.and_then(|(_, name)| self.name_of(name))
    }

    fn name_of(&self, id: u32) -> Option<&str> {
        let n = self.names[id as usize].as_str();
        (!n.is_empty()).then_some(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Two squares side by side (A: lng 0..1, B: lng 1..2, lat 0..1), plus C: a square with a hole
    // far away, plus D: a multipolygon of two islands.
    const SAMPLE: &str = r#"{"type":"FeatureCollection","features":[
      {"type":"Feature","properties":{"shapeName":"A"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}},
      {"type":"Feature","properties":{"shapeName":"B"},"geometry":{"type":"Polygon","coordinates":[[[1,0],[2,0],[2,1],[1,1],[1,0]]]}},
      {"type":"Feature","properties":{"shapeName":"C"},"geometry":{"type":"Polygon","coordinates":[
        [[10,10],[14,10],[14,14],[10,14],[10,10]],[[11,11],[13,11],[13,13],[11,13],[11,11]]]}},
      {"type":"Feature","properties":{"shapeName":"D"},"geometry":{"type":"MultiPolygon","coordinates":[
        [[[20,0],[21,0],[21,1],[20,1],[20,0]]],[[[30,0],[31,0],[31,1],[30,1],[30,0]]]]}},
      {"type":"Feature","properties":{"shapeName":""},"geometry":{"type":"Polygon","coordinates":[[[40,0],[41,0],[41,1],[40,1],[40,0]]]}},
      {"type":"Feature","properties":{"shapeName":"Point"},"geometry":{"type":"Point","coordinates":[5,5]}},
      {"type":"Feature","properties":{"shapeName":"Nothing"},"geometry":null}
    ]}"#;

    fn sample() -> Index {
        Index::parse(SAMPLE.as_bytes()).unwrap()
    }

    #[test]
    fn point_in_polygon_picks_the_containing_area() {
        let i = sample();
        assert_eq!(i.lookup(0.5, 0.5), Some("A"));
        assert_eq!(i.lookup(0.5, 1.5), Some("B"));
        assert_eq!(i.lookup(0.9, 0.99), Some("A"));
    }

    #[test]
    fn holes_are_excluded_and_multipolygon_parts_both_count() {
        let i = sample();
        assert_eq!(i.lookup(10.5, 10.5), Some("C")); // in the ring, outside the hole
        assert_eq!(i.lookup(12.0, 12.0), None); // in the hole, 1 degree from any edge
        assert_eq!(i.lookup(0.5, 20.5), Some("D"));
        assert_eq!(i.lookup(0.5, 30.5), Some("D"));
    }

    #[test]
    fn a_point_just_outside_takes_the_nearest_area_but_not_a_far_one() {
        let i = sample();
        // About 1.1 km west of A's edge (lng 0), at lat 0.5.
        assert_eq!(i.lookup(0.5, -0.01), Some("A"));
        // About 11 km away: too far.
        assert_eq!(i.lookup(0.5, -0.1), None);
        assert_eq!(i.lookup(50.0, 50.0), None);
    }

    #[test]
    fn unnamed_areas_and_non_polygons_give_nothing() {
        let i = sample();
        assert_eq!(i.lookup(0.5, 40.5), None);
        assert_eq!(i.names.len(), 5); // Point and null geometry features are skipped
    }

    #[test]
    fn elevation_in_a_position_is_ignored() {
        let g = r#"{"features":[{"properties":{"shapeName":"Z"},"geometry":{"type":"Polygon","coordinates":[[[0,0,5],[1,0,5],[1,1,5],[0,1,5],[0,0,5]]]}}]}"#;
        assert_eq!(Index::parse(g.as_bytes()).unwrap().lookup(0.5, 0.5), Some("Z"));
    }

    #[test]
    fn empty_or_broken_files_are_errors() {
        assert!(Index::parse(r#"{"features":[]}"#.as_bytes()).is_err());
        assert!(Index::parse("<html>".as_bytes()).is_err());
    }
}
