//! The two source maps' grids: which pixels a circle around a point covers, and which block of
//! which tile each of them is in. Pure.
//!
//! - `Canopy`: Meta and WRI canopy height v2, whole metres, Web Mercator, tiles of zoom 10 named by
//!   quadkey, 32768 px of about 1.2 m, blocks of 512.
//! - `Classes`: ESA WorldCover 2021 v200, a class number per 10 m pixel in degrees, tiles of 3
//!   degrees named by their south-west corner, 36000 px, blocks of 1024.

const CANOPY_BASE: &str = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3/chm/";
const CLASSES_BASE: &str = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/";

/// Pixels per degree of the class map, both ways.
const PER_DEGREE: f64 = 12000.0;
const METRES_PER_DEGREE: f64 = 111195.0;
/// Metres around the equator, which the canopy grid's width stands for.
const EQUATOR: f64 = 40075016.686;
/// Pixels from edge to edge of the canopy grid: 2^10 tiles of 32768.
const CANOPY_WORLD: f64 = 33554432.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum Kind {
    Classes,
    Canopy,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Classes => "worldcover",
            Kind::Canopy => "canopy",
        }
    }
    pub fn tile_pixels(self) -> i64 {
        match self {
            Kind::Classes => 36000,
            Kind::Canopy => 32768,
        }
    }
    pub fn block(self) -> i64 {
        match self {
            Kind::Classes => 1024,
            Kind::Canopy => 512,
        }
    }
    /// Pixels around the globe.
    pub fn columns(self) -> i64 {
        match self {
            Kind::Classes => 360 * 12000,
            Kind::Canopy => CANOPY_WORLD as i64,
        }
    }
    /// Pixels from the grid's top edge to its bottom.
    pub fn rows(self) -> i64 {
        match self {
            Kind::Classes => 180 * 12000,
            Kind::Canopy => CANOPY_WORLD as i64,
        }
    }
    /// Blocks across one tile.
    pub fn across(self) -> i64 {
        (self.tile_pixels() + self.block() - 1) / self.block()
    }
}

/// A tile: `col` and `row` count tiles east and south from the grid's top left corner.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct TileId {
    pub kind: Kind,
    pub col: i64,
    pub row: i64,
}

impl TileId {
    pub fn url(self) -> String {
        match self.kind {
            Kind::Canopy => {
                let mut key = String::new();
                for z in (0..10).rev() {
                    key.push_str(&(((self.col >> z) & 1) + 2 * ((self.row >> z) & 1)).to_string());
                }
                format!("{CANOPY_BASE}{key}.tif")
            }
            Kind::Classes => {
                let west = self.col * 3 - 180;
                let south = 90 - (self.row + 1) * 3;
                let name = format!(
                    "{}{:02}{}{:03}",
                    if south < 0 { "S" } else { "N" },
                    south.abs(),
                    if west < 0 { "W" } else { "E" },
                    west.abs()
                );
                format!("{CLASSES_BASE}ESA_WorldCover_10m_2021_v200_{name}_Map.tif")
            }
        }
    }
}

/// A block of a tile; `index` counts blocks across then down.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct BlockId {
    pub tile: TileId,
    pub index: i64,
}

/// One row of pixels of a circle: columns `from`..=`to` (not wrapped) of global row `y`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub y: i64,
    pub from: i64,
    pub to: i64,
}

/// A circle on a grid: its spans, and its centre in pixels (`x` east, `y` south).
pub struct Circle {
    pub spans: Vec<Span>,
    pub x: f64,
    pub y: f64,
}

/// The spans of a circle: its centre at column `x`, rows `lo..=hi`, a row's distance from the
/// centre measured by `north(row)` in the same unit as `reach`, and `per_unit` columns to one unit.
fn spans(kind: Kind, x: f64, lo: i64, hi: i64, reach: f64, north: impl Fn(i64) -> f64, per_unit: f64) -> Vec<Span> {
    let mut out = Vec::new();
    for y in lo..=hi {
        if y < 0 || y >= kind.rows() {
            continue;
        }
        let half = (reach * reach - north(y).powi(2)).max(0.0).sqrt() * per_unit;
        let from = (x - half - 0.5).ceil() as i64;
        let to = (x + half - 0.5).floor() as i64;
        if to >= from {
            out.push(Span { y, from, to });
        }
    }
    out
}

/// How many metres a canopy pixel is across at a latitude (about 1.2 at the equator).
pub fn canopy_metres_per_pixel(lat: f64) -> f64 {
    (EQUATOR / CANOPY_WORLD) * lat.to_radians().cos()
}

/// The canopy pixels whose centres are within `radius` metres of a point.
pub fn canopy_circle(lat: f64, lng: f64, radius: f64) -> Circle {
    let sin = lat.to_radians().sin();
    let x = (lng + 180.0) / 360.0 * CANOPY_WORLD;
    let y = (0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)) * CANOPY_WORLD;
    // Over a few hundred metres the grid has one scale, the same both ways.
    let reach = radius / canopy_metres_per_pixel(lat);
    let lo = (y - reach - 0.5).ceil() as i64;
    let hi = (y + reach - 0.5).floor() as i64;
    Circle { spans: spans(Kind::Canopy, x, lo, hi, reach, |row| row as f64 + 0.5 - y, 1.0), x, y }
}

/// The class pixels whose centres are within `radius` metres of a point.
pub fn classes_circle(lat: f64, lng: f64, radius: f64) -> Circle {
    let reach = radius / METRES_PER_DEGREE; // degrees of latitude
    let shrink = lat.to_radians().cos().max(0.01);
    let x = (lng + 180.0) * PER_DEGREE;
    let y = (90.0 - lat) * PER_DEGREE;
    let lo = ((90.0 - lat - reach) * PER_DEGREE - 0.5).ceil() as i64;
    let hi = ((90.0 - lat + reach) * PER_DEGREE - 0.5).floor() as i64;
    let north = |row: i64| 90.0 - (row as f64 + 0.5) / PER_DEGREE - lat;
    Circle { spans: spans(Kind::Classes, x, lo, hi, reach, north, PER_DEGREE / shrink), x, y }
}

/// The part of a span that lies in one block: `length` pixels starting at `start` within it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Piece {
    pub block: BlockId,
    pub start: usize,
    pub length: usize,
    /// Global row, and global column of the first pixel (not wrapped, so a circle across the
    /// antimeridian keeps its shape).
    pub y: i64,
    pub x: i64,
}

/// Cuts spans at block and tile edges, and wraps them around the antimeridian.
pub fn pieces(kind: Kind, list: &[Span]) -> Vec<Piece> {
    let (tile, block, columns, across) = (kind.tile_pixels(), kind.block(), kind.columns(), kind.across());
    let mut out = Vec::new();
    for &Span { y, from, to } in list {
        let row = y.div_euclid(tile);
        let in_y = y - row * tile;
        let mut x = from;
        while x <= to {
            let wrapped = x.rem_euclid(columns);
            let col = wrapped / tile;
            let in_x = wrapped - col * tile;
            let block_x = in_x / block;
            let block_end = ((block_x + 1) * block).min(tile);
            let length = (to - x + 1).min(block_end - in_x);
            out.push(Piece {
                block: BlockId { tile: TileId { kind, col, row }, index: (in_y / block) * across + block_x },
                start: ((in_y % block) * block + (in_x - block_x * block)) as usize,
                length: length as usize,
                y,
                x,
            });
            x += length;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_names_match_the_buckets() {
        // Uluru: the canopy quadkey of its zoom 10 tile and its WorldCover tile.
        let sin = (-25.3444f64).to_radians().sin();
        let x = (131.0369 + 180.0) / 360.0 * CANOPY_WORLD;
        let y = (0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)) * CANOPY_WORLD;
        let tile = TileId { kind: Kind::Canopy, col: (x / 32768.0) as i64, row: (y / 32768.0) as i64 };
        let url = tile.url();
        assert!(url.starts_with(CANOPY_BASE) && url.ends_with(".tif"));
        let key = &url[CANOPY_BASE.len()..url.len() - 4];
        assert_eq!(key.len(), 10);
        assert!(key.chars().all(|c| ('0'..='3').contains(&c)));
        let classes = TileId { kind: Kind::Classes, col: ((131.0369f64 + 180.0) / 3.0) as i64, row: ((90.0 + 25.3444) / 3.0) as i64 };
        assert!(classes.url().ends_with("ESA_WorldCover_10m_2021_v200_S27E129_Map.tif"), "{}", classes.url());
        let north = TileId { kind: Kind::Classes, col: 0, row: 0 };
        assert!(north.url().ends_with("_N87W180_Map.tif"), "{}", north.url());
    }

    #[test]
    fn a_circle_covers_about_its_area() {
        // 20 m of canopy pixels at the equator: pixels of 1.19 m, so about pi * (20/1.19)^2.
        let c = canopy_circle(0.0, 10.0, 20.0);
        let pixels: i64 = c.spans.iter().map(|s| s.to - s.from + 1).sum();
        let want = std::f64::consts::PI * (20.0 / (EQUATOR / CANOPY_WORLD)).powi(2);
        assert!((pixels as f64 - want).abs() / want < 0.05, "{pixels} vs {want}");
        // 30 m of class pixels of 9.27 m: a handful of them.
        let c = classes_circle(0.0, 10.0, 30.0);
        let pixels: i64 = c.spans.iter().map(|s| s.to - s.from + 1).sum();
        assert!((20..=45).contains(&pixels), "{pixels}");
    }

    #[test]
    fn pieces_are_cut_at_block_edges() {
        // A span across the border between two blocks of the class map.
        let list = [Span { y: 5, from: 1020, to: 1030 }];
        let p = pieces(Kind::Classes, &list);
        assert_eq!(p.len(), 2);
        assert_eq!((p[0].block.index, p[0].start, p[0].length), (0, 5 * 1024 + 1020, 4));
        assert_eq!((p[1].block.index, p[1].start, p[1].length), (1, 5 * 1024, 7));
        assert_eq!(p[1].x, 1024);
        // Down a tile and across to the next tile.
        let p = pieces(Kind::Canopy, &[Span { y: 32768 + 600, from: 32766, to: 32769 }]);
        assert_eq!(p.len(), 2);
        assert_eq!((p[0].block.tile.col, p[0].block.tile.row), (0, 1));
        assert_eq!(p[0].block.index, 64 + 63);
        assert_eq!((p[1].block.tile.col, p[1].block.index), (1, 64));
    }

    #[test]
    fn a_circle_across_the_antimeridian_wraps_its_columns() {
        let c = classes_circle(10.0, 179.9999, 30.0);
        let p = pieces(Kind::Classes, &c.spans);
        let cols: std::collections::BTreeSet<i64> = p.iter().map(|p| p.block.tile.col).collect();
        assert!(cols.contains(&0) && cols.contains(&119), "{cols:?}");
    }
}
