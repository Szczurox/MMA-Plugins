//! All thresholds and defaults (PLAN.md).

// --- What counts as sticking out (blobs.rs) ----------------------------------------------------

/// The surroundings a cell is compared with: this far around it, metres.
pub const SURROUNDINGS: f64 = 15_000.0;
/// A cell must rise above the median this many times as far as the typical neighbouring summit
/// does. Larger shows less in mountain regions.
pub const SUMMIT_FACTOR: f64 = 1.15;
/// And by at least this, metres. It decides on flat land.
pub const MIN_STANDOUT: f64 = 60.0;
/// The colours above plain "sticks out": (score, metres above the surroundings), both needed.
/// The height keeps a modest hill on flat land, whose score is high, out of the upper ones.
pub const ORANGE: (f32, f32) = (1.6, 130.0);
pub const RED: (f32, f32) = (2.2, 250.0);
/// Landmarks: tall and rising from much lower land.
pub const PURPLE: (f32, f32) = (4.0, 250.0);

/// Cells are this many elevation pixels wide: about 180 m.
pub const CELL_FACTOR: usize = 2;
/// Blobs smaller than this are dropped, square metres.
pub const MIN_AREA: f64 = 100_000.0;
/// Smaller than this, a blob must also reach `SMALL_SCORE`.
pub const SMALL_AREA: f64 = 400_000.0;
pub const SMALL_SCORE: f32 = 1.3;
/// Holes and inner colours smaller than these are not drawn, square metres.
pub const MIN_HOLE: f64 = 400_000.0;
pub const MIN_CORE: f64 = 100_000.0;
/// Outlines may be off by this much after thinning, metres.
pub const TOLERANCE: f64 = 130.0;

/// Blocks the surroundings are measured on, rows per tile: mean heights (~740 m) and highest
/// points (~4.4 km).
pub const MEAN_ROWS: usize = 150;
pub const SUMMIT_ROWS: usize = 25;
/// The surroundings are measured every 1/`NODES` degree and interpolated in between.
pub const NODES: usize = 50;

// --- What is of interest to a set of locations (find.rs) ---------------------------------------

/// A blob counts when a location is within this many metres per metre it stands above its
/// surroundings: a 100 m hill from 10 km, a 400 m one from 40 km.
pub const REACH_PER_METRE: f64 = 100.0;
/// Every blob counts at least this near, metres.
pub const MIN_REACH: f64 = 8_000.0;
/// The farthest anything counts, kilometres: the default and the largest the user may ask for.
pub const DEFAULT_MAX_KM: f64 = 40.0;
pub const MAX_KM: f64 = 80.0;

// --- Line of sight (polar.rs, not used yet) ----------------------------------------------------

/// Mean Earth radius, metres.
pub const EARTH_RADIUS: f64 = 6_371_000.0;
/// Atmospheric refraction coefficient.
pub const REFRACTION_K: f64 = 0.13;
/// Rays start this far out, metres. Closer than this an elevation surface model is mostly canopy,
/// roofs and coarse slope pixels, which walled the camera in on many real locations.
pub const NEAR_CLEARANCE: f64 = 300.0;
/// Rays per location (0.5 degree step).
pub const AZIMUTHS: usize = 720;
/// Fixed near-field step and reach, metres.
pub const NEAR_STEP: f64 = 30.0;
pub const NEAR_REACH: f64 = 5_000.0;
/// Beyond the near field each distance is the previous one times (1 + this).
pub const FAR_GROWTH: f64 = 0.008;

// --- Data (dem.rs, pyramid.rs) -----------------------------------------------------------------

/// Pooling factors of the pyramid levels: 90 m and 270 m pixels.
pub const LEVEL_FACTORS: [usize; 2] = [1, 3];
/// Decoded tiles kept in memory, bytes.
pub const MEMORY_CAP: usize = 500_000_000;
/// Tiles kept on disk, bytes.
pub const DISK_CAP: u64 = 5_000_000_000;
