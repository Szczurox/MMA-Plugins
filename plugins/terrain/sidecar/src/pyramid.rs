//! Rasters on a geographic grid and the max-pooled levels of one tile.

use crate::config::LEVEL_FACTORS;

/// Heights on a regular latitude/longitude grid. Values sit at pixel centres: pixel (0, 0) is at
/// (`north`, `west`), rows go south and columns go east.
#[derive(Clone)]
pub struct Raster {
    pub w: usize,
    pub h: usize,
    pub north: f64,
    pub west: f64,
    pub dx: f64,
    pub dy: f64,
    pub data: Vec<f32>,
}

impl Raster {
    pub fn at(&self, x: usize, y: usize) -> f32 {
        self.data[y * self.w + x]
    }

    /// Max pooling over `f` x `f` blocks. The last block of a row or column may be partial.
    /// Max, not mean: averaging flattens distant crests until they drop off the horizon.
    pub fn max_pooled(&self, f: usize) -> Raster {
        let (w, h) = (self.w.div_ceil(f), self.h.div_ceil(f));
        let mut data = vec![f32::MIN; w * h];
        for y in 0..self.h {
            let row = &self.data[y * self.w..(y + 1) * self.w];
            let out = &mut data[(y / f) * w..(y / f + 1) * w];
            for (x, &v) in row.iter().enumerate() {
                let cell = &mut out[x / f];
                *cell = cell.max(v);
            }
        }
        let shift = (f as f64 - 1.0) / 2.0;
        Raster {
            w,
            h,
            north: self.north - shift * self.dy,
            west: self.west + shift * self.dx,
            dx: self.dx * f as f64,
            dy: self.dy * f as f64,
            data,
        }
    }
}

/// One 1 degree tile at every level. `south`/`west` name its south-west corner; it covers
/// latitudes (south, south + 1] and longitudes [west, west + 1).
pub struct Tile {
    pub south: i32,
    #[allow(dead_code)] // read when tiles are put together for line of sight
    pub west: i32,
    pub levels: [Raster; 2],
}

impl Tile {
    pub fn new(south: i32, west: i32, base: Raster) -> Tile {
        let pooled = base.max_pooled(LEVEL_FACTORS[1]);
        Tile { south, west, levels: [base, pooled] }
    }

    pub fn bytes(&self) -> usize {
        self.levels.iter().map(|l| l.data.len() * 4).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raster(w: usize, h: usize, data: Vec<f32>) -> Raster {
        Raster { w, h, north: 10.0, west: 20.0, dx: 0.1, dy: 0.1, data }
    }

    #[test]
    fn pooling_keeps_the_maximum_including_partial_blocks() {
        #[rustfmt::skip]
        let r = raster(4, 4, vec![
            1., 2., 3., 4.,
            5., 9., 1., 1.,
            1., 1., 1., 1.,
            1., 1., 1., 7.,
        ]);
        let p = r.max_pooled(3);
        assert_eq!((p.w, p.h), (2, 2));
        assert_eq!(p.data, vec![9., 4., 1., 7.]);
        // Pooled pixel centres move to the middle of their block.
        assert!((p.west - 20.1).abs() < 1e-12 && (p.north - 9.9).abs() < 1e-12);
        assert!((p.dx - 0.3).abs() < 1e-12);
    }

    #[test]
    fn a_lone_summit_survives_every_level() {
        let mut data = vec![0.0; 81 * 81];
        data[40 * 81 + 40] = 500.0;
        let t = Tile::new(0, 0, raster(81, 81, data));
        for level in &t.levels {
            assert_eq!(level.data.iter().copied().fold(f32::MIN, f32::max), 500.0);
        }
    }
}
