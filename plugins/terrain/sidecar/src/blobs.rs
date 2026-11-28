//! Which parts of one 1 degree tile stick out from their surroundings, as outlines.
//!
//! A cell stands out when it rises well above the land within `SURROUNDINGS`, measured against
//! how high the neighbouring summits already reach:
//!
//!   median = the typical height around
//!   summit = the typical neighbouring summit: the median of the highest points of the
//!            ~4.4 km blocks around
//!   score  = (height - median) / max(MIN_STANDOUT, SUMMIT_FACTOR * (summit - median))
//!
//! On flat land summits barely top the median, so `MIN_STANDOUT` decides and a 100 m hill counts.
//! Among mountains a cell has to top the typical summit: a 4 km peak among 4 km peaks does not
//! count, a 3 km one among 2 km peaks does.
//!
//! The result depends on the elevation data alone, never on which locations asked for it.

use crate::config::*;
use crate::dem::{Cell, METRES_PER_DEGREE};
use crate::outline::{self, Ring};
use crate::pyramid::{Raster, Tile};
use rayon::prelude::*;
use serde::Serialize;

/// One thing that sticks out.
#[derive(Serialize, Clone, Debug)]
pub struct Blob {
    /// "t1_" and the geohash of the highest point.
    #[serde(rename = "i")]
    pub id: String,
    /// Metres the highest-standing cell rises above its surroundings' median.
    #[serde(rename = "h")]
    pub height: i32,
    /// Outline rings as encoded polylines; clockwise ones are holes.
    #[serde(rename = "o")]
    pub outline: Vec<String>,
    /// Rings around the parts that reach the higher colours (config.rs).
    #[serde(rename = "m", skip_serializing_if = "Vec::is_empty")]
    pub orange: Vec<String>,
    #[serde(rename = "r", skip_serializing_if = "Vec::is_empty")]
    pub red: Vec<String>,
    /// A blob with purple parts is a landmark.
    #[serde(rename = "p", skip_serializing_if = "Vec::is_empty")]
    pub purple: Vec<String>,
    /// The highest point, (lat, lng). The id holds the same; only tests read it here.
    #[serde(skip)]
    #[allow(dead_code)]
    pub peak: (f64, f64),
    /// The outline's points, (lat, lng).
    #[serde(skip)]
    pub points: Vec<(f64, f64)>,
}

/// One value per block of a tile.
struct Blocks {
    w: usize,
    h: usize,
    data: Vec<f32>,
}

impl Blocks {
    /// `rows` rows of blocks over a tile, each folded from its pixels.
    fn of(full: &Raster, rows: usize, start: f64, fold: impl Fn(f64, f64) -> f64) -> (Blocks, Vec<u32>) {
        let w = (full.w * rows / full.h).max(1);
        let mut values = vec![start; w * rows];
        let mut count = vec![0u32; w * rows];
        for y in 0..full.h {
            for x in 0..full.w {
                let i = y * rows / full.h * w + x * w / full.w;
                values[i] = fold(values[i], full.at(x, y) as f64);
                count[i] += 1;
            }
        }
        let data = values.into_iter().map(|v| v as f32).collect();
        (Blocks { w, h: rows, data }, count)
    }

    /// The value at a point inside `cell`'s tile.
    fn at(&self, cell: Cell, lat: f64, lng: f64) -> f32 {
        let y = (((cell.south + 1) as f64 - lat) * self.h as f64) as usize;
        let x = (crate::dem::wrap_lon(lng - cell.west as f64) * self.w as f64) as usize;
        self.data[y.min(self.h - 1) * self.w + x.min(self.w - 1)]
    }
}

/// What a tile contributes to the surroundings of its neighbourhood, a few tens of kilobytes.
pub struct Coarse {
    /// Mean heights of ~740 m blocks.
    mean: Blocks,
    /// Highest points of ~4.4 km blocks.
    summits: Blocks,
}

impl Coarse {
    pub fn of(tile: &Tile) -> Coarse {
        let full = &tile.levels[0];
        let (mut mean, count) = Blocks::of(full, MEAN_ROWS, 0.0, |sum, v| sum + v);
        for (v, n) in mean.data.iter_mut().zip(count) {
            *v /= n.max(1) as f32;
        }
        let (summits, _) = Blocks::of(full, SUMMIT_ROWS, f64::MIN, f64::max);
        Coarse { mean, summits }
    }
}

/// The surroundings' median height and typical summit on a grid of `NODES` + 1 points a side.
/// Points on a shared tile edge come out the same from either tile.
pub struct Surroundings {
    median: Vec<f32>,
    summit: Vec<f32>,
}

impl Surroundings {
    /// `coarse` gives the averaged tile of a cell, None for open sea.
    pub fn of<'a>(cell: Cell, coarse: impl Fn(Cell) -> Option<&'a Coarse> + Sync) -> Surroundings {
        // Offsets, in blocks, of the blocks within the circle.
        let circle = |block: f64| -> Vec<(f64, f64)> {
            let radius = SURROUNDINGS / block;
            let reach = radius.ceil() as i64;
            (-reach..=reach)
                .flat_map(|y| (-reach..=reach).map(move |x| (x as f64, y as f64)))
                .filter(|(x, y)| x * x + y * y <= radius * radius + 0.5)
                .collect()
        };
        let metres = |rows: usize| METRES_PER_DEGREE / rows as f64;
        let ground = circle(metres(MEAN_ROWS));
        let tops = circle(metres(SUMMIT_ROWS));
        let (median, summit): (Vec<f32>, Vec<f32>) = (0..(NODES + 1) * (NODES + 1))
            .into_par_iter()
            .map(|node| {
                let lat = (cell.south + 1) as f64 - (node / (NODES + 1)) as f64 / NODES as f64;
                let lng = cell.west as f64 + (node % (NODES + 1)) as f64 / NODES as f64;
                // The middle value of the blocks around the node; open sea is 0.
                let middle = |offsets: &[(f64, f64)], rows: usize, read: &dyn Fn(&Coarse, Cell, f64, f64) -> f32| {
                    let step_lat = metres(rows) / METRES_PER_DEGREE;
                    let step_lng = step_lat / lat.to_radians().cos().max(0.02);
                    let mut values: Vec<f32> = offsets
                        .iter()
                        .map(|&(x, y)| {
                            // Nudged off exact tile edges, the same way from either side.
                            let at_lat = (lat + y * step_lat - 1e-9).clamp(-89.999, 89.999);
                            let at_lng = crate::dem::wrap_lon(lng + x * step_lng + 1e-9);
                            let there = Cell::of(at_lat, at_lng);
                            coarse(there).map_or(0.0, |c| read(c, there, at_lat, at_lng))
                        })
                        .collect();
                    let k = (values.len() - 1) / 2;
                    *values.select_nth_unstable_by(k, f32::total_cmp).1
                };
                (
                    middle(&ground, MEAN_ROWS, &|c, there, a, o| c.mean.at(there, a, o)),
                    middle(&tops, SUMMIT_ROWS, &|c, there, a, o| c.summits.at(there, a, o)),
                )
            })
            .unzip();
        Surroundings { median, summit }
    }

    /// (median, summit) at a fraction (east, south) of the tile.
    fn at(&self, fx: f64, fy: f64) -> (f64, f64) {
        let x = ((fx * NODES as f64) as usize).min(NODES - 1);
        let y = ((fy * NODES as f64) as usize).min(NODES - 1);
        let (tx, ty) = (fx * NODES as f64 - x as f64, fy * NODES as f64 - y as f64);
        let read = |g: &[f32]| {
            let v = |x: usize, y: usize| g[y * (NODES + 1) + x] as f64;
            (v(x, y) * (1.0 - tx) + v(x + 1, y) * tx) * (1.0 - ty)
                + (v(x, y + 1) * (1.0 - tx) + v(x + 1, y + 1) * tx) * ty
        };
        (read(&self.median), read(&self.summit))
    }
}

/// The connected groups (diagonals included) of cells scoring at least 1.
fn components(score: &[f32], w: usize, h: usize) -> Vec<Vec<usize>> {
    let mut seen = vec![false; w * h];
    let mut found = Vec::new();
    for start in 0..w * h {
        if seen[start] || score[start] < 1.0 {
            continue;
        }
        seen[start] = true;
        let mut cells = vec![start];
        let mut done = 0;
        while done < cells.len() {
            let (cx, cy) = (cells[done] % w, cells[done] / w);
            done += 1;
            for y in cy.saturating_sub(1)..=(cy + 1).min(h - 1) {
                for x in cx.saturating_sub(1)..=(cx + 1).min(w - 1) {
                    let n = y * w + x;
                    if !seen[n] && score[n] >= 1.0 {
                        seen[n] = true;
                        cells.push(n);
                    }
                }
            }
        }
        found.push(cells);
    }
    found
}

/// All blobs of one tile.
pub fn find(tile: &Tile, around: &Surroundings) -> Vec<Blob> {
    // Pairs of pixels: about 180 m cells. The max keeps sharp crests.
    let grid: Raster = tile.levels[0].max_pooled(CELL_FACTOR);
    let (w, h) = (grid.w, grid.h);
    let mut above = vec![0.0f32; w * h];
    let mut score = vec![0.0f32; w * h];
    for y in 0..h {
        for x in 0..w {
            let (median, summit) = around.at((x as f64 + 0.5) / w as f64, (y as f64 + 0.5) / h as f64);
            let rise = grid.at(x, y) as f64 - median;
            above[y * w + x] = rise as f32;
            score[y * w + x] = (rise / MIN_STANDOUT.max(SUMMIT_FACTOR * (summit - median))) as f32;
        }
    }

    let middle = (tile.south as f64 + 0.5).to_radians().cos().max(0.02);
    let cell_x = grid.dx * METRES_PER_DEGREE * middle;
    let cell_y = grid.dy * METRES_PER_DEGREE;
    let cell_area = cell_x * cell_y;

    components(&score, w, h)
        .into_iter()
        .filter_map(|cells| {
            let size = cells.len() as f64 * cell_area;
            let best = cells.iter().map(|&c| score[c]).fold(0.0f32, f32::max);
            // Specks only count when they clearly stand out.
            if size < MIN_AREA || (size < SMALL_AREA && best < SMALL_SCORE) {
                return None;
            }
            let (min_x, max_x) = cells.iter().map(|c| c % w).fold((w, 0), |a, v| (a.0.min(v), a.1.max(v)));
            let (min_y, max_y) = cells.iter().map(|c| c / w).fold((h, 0), |a, v| (a.0.min(v), a.1.max(v)));
            // The blob's own scores in a box with an empty border, so every ring closes.
            let (bw, bh) = (max_x - min_x + 3, max_y - min_y + 3);
            let boxed = |value: &dyn Fn(usize) -> f32| {
                let mut field = vec![0.0f32; bw * bh];
                for &c in &cells {
                    field[(c / w - min_y + 1) * bw + (c % w - min_x + 1)] = value(c);
                }
                field
            };
            // Grid box coordinates to metres (north up) and back to (lat, lng).
            let place = |p: (f64, f64)| {
                let lat = grid.north - (p.1 - 1.0 + min_y as f64) * grid.dy;
                let lng = grid.west + (p.0 - 1.0 + min_x as f64) * grid.dx;
                (lat, crate::dem::wrap_lon(lng))
            };
            // The contour where `field` reaches 1, thinned.
            let rings = |field: &[f32], min_hole: f64, min_outer: f64| -> Vec<Ring> {
                outline::contour(field, bw, bh, 1.0)
                    .into_iter()
                    .filter_map(|ring| {
                        let metres: Ring = ring.iter().map(|p| (p.0 * cell_x, -p.1 * cell_y)).collect();
                        let signed = outline::area(&metres);
                        let wanted = if signed > 0.0 { signed >= min_outer } else { -signed >= min_hole };
                        let thin = outline::simplify(&metres, TOLERANCE);
                        (wanted && thin.len() >= 3).then(|| thin.iter().map(|p| (p.0 / cell_x, -p.1 / cell_y)).collect())
                    })
                    .collect()
            };
            let encode = |ring: &Ring| outline::polyline(&ring.iter().map(|&p| place(p)).collect::<Vec<_>>());
            let outer = rings(&boxed(&|c| score[c]), MIN_HOLE, 0.0);
            if outer.is_empty() {
                return None;
            }
            // A cell reaches a colour when it has both the score and the height for it.
            let colour = |(least_score, least_rise): (f32, f32)| -> Vec<String> {
                let reached = |c: usize| (score[c] / least_score).min(above[c] / least_rise);
                if !cells.iter().any(|&c| reached(c) >= 1.0) {
                    return Vec::new();
                }
                rings(&boxed(&reached), MIN_HOLE, MIN_CORE).iter().map(encode).collect()
            };
            let highest = *cells.iter().max_by(|&&a, &&b| grid.data[a].total_cmp(&grid.data[b]).then(b.cmp(&a)))?;
            let peak = (
                grid.north - (highest / w) as f64 * grid.dy,
                crate::dem::wrap_lon(grid.west + (highest % w) as f64 * grid.dx),
            );
            Some(Blob {
                id: format!("t1_{}", outline::geohash(peak.0, peak.1, 8)),
                height: cells.iter().map(|&c| above[c]).fold(0.0f32, f32::max).round() as i32,
                points: outer.iter().flatten().map(|&p| place(p)).collect(),
                outline: outer.iter().map(encode).collect(),
                orange: colour(ORANGE),
                red: colour(RED),
                purple: colour(PURPLE),
                peak,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dem::synthetic;
    use crate::polar::tests::distance;

    const HOME: Cell = Cell { south: 0, west: 0 };

    fn blobs_of(height: impl Fn(f64, f64) -> f64) -> Vec<Blob> {
        let tile = synthetic(HOME, 1200, 1200, &height);
        let coarse = Coarse::of(&tile);
        // The neighbours continue the same land.
        let neighbours: Vec<(Cell, Coarse)> = (-1..=1)
            .flat_map(|s| (-1..=1).map(move |w| Cell { south: s, west: w }))
            .map(|c| (c, Coarse::of(&synthetic(c, 1200, 1200, &height))))
            .collect();
        let around = Surroundings::of(HOME, |c| {
            if c == HOME {
                Some(&coarse)
            } else {
                neighbours.iter().find(|n| n.0 == c).map(|n| &n.1)
            }
        });
        find(&tile, &around)
    }

    /// A round hill with a flat top: `high` metres within `top` metres, falling to 0 at `foot`.
    fn hill(at: (f64, f64), high: f64, top: f64, foot: f64) -> impl Fn(f64, f64) -> f64 {
        move |lat, lng| high * ((foot - distance((lat, lng), at)) / (foot - top)).clamp(0.0, 1.0)
    }

    #[test]
    fn a_100_m_hill_on_flat_land_is_found_with_its_shape_and_place() {
        let h = hill((0.5, 0.5), 100.0, 300.0, 900.0);
        let found = blobs_of(|lat, lng| 200.0 + h(lat, lng));
        assert_eq!(found.len(), 1, "{found:?}");
        let blob = &found[0];
        assert!((blob.height - 100).abs() <= 3, "{}", blob.height);
        assert!(distance(blob.peak, (0.5, 0.5)) < 500.0, "{:?}", blob.peak);
        // The outline runs where the hill is 60 m up, about 540 m from the middle.
        for &p in &blob.points {
            let d = distance(p, (0.5, 0.5));
            assert!((350.0..800.0).contains(&d), "{d}");
        }
        // Too low for the higher colours, however much it stands out of the flat.
        assert!(blob.orange.is_empty() && blob.red.is_empty() && blob.purple.is_empty());
        assert!(blob.id.starts_with("t1_") && blob.id.len() == 11);
    }

    #[test]
    fn the_higher_colours_need_both_contrast_and_height() {
        // On flat land the score is high for all three; the height decides the colour.
        let colours = |high: f64| {
            let h = hill((0.5, 0.5), high, 500.0, 1_500.0);
            let found = blobs_of(h);
            assert_eq!(found.len(), 1);
            let b = &found[0];
            [!b.orange.is_empty(), !b.red.is_empty(), !b.purple.is_empty()]
        };
        assert_eq!(colours(120.0), [false, false, false]);
        assert_eq!(colours(220.0), [true, false, false]);
        assert_eq!(colours(450.0), [true, true, true]);
    }

    #[test]
    fn flat_land_and_low_bumps_give_nothing() {
        assert!(blobs_of(|_, _| 350.0).is_empty());
        let h = hill((0.5, 0.5), 40.0, 300.0, 900.0);
        assert!(blobs_of(|lat, lng| 200.0 + h(lat, lng)).is_empty());
    }

    #[test]
    fn a_flat_topped_hill_is_filled_in() {
        let h = hill((0.5, 0.5), 300.0, 2_000.0, 2_500.0);
        let found = blobs_of(|lat, lng| h(lat, lng));
        assert_eq!(found.len(), 1);
        // One outer ring and no hole.
        assert_eq!(found[0].outline.len(), 1);
    }

    #[test]
    fn only_the_peak_that_tops_its_neighbours_counts_among_mountains() {
        // Peaks about every 4 km, all 2000 m, and one that reaches 3500 m.
        let tall = hill((0.5, 0.5), 3_500.0, 0.0, 2_500.0);
        let found = blobs_of(|lat, lng| {
            let waves = (lat * 180.0).sin() * (lng * 180.0).sin();
            (1_000.0 + 1_000.0 * waves).max(tall(lat, lng))
        });
        assert_eq!(found.len(), 1, "{} blobs", found.len());
        assert!(distance(found[0].peak, (0.5, 0.5)) < 1_000.0, "{:?}", found[0].peak);
    }
}
