//! The header of a tile: where each full-resolution block is, from the start of a file. The two
//! maps are classic little-endian TIFFs of one byte a pixel in deflate blocks, with the block
//! lists ending before byte 36000. Any other layout is refused.

use crate::grid::Kind;

/// Bytes read from the start of a file for its header.
pub const HEADER_BYTES: u64 = 36 * 1024;

pub struct Blocks {
    pub offsets: Vec<u32>,
    pub counts: Vec<u32>,
}

fn u16_at(b: &[u8], at: usize) -> Result<u16, String> {
    b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]])).ok_or_else(|| "header too short".to_string())
}

fn u32_at(b: &[u8], at: usize) -> Result<u32, String> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]])).ok_or_else(|| "header too short".to_string())
}

struct Tag {
    kind: u16,
    count: usize,
    at: usize,
}

fn values(bytes: &[u8], tag: Option<&Tag>, number: u16) -> Result<Vec<u32>, String> {
    let t = tag.ok_or_else(|| format!("missing TIFF tag {number}"))?;
    if t.kind != 3 && t.kind != 4 {
        return Err(format!("unusable TIFF tag {number}"));
    }
    (0..t.count)
        .map(|i| if t.kind == 3 { u16_at(bytes, t.at + i * 2).map(u32::from) } else { u32_at(bytes, t.at + i * 4) })
        .collect()
}

pub fn parse_header(bytes: &[u8], kind: Kind) -> Result<Blocks, String> {
    if bytes.len() < 8 || bytes[0] != 0x49 || bytes[1] != 0x49 || u16_at(bytes, 2)? != 42 {
        return Err("not a little-endian TIFF".into());
    }
    let ifd = u32_at(bytes, 4)? as usize;
    let entries = u16_at(bytes, ifd)? as usize;
    let mut tags = std::collections::HashMap::new();
    for i in 0..entries {
        let entry = ifd + 2 + i * 12;
        let tag_kind = u16_at(bytes, entry + 2)?;
        let count = u32_at(bytes, entry + 4)? as usize;
        let inline = (if tag_kind == 3 { 2 } else { 4 }) * count <= 4;
        let at = if inline { entry + 8 } else { u32_at(bytes, entry + 8)? as usize };
        tags.insert(u16_at(bytes, entry)?, Tag { kind: tag_kind, count, at });
    }
    let expect = |number: u16, wanted: i64| -> Result<(), String> {
        let found = values(bytes, tags.get(&number), number)?.first().copied().map(i64::from);
        if found == Some(wanted) {
            Ok(())
        } else {
            Err(format!("TIFF tag {number} is {found:?}, expected {wanted}"))
        }
    };
    expect(256, kind.tile_pixels())?; // width
    expect(257, kind.tile_pixels())?; // height
    expect(258, 8)?; // bits per pixel
    expect(259, 8)?; // deflate
    expect(322, kind.block())?;
    expect(323, kind.block())?;
    if tags.contains_key(&317) {
        expect(317, 1)?; // no predictor
    }
    let offsets = values(bytes, tags.get(&324), 324)?;
    let counts = values(bytes, tags.get(&325), 325)?;
    let total = (kind.across() * kind.across()) as usize;
    if offsets.len() != total || counts.len() != total {
        return Err("unexpected number of blocks".into());
    }
    Ok(Blocks { offsets, counts })
}

/// A header as the maps have it, for tests: blocks `(index, offset, count)` and the rest sparse.
#[cfg(test)]
pub fn make_header(kind: Kind, blocks: &[(usize, u32, u32)]) -> Vec<u8> {
    let total = (kind.across() * kind.across()) as usize;
    let mut offsets = vec![0u32; total];
    let mut counts = vec![0u32; total];
    for &(i, o, c) in blocks {
        offsets[i] = o;
        counts[i] = c;
    }
    let mut head = vec![0u8; 65536];
    head[0] = b'I';
    head[1] = b'I';
    head[2..4].copy_from_slice(&42u16.to_le_bytes());
    head[4..8].copy_from_slice(&8u32.to_le_bytes());
    let tags: Vec<(u16, u16, Vec<u32>)> = vec![
        (256, 4, vec![kind.tile_pixels() as u32]),
        (257, 4, vec![kind.tile_pixels() as u32]),
        (258, 3, vec![8]),
        (259, 3, vec![8]),
        (322, 3, vec![kind.block() as u32]),
        (323, 3, vec![kind.block() as u32]),
        (324, 4, offsets),
        (325, 4, counts),
    ];
    head[8..10].copy_from_slice(&(tags.len() as u16).to_le_bytes());
    let mut extra = 1024usize;
    for (i, (tag, ty, vals)) in tags.iter().enumerate() {
        let entry = 10 + i * 12;
        head[entry..entry + 2].copy_from_slice(&tag.to_le_bytes());
        head[entry + 2..entry + 4].copy_from_slice(&ty.to_le_bytes());
        head[entry + 4..entry + 8].copy_from_slice(&(vals.len() as u32).to_le_bytes());
        let write = |head: &mut Vec<u8>, v: u32, at: usize| {
            if *ty == 3 {
                head[at..at + 2].copy_from_slice(&(v as u16).to_le_bytes());
            } else {
                head[at..at + 4].copy_from_slice(&v.to_le_bytes());
            }
        };
        if vals.len() == 1 {
            write(&mut head, vals[0], entry + 8);
            continue;
        }
        head[entry + 8..entry + 12].copy_from_slice(&(extra as u32).to_le_bytes());
        for v in vals {
            write(&mut head, *v, extra);
            extra += 4;
        }
    }
    head
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_header_gives_where_the_blocks_are() {
        for kind in [Kind::Canopy, Kind::Classes] {
            let head = make_header(kind, &[(3, 70000, 123), (5, 70123, 77)]);
            let b = parse_header(&head, kind).unwrap();
            assert_eq!((b.offsets[3], b.counts[3]), (70000, 123));
            assert_eq!((b.offsets[5], b.counts[5]), (70123, 77));
            assert_eq!(b.counts[4], 0);
        }
    }

    #[test]
    fn another_layout_is_refused() {
        let head = make_header(Kind::Canopy, &[]);
        assert!(parse_header(&head, Kind::Classes).is_err(), "wrong map");
        assert!(parse_header(b"not a tiff", Kind::Canopy).is_err());
        assert!(parse_header(&head[..40], Kind::Canopy).is_err(), "cut short");
        let mut big_endian = head.clone();
        big_endian[0] = b'M';
        assert!(parse_header(&big_endian, Kind::Canopy).is_err());
    }
}
