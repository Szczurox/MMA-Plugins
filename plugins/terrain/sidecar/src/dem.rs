//! Copernicus GLO-90 tiles: which exist, how to fetch and decode them, the caches, and sampling
//! across tile borders.

use crate::cache::Cache;
use crate::config::{DISK_CAP, MEMORY_CAP};
use crate::http::Http;
use crate::pyramid::{Raster, Tile};
use std::collections::HashMap;
use std::io::{BufReader, Cursor, Read, Seek, Write};
use std::sync::{Arc, Mutex};
use tiff::decoder::{Decoder, DecodingResult};
use tiff::tags::Tag;

/// One byte per 1 degree cell, 1 where a tile exists, written by `tools/tile-index.mjs`.
const INDEX: &[u8; 180 * 360] = include_bytes!("tiles.bin");

pub const METRES_PER_DEGREE: f64 = crate::config::EARTH_RADIUS * std::f64::consts::PI / 180.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct Cell {
    /// South edge, -90..89.
    pub south: i32,
    /// West edge, -180..179.
    pub west: i32,
}

/// A longitude (or longitude difference) in [-180, 180).
pub fn wrap_lon(lon: f64) -> f64 {
    if (-180.0..180.0).contains(&lon) {
        lon
    } else {
        (lon + 180.0).rem_euclid(360.0) - 180.0
    }
}

impl Cell {
    /// The tile holding a point. Pixel centres include a tile's north and west edges, so a tile
    /// covers latitudes (south, south + 1] and longitudes [west, west + 1).
    pub fn of(lat: f64, lon: f64) -> Cell {
        Cell {
            south: (lat.ceil() as i32 - 1).clamp(-90, 89),
            west: wrap_lon(lon).floor() as i32,
        }
    }

    pub fn exists(self) -> bool {
        INDEX[((self.south + 90) * 360 + self.west + 180) as usize] != 0
    }

    /// The bucket's name for this tile ("30" is the pixel size of GLO-90 in arc tenths).
    fn name(self) -> String {
        format!(
            "Copernicus_DSM_COG_30_{}{:02}_00_{}{:03}_00_DEM",
            if self.south < 0 { 'S' } else { 'N' },
            self.south.abs(),
            if self.west < 0 { 'W' } else { 'E' },
            self.west.abs()
        )
    }

    fn url(self) -> String {
        let name = self.name();
        format!("https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif")
    }
}

/// Decodes the full-resolution image of a tile file.
fn decode<R: Read + Seek>(reader: R) -> Result<Raster, String> {
    let mut decoder = Decoder::new(reader).map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions().map_err(|e| e.to_string())?;
    let scale = decoder.get_tag_f64_vec(Tag::ModelPixelScaleTag).map_err(|e| e.to_string())?;
    let tie = decoder.get_tag_f64_vec(Tag::ModelTiepointTag).map_err(|e| e.to_string())?;
    if scale.len() < 2 || tie.len() < 6 || scale[0] <= 0.0 || scale[1] <= 0.0 {
        return Err("no usable geotransform".into());
    }
    let (dx, dy) = (scale[0], scale[1]);
    let mut data = match decoder.read_image().map_err(|e| e.to_string())? {
        DecodingResult::F32(data) => data,
        _ => return Err("not a 32 bit float raster".into()),
    };
    for v in &mut data {
        if !v.is_finite() || *v < -1000.0 {
            *v = 0.0;
        }
    }
    Ok(Raster {
        w: w as usize,
        h: h as usize,
        north: tie[4] + tie[1] * dy,
        west: tie[3] - tie[0] * dx,
        dx,
        dy,
        data,
    })
}

pub struct Store {
    cache: Cache,
    pub http: Http,
    /// Decoded tiles, least recently used first.
    memory: Mutex<Vec<(Cell, Arc<Tile>)>>,
}

impl Store {
    pub fn new(cache: Cache) -> Store {
        Store { cache, http: Http::new(), memory: Mutex::default() }
    }

    /// A tile from the disk cache, else downloaded and saved. A cached file that does not
    /// decode is dropped and fetched again; a cache that cannot be written costs only speed.
    fn fetch(&self, cell: Cell) -> Result<Raster, String> {
        let key = format!("dem_{}.tif", cell.name());
        if let Some(file) = self.cache.open(&key) {
            match decode(BufReader::new(file)) {
                Ok(raster) => return Ok(raster),
                Err(e) => {
                    eprintln!("cached {key} is unreadable ({e}), fetching it again");
                    self.cache.remove(&key);
                }
            }
        }
        let url = cell.url();
        let body = self.http.get(&url)?;
        let saved = self.cache.put(&key, |out| out.write_all(&body), |file| decode(BufReader::new(file)));
        match saved {
            Ok(raster) => Ok(raster),
            Err(e) => {
                let raster = decode(Cursor::new(&body)).map_err(|d| format!("{url}: {d}"))?;
                eprintln!("could not cache {key}: {e}");
                Ok(raster)
            }
        }
    }

    /// A tile with its pyramid, or None where there is no tile (open sea).
    pub fn tile(&self, cell: Cell) -> Result<Option<Arc<Tile>>, String> {
        if !cell.exists() {
            return Ok(None);
        }
        {
            let mut memory = self.memory.lock().unwrap();
            if let Some(i) = memory.iter().position(|t| t.0 == cell) {
                let entry = memory.remove(i);
                let tile = entry.1.clone();
                memory.push(entry);
                return Ok(Some(tile));
            }
        }
        let tile = Arc::new(Tile::new(cell.south, cell.west, self.fetch(cell)?));
        let mut memory = self.memory.lock().unwrap();
        memory.push((cell, tile.clone()));
        let mut total: usize = memory.iter().map(|t| t.1.bytes()).sum();
        while total > MEMORY_CAP && memory.len() > 1 {
            total -= memory.remove(0).1.bytes();
        }
        Ok(Some(tile))
    }

    /// Keeps the tiles on disk within the size cap, dropping the ones saved longest ago.
    pub fn prune(&self) {
        self.cache.prune("dem_", DISK_CAP);
    }
}

/// Every cell with a point within `radius` metres of (lat, lon).
pub fn cells_within(lat: f64, lon: f64, radius: f64) -> Vec<Cell> {
    let reach_lat = radius / METRES_PER_DEGREE;
    let first = Cell::of((lat - reach_lat).max(-89.999), lon).south;
    let last = Cell::of((lat + reach_lat).min(90.0), lon).south;
    let mut cells = Vec::new();
    for south in first..=last {
        // The latitude of the band closest to the point, and the widest-degree latitude in reach.
        let near_lat = lat.clamp(south as f64, south as f64 + 1.0);
        let widest = near_lat.abs().max(lat.abs()).min(89.9).to_radians().cos();
        let reach_lon = (reach_lat / widest).min(180.0);
        let from = (lon - reach_lon).floor() as i32;
        let to = (lon + reach_lon).floor() as i32;
        for x in from..=to.min(from + 359) {
            // Offset of the point inside this cell's longitude range, measured across the wrap.
            let offset = wrap_lon(lon - (x as f64 + 0.5));
            let gap_lon = (offset.abs() - 0.5).max(0.0);
            let north_south = (lat - near_lat) * METRES_PER_DEGREE;
            let east_west = gap_lon * METRES_PER_DEGREE * widest;
            if north_south.hypot(east_west) <= radius {
                cells.push(Cell { south, west: wrap_lon(x as f64) as i32 });
            }
        }
    }
    cells.sort();
    cells.dedup();
    cells
}

/// The loaded tiles around one location. A point on no loaded tile is at sea level.
pub struct Mosaic {
    tiles: HashMap<Cell, Arc<Tile>>,
}

impl Mosaic {
    // Line of sight (polar.rs) samples through this; so far only its tests build one.
    #[allow(dead_code)]
    pub fn new(tiles: impl IntoIterator<Item = Arc<Tile>>) -> Mosaic {
        Mosaic {
            tiles: tiles
                .into_iter()
                .map(|t| (Cell { south: t.south, west: t.west }, t))
                .collect(),
        }
    }

    pub fn tile_at(&self, lat: f64, lon: f64) -> Option<&Tile> {
        self.tiles.get(&Cell::of(lat, lon)).map(|t| &**t)
    }

    /// The nearest pixel of whichever tile holds the point.
    fn nearest(&self, lat: f64, lon: f64, level: usize) -> f32 {
        let Some(tile) = self.tile_at(lat, lon) else { return 0.0 };
        let r = &tile.levels[level];
        let x = (wrap_lon(lon - r.west) / r.dx).round().clamp(0.0, (r.w - 1) as f64);
        let y = ((r.north - lat) / r.dy).round().clamp(0.0, (r.h - 1) as f64);
        r.at(x as usize, y as usize)
    }

    /// Bilinear height at a point on one pyramid level. Corners outside the point's own tile
    /// come from the neighbouring tile, whose pixel spacing may differ.
    pub fn sample(&self, lat: f64, lon: f64, level: usize) -> f64 {
        let Some(tile) = self.tile_at(lat, lon) else { return 0.0 };
        let r = &tile.levels[level];
        let fx = wrap_lon(lon - r.west) / r.dx;
        let fy = (r.north - lat) / r.dy;
        let (x0, y0) = (fx.floor(), fy.floor());
        let (tx, ty) = (fx - x0, fy - y0);
        let (x0, y0) = (x0 as i64, y0 as i64);
        let corner = |x: i64, y: i64| -> f64 {
            if x >= 0 && y >= 0 && (x as usize) < r.w && (y as usize) < r.h {
                r.at(x as usize, y as usize) as f64
            } else {
                let lat = r.north - y as f64 * r.dy;
                let lon = wrap_lon(r.west + x as f64 * r.dx);
                self.nearest(lat, lon, level) as f64
            }
        };
        let top = corner(x0, y0) * (1.0 - tx) + corner(x0 + 1, y0) * tx;
        let bottom = corner(x0, y0 + 1) * (1.0 - tx) + corner(x0 + 1, y0 + 1) * tx;
        top * (1.0 - ty) + bottom * ty
    }
}

/// Synthetic tiles for tests: a height function sampled on a real tile's grid.
#[cfg(test)]
pub fn synthetic(cell: Cell, w: usize, h: usize, height: impl Fn(f64, f64) -> f64) -> Arc<Tile> {
    let (dx, dy) = (1.0 / w as f64, 1.0 / h as f64);
    let (north, west) = (cell.south as f64 + 1.0, cell.west as f64);
    let mut data = Vec::with_capacity(w * h);
    for y in 0..h {
        for x in 0..w {
            data.push(height(north - y as f64 * dy, west + x as f64 * dx) as f32);
        }
    }
    Arc::new(Tile::new(cell.south, cell.west, Raster { w, h, north, west, dx, dy, data }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cell(south: i32, west: i32) -> Cell {
        Cell { south, west }
    }

    #[test]
    fn cells_and_names_follow_the_bucket() {
        let uluru = Cell::of(-25.3444, 131.0369);
        assert_eq!(uluru, cell(-26, 131));
        assert_eq!(uluru.name(), "Copernicus_DSM_COG_30_S26_00_E131_00_DEM");
        assert_eq!(Cell::of(63.5, -0.5).name(), "Copernicus_DSM_COG_30_N63_00_W001_00_DEM");
        // A tile owns its north and west edge, not its south or east one.
        assert_eq!(Cell::of(-25.0, 131.0), cell(-26, 131));
        assert_eq!(Cell::of(-26.0, 132.0), cell(-27, 132));
        assert_eq!(Cell::of(0.5, 180.0), cell(0, -180));
        assert_eq!(Cell::of(0.5, -180.5), cell(0, 179));
    }

    #[test]
    fn the_index_knows_land_and_sea() {
        assert!(cell(-26, 131).exists());
        assert!(cell(40, 45).exists()); // Armenia, which only GLO-90 has
        assert!(!cell(0, -140).exists()); // mid Pacific
    }

    #[test]
    fn cells_within_a_radius_wrap_the_antimeridian() {
        let cells = cells_within(-17.5, 179.9, 40_000.0);
        assert!(cells.contains(&cell(-18, 179)) && cells.contains(&cell(-18, -180)), "{cells:?}");
        assert!(!cells.contains(&cell(-18, 178)));
        assert_eq!(cells_within(10.5, 20.5, 5_000.0), vec![cell(10, 20)]);
        assert_eq!(cells_within(10.5, 20.5, 150_000.0).len(), 9);
    }

    #[test]
    fn sampling_is_bilinear_and_continuous_across_tiles_and_the_antimeridian() {
        // A plane in longitude measured from 180 degrees.
        let plane = |_: f64, lon: f64| 1000.0 + wrap_lon(lon - 180.0) * 100.0;
        let m = Mosaic::new([
            synthetic(cell(0, 179), 100, 100, plane),
            synthetic(cell(0, -180), 100, 100, plane),
        ]);
        for lon in [179.505, 179.995, -179.995, -179.505] {
            let expected = plane(0.0, lon);
            let got = m.sample(0.5, lon, 0);
            assert!((got - expected).abs() < 0.01, "{lon}: {got} vs {expected}");
        }
    }

    #[test]
    fn a_point_on_no_tile_is_at_sea_level() {
        let m = Mosaic::new([synthetic(cell(0, 0), 270, 270, |_, _| 50.0)]);
        assert_eq!(m.sample(5.0, 5.0, 0), 0.0);
        assert_eq!(m.sample(0.55, 0.55, 1), 50.0);
    }
}
