//! Line of sight from one place to one point, over the elevation data.

use crate::config::*;
use crate::dem::{wrap_lon, Mosaic, METRES_PER_DEGREE};

/// Curvature minus refraction: how far a point `d` metres away drops, per square metre.
pub const DROP_COEFFICIENT: f64 = (1.0 - REFRACTION_K) / (2.0 * EARTH_RADIUS);

/// How far a point `d` metres away appears lowered by curvature, less refraction.
pub fn drop(d: f64) -> f64 {
    d * d * DROP_COEFFICIENT
}

/// The point `d` metres from (lat, lon) along azimuth `az` degrees, on a sphere.
pub fn destination(lat: f64, lon: f64, az: f64, d: f64) -> (f64, f64) {
    let delta = d / EARTH_RADIUS;
    let theta = az.to_radians();
    let (sin1, cos1) = lat.to_radians().sin_cos();
    let (sin_d, cos_d) = delta.sin_cos();
    let sin2 = sin1 * cos_d + cos1 * sin_d * theta.cos();
    let east = (theta.sin() * sin_d * cos1).atan2(cos_d - sin1 * sin2);
    (sin2.asin().to_degrees(), wrap_lon(lon + east.to_degrees()))
}

/// Initial azimuth in degrees and distance in metres from `a` to `b`, on a sphere.
pub fn course(a: (f64, f64), b: (f64, f64)) -> (f64, f64) {
    let (la, lb) = (a.0.to_radians(), b.0.to_radians());
    let dlon = wrap_lon(b.1 - a.1).to_radians();
    let h = ((lb - la) / 2.0).sin().powi(2) + la.cos() * lb.cos() * (dlon / 2.0).sin().powi(2);
    let distance = 2.0 * EARTH_RADIUS * h.sqrt().min(1.0).asin();
    let az = (dlon.sin() * lb.cos()).atan2(la.cos() * lb.sin() - la.sin() * lb.cos() * dlon.cos());
    (az.to_degrees(), distance)
}

/// The coarsest level whose pixel is no larger than the step; `pixel` is the full-resolution
/// pixel's larger side in metres.
pub fn level_for(step: f64, pixel: f64) -> usize {
    (1..LEVEL_FACTORS.len())
        .rev()
        .find(|&l| pixel * LEVEL_FACTORS[l] as f64 <= step)
        .unwrap_or(0)
}

/// The height of the ground at a place: the lowest of the pixels around it. Where the data holds
/// canopy or roofs, the lowest is nearest the ground, which a camera on a road stands on.
pub fn ground(m: &Mosaic, lat: f64, lon: f64, mode: Ground) -> f64 {
    let dlat = GROUND_RADIUS / METRES_PER_DEGREE;
    let dlon = dlat / lat.to_radians().cos().max(0.02);
    let mut around = Vec::with_capacity(9);
    for i in -1..=1 {
        for j in -1..=1 {
            around.push(m.sample(lat + i as f64 * dlat, wrap_lon(lon + j as f64 * dlon), 0));
        }
    }
    around.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    match mode {
        Ground::Lowest => around[0],
        Ground::Middle => around[4],
    }
}

/// Which of the pixels around a camera stands for the ground it is on.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ground {
    /// The lowest: where the data holds canopy or roofs, the nearest to the ground.
    Lowest,
    /// The middle one: on open land the lowest of nine only follows noise and a slope's low side,
    /// which lowers the camera and hides far hills behind near ones (pano 6 of the Stirling Range
    /// benchmark saw nothing from a farm road with a clear view).
    Middle,
}

/// The height of the data at a point, from the pyramid level that suits `step`.
fn height(m: &Mosaic, lat: f64, lon: f64, step: f64) -> f64 {
    match m.tile_at(lat, lon) {
        Some(tile) => {
            let r = &tile.levels[0];
            let pixel = (r.dy.max(r.dx * lat.to_radians().cos())) * METRES_PER_DEGREE;
            m.sample(lat, lon, level_for(step, pixel))
        }
        // No data is the sea.
        None => 0.0,
    }
}

/// How sure it is, 0 to 1, that a camera at `from`, its eye at `z_eye` metres above sea level,
/// sees the ground at `to`. The data is only good to a few metres, so the answer is soft: with
/// `clearance` the lowest the sight line passes above the ground on the way, it is 1 from
/// clearance 0 up, 0 from `OCCLUDE_MARGIN` metres below the ground, and a straight slope between.
///
/// Nothing closer than `NEAR_CLEARANCE` counts as an obstacle: close by, an elevation surface
/// model is mostly canopy, roofs and coarse slope pixels, which walled the camera in on many real
/// locations. The last stretch before the target is skipped: it is the target's own slope. A
/// target nearer than both is seen.
///
/// The second number is how high the point stands above the camera's horizontal, in degrees: how
/// much trees or roofs close to the camera would have to rise to hide it.
pub fn look(m: &Mosaic, from: (f64, f64), z_eye: f64, to: (f64, f64)) -> (f64, f64) {
    let (az, d) = course(from, to);
    let last = d - TARGET_STRETCH;
    let z_target = m.sample(to.0, to.1, 0);
    // The slope of the sight line once curvature is taken off both ends.
    let slope = (z_target - drop(d) - z_eye) / d.max(1.0);
    let angle = slope.atan().to_degrees();
    if last <= NEAR_CLEARANCE {
        return (1.0, angle);
    }
    let mut clearance = f64::MAX;
    let mut r = NEAR_CLEARANCE;
    while r < last {
        let step = if r < NEAR_REACH { NEAR_STEP } else { r * FAR_GROWTH };
        let (lat, lon) = destination(from.0, from.1, az, r);
        clearance = clearance.min(z_eye + slope * r - (height(m, lat, lon, step) - drop(r)));
        // Far below the ground: nothing farther can bring it back.
        if clearance <= -OCCLUDE_MARGIN {
            return (0.0, angle);
        }
        r += step;
    }
    (((clearance + OCCLUDE_MARGIN) / OCCLUDE_MARGIN).clamp(0.0, 1.0), angle)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::dem::{synthetic, Cell};

    /// Great-circle distance in metres.
    pub fn distance(a: (f64, f64), b: (f64, f64)) -> f64 {
        course(a, b).1
    }

    /// A cone 500 m high with a 1 km base radius, on a plain at 100 m.
    pub fn cone(summit: (f64, f64)) -> impl Fn(f64, f64) -> f64 {
        move |lat, lon| 100.0 + (500.0 * (1.0 - distance((lat, lon), summit) / 1_000.0)).max(0.0)
    }

    #[test]
    fn destination_points() {
        let one_degree = METRES_PER_DEGREE;
        let (lat, lon) = destination(0.0, 0.0, 0.0, one_degree);
        assert!((lat - 1.0).abs() < 1e-9 && lon.abs() < 1e-9);
        let (lat, lon) = destination(0.0, 0.0, 90.0, one_degree);
        assert!(lat.abs() < 1e-9 && (lon - 1.0).abs() < 1e-9);
        // At 60 degrees a degree of longitude is half as long.
        let (_, lon) = destination(60.0, 0.0, 90.0, one_degree / 2.0);
        assert!((lon - 1.0).abs() < 0.001, "{lon}");
        let (_, lon) = destination(-17.0, 179.9, 90.0, 50_000.0);
        assert!(lon < -179.0, "{lon}");
        let there = destination(-25.0, 131.0, 237.0, 80_000.0);
        assert!((distance((-25.0, 131.0), there) - 80_000.0).abs() < 0.01);
    }

    #[test]
    fn course_is_the_inverse_of_destination() {
        for (lat, lon, az, d) in [(-25.0, 131.0, 237.0, 80_000.0), (63.5, 25.5, 12.0, 30_000.0), (-17.0, 179.9, 90.0, 50_000.0)] {
            let there = destination(lat, lon, az, d);
            let (back, metres) = course((lat, lon), there);
            assert!((metres - d).abs() < 0.01 && (back - az).rem_euclid(360.0).min(360.0 - (back - az).rem_euclid(360.0)) < 1e-6, "{back} {metres}");
        }
    }

    #[test]
    fn curvature_and_refraction() {
        assert!((DROP_COEFFICIENT - 6.83e-8).abs() < 1e-10);
        assert!((drop(10_000.0) - 6.83).abs() < 0.01);
        assert!((drop(100_000.0) - 683.0).abs() < 1.0);
    }

    #[test]
    fn the_levels_follow_the_step() {
        assert_eq!([level_for(45.0, 92.7), level_for(300.0, 92.7)], [0, 1]);
    }

    fn plain(cell: Cell, height: impl Fn(f64, f64) -> f64) -> Mosaic {
        Mosaic::new([synthetic(cell, 3600, 3600, height)])
    }

    #[test]
    fn a_cone_is_seen_across_a_plain_at_any_distance_within_reach() {
        let viewer = (0.5, 0.5);
        for km in [3.0, 20.0] {
            let summit = destination(viewer.0, viewer.1, 90.0, km * 1000.0);
            let m = plain(Cell { south: 0, west: 0 }, cone(summit));
            assert!(look(&m, viewer, 102.5, summit).0 > 0.99, "{km} km");
        }
    }

    #[test]
    fn a_low_bump_on_the_line_makes_it_less_sure_not_hidden() {
        let viewer = (0.5, 0.5);
        let target = destination(viewer.0, viewer.1, 90.0, 3_000.0);
        let sure = |bump: f64| {
            let m = plain(Cell { south: 0, west: 0 }, move |lat, lon| {
                let d = distance((lat, lon), viewer);
                100.0 + if (1_400.0..1_600.0).contains(&d) { bump } else { 0.0 }
            });
            look(&m, viewer, 102.5, target).0
        };
        assert!(sure(0.0) > 0.99 && sure(0.5) > 0.99, "a bump under the line costs nothing");
        let some = sure(6.0);
        assert!(some > 0.2 && some < 0.7, "{some}");
        assert!(sure(20.0) < 0.01);
    }

    #[test]
    fn a_ridge_between_hides_the_summit_and_a_gap_does_not() {
        let viewer = (0.5, 0.5);
        let summit = destination(viewer.0, viewer.1, 90.0, 20_000.0);
        let ridge_at = destination(viewer.0, viewer.1, 90.0, 10_000.0);
        // A 250 m wall across the view, 1 km thick and about 6.6 km long, in front of the summit.
        let wall = |lat: f64, lon: f64| {
            let thick = (lon - ridge_at.1).abs() * METRES_PER_DEGREE < 500.0;
            if thick && (lat - ridge_at.0).abs() < 0.03 { 250.0 } else { 0.0 }
        };
        let m = plain(Cell { south: 0, west: 0 }, |lat, lon| cone(summit)(lat, lon) + wall(lat, lon));
        assert!(look(&m, viewer, 102.5, summit).0 < 0.01, "behind the wall");
        // A viewer north of the wall's end sees past it.
        let aside = (0.6, 0.5);
        assert!(look(&m, aside, 102.5, summit).0 > 0.99, "round the end of the wall");
    }

    #[test]
    fn a_wall_beside_the_camera_does_not_hide_the_mountains() {
        let viewer = (0.5, 0.5);
        let far = destination(viewer.0, viewer.1, 90.0, 8_000.0);
        // A 60 m bank (canopy, roof or coarse slope) all round, 30 to 150 m away.
        let m = plain(Cell { south: 0, west: 0 }, move |lat, lon| {
            let d = distance((lat, lon), viewer);
            let bank = if (30.0..150.0).contains(&d) { 60.0 } else { 0.0 };
            bank + cone(far)(lat, lon)
        });
        assert!(look(&m, viewer, 102.5, far).0 > 0.99);
    }

    #[test]
    fn curvature_hides_what_is_far_and_low() {
        let viewer = (0.5, 0.5);
        // 50 km away the drop is over 170 m: a 100 m hill is below the horizon.
        let far = destination(viewer.0, viewer.1, 90.0, 50_000.0);
        let m = Mosaic::new([
            synthetic(Cell { south: 0, west: 0 }, 3600, 3600, |_, _| 0.0),
            synthetic(Cell { south: 0, west: 1 }, 3600, 3600, |lat, lon| {
                (100.0 * (1.0 - distance((lat, lon), far) / 1_000.0)).max(0.0)
            }),
        ]);
        assert!(look(&m, viewer, 2.5, far).0 < 0.01);
    }

    #[test]
    fn a_ray_crosses_the_antimeridian() {
        let viewer = (-17.5, 179.9);
        let summit = destination(viewer.0, viewer.1, 90.0, 20_000.0);
        assert!(summit.1 < -179.0);
        let m = Mosaic::new([
            synthetic(Cell { south: -18, west: 179 }, 1200, 1200, cone(summit)),
            synthetic(Cell { south: -18, west: -180 }, 1200, 1200, cone(summit)),
        ]);
        assert!(look(&m, viewer, 102.5, summit).0 > 0.99);
    }

    #[test]
    fn the_ground_is_the_lowest_or_the_middle_pixel_around() {
        // A single high pixel (a roof, a tree) at the place, flat 3 m around it.
        let m = plain(Cell { south: 0, west: 0 }, |lat, lon| if (lat - 0.5).abs() < 0.0002 && (lon - 0.5).abs() < 0.0002 { 20.0 } else { 3.0 });
        assert!(ground(&m, 0.5, 0.5, Ground::Lowest) <= 3.0 + 1e-9);
        assert!(ground(&m, 0.5, 0.5, Ground::Middle) <= 3.0 + 1e-9, "the middle of nine ignores one outlier");
        // A slope: the middle is the height here, the lowest the one downhill.
        let slope = plain(Cell { south: 0, west: 0 }, |lat, _| (lat - 0.5) * 111_195.0 * 0.1 + 50.0);
        let here = ground(&slope, 0.5, 0.5, Ground::Middle);
        let low = ground(&slope, 0.5, 0.5, Ground::Lowest);
        assert!((here - 50.0).abs() < 1.0, "{here}");
        assert!(low < here - 4.0, "{low} {here}: 90 m downhill at 10% is 9 m lower");
    }
}
