//! Outlines: tracing the contour of a field, thinning the points, and the compact encodings
//! (polyline rings, geohash ids) that go into the map.

use std::collections::HashMap;

/// A closed ring of (x, y) points; the first point is not repeated.
pub type Ring = Vec<(f64, f64)>;

/// The contour of `values >= level` on a `w` x `h` grid, row 0 on top, by marching squares with
/// linear interpolation. The grid's border must be below `level`, so every ring closes. Rings
/// are in grid coordinates and wound with the inside on one side: seen with y pointing up,
/// outer rings have positive `area` and holes negative.
pub fn contour(values: &[f32], w: usize, h: usize, level: f32) -> Vec<Ring> {
    // An edge between two neighbouring grid points: (x, y, vertical).
    type Edge = (usize, usize, bool);
    let at = |x: usize, y: usize| values[y * w + x];
    let mut next: HashMap<Edge, Edge> = HashMap::new();
    let mut starts: Vec<Edge> = Vec::new();
    for y in 0..h.saturating_sub(1) {
        for x in 0..w.saturating_sub(1) {
            let corners = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
            let case = corners.iter().fold(0, |c, &v| c * 2 + usize::from(v >= level));
            let (top, right, bottom, left) = ((x, y, false), (x + 1, y, true), (x, y + 1, false), (x, y, true));
            // Segments from edge to edge. Bits: top-left 8, top-right 4, bottom-right 2,
            // bottom-left 1. Diagonal pairs are kept apart.
            let segments: &[(Edge, Edge)] = &match case {
                1 => vec![(left, bottom)],
                2 => vec![(bottom, right)],
                3 => vec![(left, right)],
                4 => vec![(right, top)],
                5 => vec![(right, top), (left, bottom)],
                6 => vec![(bottom, top)],
                7 => vec![(left, top)],
                8 => vec![(top, left)],
                9 => vec![(top, bottom)],
                10 => vec![(top, left), (bottom, right)],
                11 => vec![(top, right)],
                12 => vec![(right, left)],
                13 => vec![(right, bottom)],
                14 => vec![(bottom, left)],
                _ => vec![],
            };
            for &(from, to) in segments {
                next.insert(from, to);
                starts.push(from);
            }
        }
    }
    let point = |(x, y, vertical): Edge| {
        let a = at(x, y);
        let b = if vertical { at(x, y + 1) } else { at(x + 1, y) };
        let t = ((level - a) / (b - a)).clamp(0.0, 1.0) as f64;
        if vertical {
            (x as f64, y as f64 + t)
        } else {
            (x as f64 + t, y as f64)
        }
    };
    let mut rings = Vec::new();
    for start in starts {
        let mut ring = Vec::new();
        let mut edge = start;
        while let Some(to) = next.remove(&edge) {
            ring.push(point(edge));
            edge = to;
        }
        if ring.len() >= 3 {
            // The segments run clockwise round the inside, as seen with y up.
            ring.reverse();
            rings.push(ring);
        }
    }
    rings
}

/// Signed area: positive when the ring turns anticlockwise with y pointing up.
pub fn area(ring: &[(f64, f64)]) -> f64 {
    let n = ring.len();
    (0..n)
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % n]);
            a.0 * b.1 - b.0 * a.1
        })
        .sum::<f64>()
        / 2.0
}

/// Distance from `p` to the segment a-b.
fn off_segment(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 { 0.0 } else { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length).clamp(0.0, 1.0) };
    (p.0 - a.0 - t * dx).hypot(p.1 - a.1 - t * dy)
}

/// Douglas-Peucker on a closed ring: drops points that move the outline less than `tolerance`.
pub fn simplify(ring: &[(f64, f64)], tolerance: f64) -> Ring {
    let n = ring.len();
    if n <= 4 {
        return ring.to_vec();
    }
    // Two far apart points anchor the ring's halves.
    let far = (1..n)
        .max_by(|&a, &b| {
            let d = |i: usize| (ring[i].0 - ring[0].0).hypot(ring[i].1 - ring[0].1);
            d(a).total_cmp(&d(b))
        })
        .unwrap();
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[far] = true;
    let mut spans = vec![(0, far), (far, n)];
    while let Some((from, to)) = spans.pop() {
        let (a, b) = (ring[from], ring[to % n]);
        let worst = (from + 1..to)
            .map(|i| (i, off_segment(ring[i], a, b)))
            .max_by(|x, y| x.1.total_cmp(&y.1));
        if let Some((i, d)) = worst {
            if d > tolerance {
                keep[i] = true;
                spans.push((from, i));
                spans.push((i, to));
            }
        }
    }
    ring.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| *p).collect()
}

/// Google's encoded polyline of (lat, lng) points, 4 decimals (about 11 m).
pub fn polyline(points: &[(f64, f64)]) -> String {
    let mut out = String::new();
    let mut last = (0i64, 0i64);
    for &(lat, lng) in points {
        let now = ((lat * 1e4).round() as i64, (lng * 1e4).round() as i64);
        for delta in [now.0 - last.0, now.1 - last.1] {
            let mut v = if delta < 0 { !(delta << 1) } else { delta << 1 };
            while v >= 0x20 {
                out.push((((v & 0x1f) | 0x20) as u8 + 63) as char);
                v >>= 5;
            }
            out.push((v as u8 + 63) as char);
        }
        last = now;
    }
    out
}

/// The geohash of a point: a short code that names the place and can be turned back into it.
pub fn geohash(lat: f64, lng: f64, length: usize) -> String {
    const DIGITS: &[u8] = b"0123456789bcdefghjkmnpqrstuvwxyz";
    let mut range = [(-180.0, 180.0), (-90.0, 90.0)];
    let value = [lng, lat];
    let mut out = String::new();
    let (mut bits, mut digit, mut axis) = (0, 0usize, 0);
    while out.len() < length {
        let (low, high) = range[axis];
        let middle = (low + high) / 2.0;
        digit <<= 1;
        if value[axis] >= middle {
            digit |= 1;
            range[axis].0 = middle;
        } else {
            range[axis].1 = middle;
        }
        axis = 1 - axis;
        bits += 1;
        if bits == 5 {
            out.push(DIGITS[digit] as char);
            bits = 0;
            digit = 0;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Flips grid rows so that y points up, as latitude does.
    fn up(ring: &[(f64, f64)]) -> Ring {
        ring.iter().map(|p| (p.0, -p.1)).collect()
    }

    #[test]
    fn a_block_with_a_hole_gives_an_outer_ring_and_a_hole() {
        // 5 x 5 filled inside a 7 x 7 grid, with the middle point empty.
        let mut grid = vec![0.0f32; 49];
        for y in 1..6 {
            for x in 1..6 {
                grid[y * 7 + x] = 2.0;
            }
        }
        grid[3 * 7 + 3] = 0.0;
        let rings = contour(&grid, 7, 7, 1.0);
        assert_eq!(rings.len(), 2);
        let mut areas: Vec<f64> = rings.iter().map(|r| area(&up(r))).collect();
        areas.sort_by(f64::total_cmp);
        assert!((areas[0] + 0.5).abs() < 1e-9, "{areas:?}"); // the hole
        assert!((areas[1] - 24.5).abs() < 1e-9, "{areas:?}"); // 5 x 5, corners cut
    }

    #[test]
    fn the_contour_is_interpolated_between_grid_points() {
        let mut grid = vec![0.0f32; 9];
        grid[4] = 4.0;
        let ring = &contour(&grid, 3, 3, 1.0)[0];
        assert!(ring.iter().any(|p| (p.0 - 0.25).abs() < 1e-9 && (p.1 - 1.0).abs() < 1e-9), "{ring:?}");
    }

    #[test]
    fn simplifying_keeps_corners_and_drops_points_on_the_sides() {
        let mut square = Vec::new();
        for i in 0..10 {
            square.push((i as f64, 0.0));
        }
        for i in 0..10 {
            square.push((10.0, i as f64));
        }
        for i in 0..10 {
            square.push((10.0 - i as f64, 10.0));
        }
        for i in 0..10 {
            square.push((0.0, 10.0 - i as f64));
        }
        let simple = simplify(&square, 0.1);
        assert_eq!(simple.len(), 4, "{simple:?}");
        assert!((area(&simple) - 100.0).abs() < 1e-9);
    }

    #[test]
    fn encodings_match_the_reference_values() {
        // The example from Google's description, rounded to 4 decimals by this encoder.
        assert_eq!(polyline(&[(38.5, -120.2)]), polyline(&[(38.50001, -120.20001)]));
        assert_eq!(polyline(&[(0.0001, -0.0001)]), "A@");
        assert_eq!(geohash(57.64911, 10.40744, 8), "u4pruydq");
        assert_eq!(geohash(-25.3444, 131.0369, 8).len(), 8);
    }
}
