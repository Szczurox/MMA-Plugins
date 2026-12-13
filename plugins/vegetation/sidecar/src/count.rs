//! What one location's pixels say: its WorldCover classes; its canopy pixels by height close to it;
//! and, for each compass direction, how much of the view the canopy takes away out to a few
//! hundred metres (sight lines traced over the canopy heights). Pure.

use crate::fetch::Packed;
use crate::grid::{BlockId, Circle, Kind, Piece};
use flate2::read::ZlibDecoder;
use std::collections::HashMap;
use std::io::Read;

/// The highest class number plus one.
pub const CODES: usize = 101;
/// Compass directions: north, north-east, east, ... clockwise, each centred on its bearing.
pub const DIRECTIONS: usize = 8;
/// Sight lines per direction, spread evenly over this many degrees either side of its bearing.
const RAYS: usize = 9;
const SPREAD: f64 = 20.0;
/// The camera's height above the ground, metres (as in the Terrain plugin).
const EYE: f64 = 2.5;
/// Canopy closer than this is not looked at (the road and its verge), and the step along a ray.
const START: f64 = 3.0;
const STEP: f64 = 1.5;
/// Where a crown starts, as a share of its tree's height: a sight line passes below it (the height
/// map has only the tops, and trunks are thin). Eucalypts of open woodland are the example: their
/// crowns start about halfway up, and the view goes under and between them.
const CROWN: f64 = 0.7;
/// How much a metre of crown takes away of what is seen through it: a line that spends `L` metres
/// inside crowns keeps `exp(-OPACITY * L)` of its view. Leaves and branches let light through, so
/// one tree (5 to 10 m across) hides about half and 30 m of woodland nearly all.
const OPACITY: f64 = 0.15;
/// The angles above the horizontal, in degrees, that a direction's view is judged at. The same list
/// is in the Terrain plugin (`RAY_ANGLES`): change both.
pub const ANGLES: [f64; 9] = [0.5, 1.0, 2.0, 3.0, 5.0, 8.0, 13.0, 20.0, 35.0];

/// Where to look for one location.
pub struct Plan {
    pub id: i64,
    pub classes: Vec<Piece>,
    pub canopy: Vec<Piece>,
    /// The canopy circle's centre, in canopy pixels, and how many metres a canopy pixel is here.
    pub centre: (f64, f64),
    pub metres: f64,
    /// The radius the canopy is counted in, and the distance sight lines are traced to, in pixels.
    pub near_px: f64,
    pub reach_px: f64,
}

/// `trees` metres around the point count as its tree cover; sight lines are traced `reach` metres.
pub fn plan(id: i64, lat: f64, lng: f64, land: f64, trees: f64, reach: f64) -> Plan {
    let classes = crate::grid::classes_circle(lat, lng, land);
    let Circle { spans, x, y } = crate::grid::canopy_circle(lat, lng, trees.max(reach));
    let metres = crate::grid::canopy_metres_per_pixel(lat);
    Plan {
        id,
        classes: crate::grid::pieces(Kind::Classes, &classes.spans),
        canopy: crate::grid::pieces(Kind::Canopy, &spans),
        centre: (x, y),
        metres,
        near_px: trees / metres,
        reach_px: reach / metres,
    }
}

/// How the pixels are counted.
#[derive(Clone, Copy)]
pub struct Rules {
    /// Canopy pixels at least this high count as trees, and as low vegetation from `low`.
    pub tree: f64,
    pub low: f64,
}

pub struct Counts {
    pub id: i64,
    /// Class number and pixels, for the classes that have any.
    pub classes: Vec<[u32; 2]>,
    /// None where part of the canopy circle is in a tile that does not exist.
    pub canopy: Option<Canopy>,
}

/// The view toward one direction: for each of `ANGLES`, the percent of its sight lines that canopy
/// blocks at that angle above the horizontal.
pub type Look = [u8; ANGLES.len()];

pub struct Canopy {
    pub pixels: u32,
    pub low: u32,
    pub trees: u32,
    /// The trees' heights added up.
    pub metres: u64,
    pub looks: [Look; DIRECTIONS],
}

/// The pixels of a block read as far as `needed`; None where there are none.
fn unpack(packed: &Packed, size: usize, needed: usize) -> Result<Option<Vec<u8>>, String> {
    match packed {
        Packed::Missing | Packed::Empty => Ok(None),
        Packed::Failed(e) => Err(e.clone()),
        Packed::Bytes(bytes) => {
            let mut pixels = vec![0u8; needed.min(size)];
            ZlibDecoder::new(&bytes[..]).read_exact(&mut pixels).map_err(|e| format!("unusable block: {e}"))?;
            Ok(Some(pixels))
        }
    }
}

/// The blocks of a list of pieces, and how many of each one's first bytes are read.
fn needed(pieces: &[Piece]) -> HashMap<BlockId, usize> {
    let mut out = HashMap::new();
    for p in pieces {
        let end = out.entry(p.block).or_insert(0);
        *end = (*end).max(p.start + p.length);
    }
    out
}

/// A square of canopy heights around a point, for tracing lines over.
pub struct Window {
    size: usize,
    /// The global pixel of its top left corner.
    origin: (i64, i64),
    heights: Vec<u8>,
}

impl Window {
    pub fn new(centre: (f64, f64), reach_px: f64) -> Window {
        let half = reach_px.ceil() as i64 + 2;
        Window {
            size: (2 * half + 1) as usize,
            origin: ((centre.0 - half as f64).floor() as i64, (centre.1 - half as f64).floor() as i64),
            heights: vec![0; ((2 * half + 1) * (2 * half + 1)) as usize],
        }
    }

    fn put(&mut self, x: i64, y: i64, value: u8) {
        let (wx, wy) = (x - self.origin.0, y - self.origin.1);
        if wx >= 0 && wy >= 0 && (wx as usize) < self.size && (wy as usize) < self.size {
            self.heights[wy as usize * self.size + wx as usize] = value;
        }
    }

    fn at(&self, x: f64, y: f64) -> u8 {
        let (wx, wy) = (x.floor() as i64 - self.origin.0, y.floor() as i64 - self.origin.1);
        if wx >= 0 && wy >= 0 && (wx as usize) < self.size && (wy as usize) < self.size {
            self.heights[wy as usize * self.size + wx as usize]
        } else {
            0
        }
    }

    /// For each of `ANGLES`, how much of the view (0 to 1) a sight line along `bearing` (degrees
    /// clockwise from north) loses to canopy at that angle above the camera's horizontal: the line
    /// is inside a tree when it is higher than the crown's start and lower than its top, and every
    /// metre inside takes away `OPACITY` of what is left.
    fn blocked_at_angles(&self, centre: (f64, f64), metres: f64, reach: f64, bearing: f64) -> [f64; ANGLES.len()] {
        let (sin, cos) = bearing.to_radians().sin_cos();
        let mut inside = [0.0_f64; ANGLES.len()];
        let mut distance = START;
        while distance <= reach {
            let (x, y) = (centre.0 + distance / metres * sin, centre.1 - distance / metres * cos);
            let height = self.at(x, y) as f64;
            if height > EYE {
                let low = ((CROWN * height - EYE) / distance).atan().to_degrees();
                let high = ((height - EYE) / distance).atan().to_degrees();
                for (length, &angle) in inside.iter_mut().zip(&ANGLES) {
                    if angle >= low && angle <= high {
                        *length += STEP;
                    }
                }
            }
            distance += STEP;
        }
        inside.map(|length| 1.0 - (-OPACITY * length).exp())
    }
}

/// The view toward each direction, from the canopy around a point.
pub fn looks(window: &Window, centre: (f64, f64), metres: f64, reach: f64) -> [Look; DIRECTIONS] {
    let mut out = [Look::default(); DIRECTIONS];
    for (direction, look) in out.iter_mut().enumerate() {
        let mut total = [0.0_f64; ANGLES.len()];
        for k in 0..RAYS {
            let offset = (k as f64 / (RAYS - 1) as f64 * 2.0 - 1.0) * SPREAD;
            let blocked = window.blocked_at_angles(centre, metres, reach, direction as f64 * 45.0 + offset);
            for (sum, share) in total.iter_mut().zip(blocked) {
                *sum += share;
            }
        }
        for (share, sum) in look.iter_mut().zip(total) {
            *share = (100.0 * sum / RAYS as f64).round() as u8;
        }
    }
    out
}

/// Counts one location. Fails when a block it needs could not be had.
pub fn count(plan: &Plan, blocks: &HashMap<BlockId, Packed>, rules: Rules) -> Result<Counts, String> {
    let mut classes = vec![0u32; CODES];
    let mut have: HashMap<BlockId, Option<Vec<u8>>> = HashMap::new();
    for (id, end) in needed(&plan.classes).into_iter().chain(needed(&plan.canopy)) {
        let size = (id.tile.kind.block() * id.tile.kind.block()) as usize;
        have.insert(id, unpack(&blocks[&id], size, end)?);
    }

    for p in &plan.classes {
        if let Some(pixels) = &have[&p.block] {
            for &value in &pixels[p.start..p.start + p.length] {
                if (value as usize) < CODES {
                    classes[value as usize] += 1;
                }
            }
        }
    }

    let (cx, cy) = plan.centre;
    let near = plan.near_px * plan.near_px;
    let mut window = Window::new(plan.centre, plan.reach_px);
    let mut known = true;
    let (mut pixels, mut low, mut trees, mut metres) = (0u32, 0u32, 0u32, 0u64);
    for p in &plan.canopy {
        let values = have[&p.block].as_ref().map(|v| &v[p.start..p.start + p.length]);
        let missing = matches!(blocks[&p.block], Packed::Missing);
        let dy = p.y as f64 + 0.5 - cy;
        for i in 0..p.length {
            let value = values.map_or(0, |v| v[i]);
            let gx = p.x + i as i64;
            window.put(gx, p.y, value);
            let dx = gx as f64 + 0.5 - cx;
            if dx * dx + dy * dy > near {
                continue;
            }
            pixels += 1;
            if missing {
                known = false;
            }
            if value as f64 >= rules.low {
                low += 1;
            }
            if value as f64 >= rules.tree {
                trees += 1;
                metres += value as u64;
            }
        }
    }
    let canopy = known.then(|| Canopy { pixels, low, trees, metres, looks: looks(&window, plan.centre, plan.metres, plan.reach_px * plan.metres) });

    let classes = classes.iter().enumerate().filter(|(_, &n)| n > 0).map(|(c, &n)| [c as u32, n]).collect();
    Ok(Counts { id: plan.id, classes, canopy })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;
    use std::sync::Arc;

    const RULES: Rules = Rules { tree: 2.0, low: 1.0 };

    /// Every block a plan needs, filled by `value(kind, global_x, global_y)` of its pixels.
    fn world(plan: &Plan, value: impl Fn(Kind, i64, i64) -> u8) -> HashMap<BlockId, Packed> {
        let mut out = HashMap::new();
        for p in plan.classes.iter().chain(&plan.canopy) {
            let id = p.block;
            let kind = id.tile.kind;
            let (block, across) = (kind.block(), kind.across());
            let (bx, by) = (id.index % across, id.index / across);
            let mut pixels = vec![0u8; (block * block) as usize];
            for j in 0..block {
                for i in 0..block {
                    let gx = id.tile.col * kind.tile_pixels() + bx * block + i;
                    let gy = id.tile.row * kind.tile_pixels() + by * block + j;
                    pixels[(j * block + i) as usize] = value(kind, gx, gy);
                }
            }
            let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
            z.write_all(&pixels).unwrap();
            out.insert(id, Packed::Bytes(Arc::new(z.finish().unwrap())));
        }
        out
    }

    fn plan_at(lat: f64, lng: f64) -> Plan {
        plan(1, lat, lng, 30.0, 20.0, 250.0)
    }

    #[test]
    fn open_ground_blocks_nothing() {
        let plan = plan_at(0.0, 10.0);
        let blocks = world(&plan, |kind, _, _| if kind == Kind::Classes { 30 } else { 0 });
        let c = count(&plan, &blocks, RULES).unwrap();
        let canopy = c.canopy.unwrap();
        assert_eq!(canopy.looks, [Look::default(); DIRECTIONS]);
        assert_eq!((canopy.trees, canopy.low), (0, 0));
        assert!(canopy.pixels > 500);
        assert_eq!(c.classes[0][0], 30);
        assert!((20..=45).contains(&c.classes[0][1]));
    }

    #[test]
    fn a_tree_line_to_the_east_blocks_the_east_and_not_the_west() {
        let plan = plan_at(0.0, 10.0);
        let (cx, _) = plan.centre;
        // A belt of 12 m trees from 60 m east of the point on: well outside the 20 m near circle.
        let belt = 60.0 / plan.metres;
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 + 0.5 > cx + belt { 12 } else { 0 });
        let canopy = count(&plan, &blocks, RULES).unwrap().canopy.unwrap();
        let east = canopy.looks[2];
        // The belt's top is 9.5 m above the eye, 60 m away: atan(9.5 / 60) = 9.0 degrees; its crowns
        // start at 8.4 m, 5.9 m above the eye: 5.6 degrees there, lower farther off. So the lines
        // are blocked from 2 to 5 degrees up (a long way through crowns), 8 degrees only in part
        // (a few metres through the top), and not at 13 or above, nor under 1 (out of reach).
        assert_eq!(east[2..=4], [100; 3], "{:?}", canopy.looks);
        assert!(east[5] > 30 && east[5] < 90, "{east:?}");
        assert_eq!((east[0], east[1], east[6], east[7], east[8]), (0, 0, 0, 0, 0), "{east:?}");
        assert_eq!(canopy.looks[6], Look::default());
        // The near circle (20 m) holds no trees, so the cover there is 0: only the lines see them.
        assert_eq!((canopy.trees, canopy.low), (0, 0));
        assert!(canopy.looks[1][3] > 0 && canopy.looks[3][3] > 0, "the belt is across the neighbouring directions too");
        // North's outermost lines (20 degrees off) do reach the belt, far away and so at a low angle.
        let north = canopy.looks[0];
        assert!(north[1] <= 25 && north[4..].iter().all(|&s| s == 0), "{north:?}");
    }

    #[test]
    fn a_line_passes_under_crowns_that_start_above_it() {
        let plan = plan_at(0.0, 10.0);
        let (cx, _) = plan.centre;
        // 20 m trees from 10 m east of the point on: crowns start at 14 m, 11.5 m above the eye.
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 + 0.5 > cx + 10.0 / plan.metres { 20 } else { 0 });
        let east = count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2];
        // At 10 m the crowns are 49 degrees up and the tops 60: a line 3 degrees up goes under them
        // there, but meets them from 220 m on (atan(11.5 / 220) = 3 degrees), nearly all lost.
        assert!(east[3] > 80, "{east:?}");
        // Lines up to 2 degrees are under every crown within reach (it would take 330 m).
        assert_eq!((east[0], east[1], east[2]), (0, 0, 0), "{east:?}");
    }

    #[test]
    fn scattered_trees_block_some_lines_and_the_share_says_how_many() {
        let plan = plan_at(0.0, 10.0);
        // Single 10 m trees on a grid of 20 m east of the point, 2 m wide: the lines east pass between some.
        let (cx, cy) = plan.centre;
        let m = plan.metres;
        let blocks = world(&plan, |kind, gx, gy| {
            if kind != Kind::Canopy {
                return 0;
            }
            let (east, north) = ((gx as f64 + 0.5 - cx) * m, (cy - (gy as f64 + 0.5)) * m);
            let on_grid = |v: f64| (v.rem_euclid(20.0) - 10.0).abs() < 1.5;
            if east > 15.0 && on_grid(east) && on_grid(north) { 10 } else { 0 }
        });
        let east = count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2];
        assert!(east[5] > 0 && east[5] < 100, "some lines are blocked, some are not: {east:?}");
    }

    #[test]
    fn low_bush_under_the_eye_blocks_nothing_and_trees_next_to_the_road_do() {
        let plan = plan_at(0.0, 10.0);
        let (cx, _) = plan.centre;
        // 2 m bush everywhere east: under the 2.5 m eye.
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 > cx { 2 } else { 0 });
        assert_eq!(count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2], Look::default());
        // 8 m trees from 5 m east: their tops are 48 degrees up, so every angle is blocked, from
        // the crowns (5.6 m up, 3.1 above the eye) a little way off to the tops close by.
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 + 0.5 > cx + 5.0 / plan.metres { 8 } else { 0 });
        let east = count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2];
        assert_eq!(east[1..=3], [100; 3], "{east:?}");
        // The nearest crowns are passed in a few metres at a steep angle: only part is taken away.
        assert!(east[8] > 20 && east[8] < 80, "{east:?}");
    }

    #[test]
    fn trees_beyond_the_reach_are_not_seen() {
        let plan = plan_at(0.0, 10.0);
        let (cx, _) = plan.centre;
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 + 0.5 > cx + 240.0 / plan.metres { 30 } else { 0 });
        let east = count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2];
        // From 240 m: the line straight east reaches it, those angled away are past 250 m by then
        // (30 m trees: crowns start at 21 m, 4.4 degrees up there, tops 6.5).
        assert!(east[4] > 0 && east[4] < 100, "{east:?}");
        let plan = plan_at(0.0, 10.0);
        let blocks = world(&plan, |kind, gx, _| if kind == Kind::Canopy && gx as f64 + 0.5 > cx + 260.0 / plan.metres { 30 } else { 0 });
        assert_eq!(count(&plan, &blocks, RULES).unwrap().canopy.unwrap().looks[2], Look::default());
    }

    #[test]
    fn tree_cover_is_counted_within_the_near_circle_only() {
        let plan = plan_at(0.0, 10.0);
        let (cx, cy) = plan.centre;
        // Trees (8 m) in a disc of 10 m around the point only.
        let m = plan.metres;
        let blocks = world(&plan, |kind, gx, gy| {
            let (dx, dy) = ((gx as f64 + 0.5 - cx) * m, (gy as f64 + 0.5 - cy) * m);
            if kind == Kind::Canopy && dx * dx + dy * dy < 100.0 { 8 } else { 0 }
        });
        let canopy = count(&plan, &blocks, RULES).unwrap().canopy.unwrap();
        let share = canopy.trees as f64 / canopy.pixels as f64;
        assert!((share - 0.25).abs() < 0.03, "a 10 m disc is a quarter of a 20 m one: {share}");
        assert_eq!(canopy.metres, canopy.trees as u64 * 8);
    }

    #[test]
    fn missing_and_empty_tiles() {
        let plan = plan_at(0.0, 10.0);
        // Canopy tile missing: unknown, though the classes are counted.
        let mut blocks = world(&plan, |kind, _, _| if kind == Kind::Classes { 50 } else { 0 });
        for p in &plan.canopy {
            blocks.insert(p.block, Packed::Missing);
        }
        let c = count(&plan, &blocks, RULES).unwrap();
        assert!(c.canopy.is_none());
        assert_eq!(c.classes[0][0], 50);
        // No pixels stored for the canopy block: sparse, so height 0, still known.
        for p in &plan.canopy {
            blocks.insert(p.block, Packed::Empty);
        }
        let canopy = count(&plan, &blocks, RULES).unwrap().canopy.unwrap();
        assert!(canopy.pixels > 500);
        assert_eq!((canopy.trees, canopy.low, canopy.looks), (0, 0, [Look::default(); DIRECTIONS]));
        // A failed block fails the location.
        for p in &plan.canopy {
            blocks.insert(p.block, Packed::Failed("offline".into()));
        }
        assert!(count(&plan, &blocks, RULES).is_err());
    }

    #[test]
    fn a_circle_across_the_antimeridian_is_still_a_circle() {
        let plan = plan_at(10.0, 179.9999);
        let blocks = world(&plan, |kind, _, _| if kind == Kind::Canopy { 12 } else { 0 });
        let canopy = count(&plan, &blocks, RULES).unwrap().canopy.unwrap();
        // Trees all round: every direction is blocked from 2 to 5 degrees (under that the crowns,
        // which start at 8.4 m, are out of reach), and at least partly up to 35.
        assert!(canopy.looks.iter().all(|l| l[2..5] == [100; 3] && l[8] > 40), "{:?}", canopy.looks);
        assert_eq!(canopy.trees, canopy.pixels);
    }
}
