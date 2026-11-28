//! Ray casting around one location.

use crate::config::*;
use crate::dem::{wrap_lon, Mosaic, METRES_PER_DEGREE};
use rayon::prelude::*;

/// Curvature minus refraction: how far a point `d` metres away drops, per square metre.
pub const DROP_COEFFICIENT: f64 = (1.0 - REFRACTION_K) / (2.0 * EARTH_RADIUS);

/// How far a point `d` metres away appears lowered by curvature, less refraction.
pub fn drop(d: f64) -> f64 {
    d * d * DROP_COEFFICIENT
}

/// Degrees above horizontal of a height `z` at distance `d` seen from height `z_eye`.
pub fn elevation_angle(z: f64, d: f64, z_eye: f64) -> f64 {
    ((z - drop(d) - z_eye) / d).atan().to_degrees()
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

/// Sample distances out to `reach`, each with the step that led to it: fixed in the near field,
/// then growing geometrically.
pub fn schedule(reach: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    let mut d = 0.0;
    while d < reach {
        let mut next = if d < NEAR_REACH { d + NEAR_STEP } else { d * (1.0 + FAR_GROWTH) };
        if next > reach {
            next = reach;
        }
        out.push((next, next - d));
        d = next;
    }
    out
}

/// The coarsest level whose pixel is no larger than the step; `pixel` is the full-resolution
/// pixel's larger side in metres.
pub fn level_for(step: f64, pixel: f64) -> usize {
    (1..LEVEL_FACTORS.len())
        .rev()
        .find(|&l| pixel * LEVEL_FACTORS[l] as f64 <= step)
        .unwrap_or(0)
}

/// The top of the horizon in one direction.
#[derive(Clone, Copy, Debug, Default)]
pub struct Point {
    /// Degrees above horizontal.
    pub angle: f64,
    /// Metres.
    pub dist: f64,
    /// Metres above sea level.
    pub z: f64,
}

pub fn cast_ray(m: &Mosaic, lat: f64, lon: f64, z_eye: f64, az: f64, steps: &[(f64, f64)]) -> Point {
    let mut horizon = Point { angle: f64::MIN, ..Point::default() };
    for &(d, step) in steps {
        let (p_lat, p_lon) = destination(lat, lon, az, d);
        let z = match m.tile_at(p_lat, p_lon) {
            Some(tile) => {
                let r = &tile.levels[0];
                let pixel = (r.dy.max(r.dx * p_lat.to_radians().cos())) * METRES_PER_DEGREE;
                m.sample(p_lat, p_lon, level_for(step, pixel))
            }
            // No data is the sea.
            None => 0.0,
        };
        let angle = elevation_angle(z, d, z_eye);
        if angle >= horizon.angle {
            horizon = Point { angle, dist: d, z };
        }
    }
    horizon
}

/// The horizon, azimuth `i * 360 / AZIMUTHS`. Nothing closer than `NEAR_CLEARANCE` is looked at.
pub fn cast(m: &Mosaic, lat: f64, lon: f64, z_eye: f64, reach: f64) -> Vec<Point> {
    let steps: Vec<_> = schedule(reach).into_iter().filter(|s| s.0 >= NEAR_CLEARANCE).collect();
    (0..AZIMUTHS)
        .into_par_iter()
        .map(|i| cast_ray(m, lat, lon, z_eye, i as f64 * 360.0 / AZIMUTHS as f64, &steps))
        .collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::dem::{synthetic, Cell};

    /// Great-circle distance in metres.
    pub fn distance(a: (f64, f64), b: (f64, f64)) -> f64 {
        let (la, lb) = (a.0.to_radians(), b.0.to_radians());
        let h = ((lb - la) / 2.0).sin().powi(2)
            + la.cos() * lb.cos() * ((b.1 - a.1).to_radians() / 2.0).sin().powi(2);
        2.0 * EARTH_RADIUS * h.sqrt().asin()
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
    fn curvature_and_refraction() {
        assert!((DROP_COEFFICIENT - 6.83e-8).abs() < 1e-10);
        assert!((drop(10_000.0) - 6.83).abs() < 0.01);
        assert!((drop(100_000.0) - 683.0).abs() < 1.0);
        assert!((elevation_angle(1000.0 + drop(20_000.0), 20_000.0, 0.0) - 2.8624).abs() < 0.001);
    }

    #[test]
    fn the_schedule_and_the_levels() {
        let steps = schedule(50_000.0);
        assert_eq!(steps.iter().filter(|s| s.0 <= 5_000.0).count(), 166);
        assert_eq!(steps.last().unwrap().0, 50_000.0);
        assert!(steps.len() > 400 && steps.len() < 500, "{}", steps.len());
        let level_at = |d: f64| {
            let s = steps.iter().find(|s| s.0 >= d).unwrap();
            level_for(s.1, 92.7)
        };
        assert_eq!([level_at(1_000.0), level_at(20_000.0), level_at(45_000.0)], [0, 0, 1]);
    }

    #[test]
    fn a_cone_at_a_known_distance_gives_the_expected_angle() {
        let viewer = (0.5, 0.5);
        for km in [3.0, 20.0] {
            let summit = destination(viewer.0, viewer.1, 90.0, km * 1000.0);
            let m = Mosaic::new([synthetic(Cell { south: 0, west: 0 }, 3600, 3600, cone(summit))]);
            let z_eye = 102.5;
            let horizon = cast(&m, viewer.0, viewer.1, z_eye, 40_000.0);
            let top = horizon[180];
            let expected = elevation_angle(600.0, km * 1000.0, z_eye);
            assert!((top.angle - expected).abs() < 0.25, "{km} km: {} vs {expected}", top.angle);
            assert!((top.dist - km * 1000.0).abs() < 250.0, "{}", top.dist);
            assert!(horizon[540].angle < 0.0, "nothing to the west");
        }
    }

    #[test]
    fn non_square_pixels_at_high_latitude_keep_bearings_and_distances() {
        // Twice as many degrees per column as per row, as the tiles have between 60 and 70.
        let viewer = (63.5, 25.5);
        let summit = destination(viewer.0, viewer.1, 90.0, 4_000.0);
        let m = Mosaic::new([synthetic(Cell { south: 63, west: 25 }, 1800, 3600, cone(summit))]);
        let horizon = cast(&m, viewer.0, viewer.1, 102.5, 5_000.0);
        let best = (0..horizon.len())
            .max_by(|&a, &b| horizon[a].angle.total_cmp(&horizon[b].angle))
            .unwrap();
        assert!((best as f64 * 0.5 - 90.0).abs() <= 1.0, "{best}");
        assert!((horizon[best].dist - 4_000.0).abs() < 100.0);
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
        let horizon = cast(&m, viewer.0, viewer.1, 102.5, 30_000.0);
        assert!(horizon[180].angle > 0.8, "{}", horizon[180].angle);
        assert!((horizon[180].dist - 20_000.0).abs() < 300.0);
    }

    #[test]
    fn the_sea_is_flat_at_zero_and_not_an_obstacle() {
        // Land at 20 m in one tile, no tile (sea) to the east of it.
        let m = Mosaic::new([synthetic(Cell { south: 0, west: 0 }, 600, 600, |_, _| 20.0)]);
        let ray = cast_ray(&m, 0.5, 0.99, 22.5, 90.0, &schedule(20_000.0));
        assert!(ray.angle < 0.0, "{}", ray.angle);
    }

    #[test]
    fn a_wall_beside_the_camera_does_not_hide_the_mountains() {
        let viewer = (0.5, 0.5);
        let far = destination(viewer.0, viewer.1, 90.0, 8_000.0);
        // A 60 m bank (canopy, roof or coarse slope) all round, 30 to 150 m away.
        let m = Mosaic::new([synthetic(Cell { south: 0, west: 0 }, 3600, 3600, move |lat, lon| {
            let d = distance((lat, lon), viewer);
            let bank = if (30.0..150.0).contains(&d) { 60.0 } else { 0.0 };
            bank + cone(far)(lat, lon)
        })]);
        let horizon = cast(&m, viewer.0, viewer.1, 102.5, 20_000.0);
        assert!((horizon[180].dist - 8_000.0).abs() < 200.0, "{:?}", horizon[180]);
        assert!(horizon.iter().all(|p| p.dist >= NEAR_CLEARANCE));
    }
}
