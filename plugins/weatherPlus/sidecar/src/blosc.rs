//! The part of the Blosc format both stores use. A Zarr chunk file is one Blosc frame: a 16-byte
//! header, a table of block offsets, then blocks that are compressed independently, so one block
//! can be range-read without the rest. How a block is packed is up to each store's reader.

use crate::http;

/// A chunk file's block layout, and the version of the file it was read from.
pub struct Layout {
    pub block_size: usize,
    /// Uncompressed bytes in the whole chunk.
    bytes: usize,
    compressed_len: usize,
    starts: Vec<usize>,
    pub version: String,
}

impl Layout {
    /// Byte range of block `b` in the file. Offsets need not be in block order.
    fn range(&self, b: usize) -> Result<(usize, usize), String> {
        let from = *self.starts.get(b).ok_or("block out of range")?;
        let to = self.starts.iter().copied().filter(|&s| s > from).min().unwrap_or(self.compressed_len);
        if to <= from + 4 || to > self.compressed_len {
            return Err(format!("bad block offsets {from}..{to}"));
        }
        Ok((from, to))
    }

    /// Uncompressed length of block `b`; the last one may be shorter.
    pub fn block_len(&self, b: usize) -> usize {
        (self.bytes - b * self.block_size).min(self.block_size)
    }
}

pub fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize
}

/// Parse the header of a chunk of `bytes` uncompressed bytes of 4-byte elements. `flags` names the
/// codec and filters (0x01 byte shuffle, 0x02 stored raw, 0x04 bit shuffle, 0x10 blocks not split,
/// top three bits the codec). Anything but the expected layout is refused, so a change in how a
/// store is written fails loudly instead of giving wrong values.
pub fn parse_header(h: &[u8], flags: u8, bytes: usize) -> Result<(usize, usize), String> {
    if h.len() < 16 {
        return Err("short header".into());
    }
    let (version, found, type_size) = (h[0], h[2], h[3]);
    let (n_bytes, block_size, compressed_len) = (u32_at(h, 4), u32_at(h, 8), u32_at(h, 12));
    if version != 2 || found != flags || type_size != 4 || n_bytes != bytes {
        return Err(format!("unsupported chunk layout (version {version}, flags {found:#x}, type {type_size}, {n_bytes} bytes)"));
    }
    if block_size == 0 || block_size % 32 != 0 {
        return Err(format!("unsupported block size {block_size}"));
    }
    Ok((block_size, compressed_len))
}

/// Read a chunk file's header and block table.
pub fn open(agent: &ureq::Agent, stats: &http::Stats, url: &str, flags: u8, bytes: usize) -> Result<Layout, String> {
    // 16 bytes of header plus the offset table; 1 KiB covers up to 252 blocks.
    let (head, version) = http::get_range(agent, url, 0, 1024, stats)?;
    let (block_size, compressed_len) = parse_header(&head, flags, bytes).map_err(|e| format!("{url}: {e}"))?;
    let blocks = bytes.div_ceil(block_size);
    if head.len() < 16 + 4 * blocks {
        return Err(format!("{url}: offset table does not fit"));
    }
    let starts = (0..blocks).map(|b| u32_at(&head, 16 + 4 * b)).collect();
    Ok(Layout { block_size, bytes, compressed_len, starts, version })
}

/// Block `b` as it is stored in the file, from the version of the file the layout was read from.
pub fn fetch(agent: &ureq::Agent, stats: &http::Stats, url: &str, layout: &Layout, b: usize) -> Result<Vec<u8>, String> {
    let (from, to) = layout.range(b).map_err(|e| format!("{url}: {e}"))?;
    let (stored, version) = http::get_range(agent, url, from, to - from, stats)?;
    if version != layout.version {
        return Err(format!("{url}: changed while being read"));
    }
    Ok(stored)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unexpected_layout_is_refused() {
        let mut h = [0u8; 16];
        h[0] = 2;
        h[2] = 0x94;
        h[3] = 4;
        h[4..8].copy_from_slice(&400_000u32.to_le_bytes());
        h[8..12].copy_from_slice(&131_072u32.to_le_bytes());
        h[12..16].copy_from_slice(&1000u32.to_le_bytes());
        assert_eq!(parse_header(&h, 0x94, 400_000), Ok((131_072, 1000)));
        assert!(parse_header(&h, 0x21, 400_000).is_err(), "another codec");
        assert!(parse_header(&h, 0x94, 500_000).is_err(), "another chunk size");
        assert!(parse_header(&h[..8], 0x94, 400_000).is_err());
    }

    #[test]
    fn block_ranges_do_not_assume_file_order() {
        let l = Layout { block_size: 200, bytes: 500, compressed_len: 500, starts: vec![300, 100, 200], version: String::new() };
        assert_eq!(l.range(0), Ok((300, 500)));
        assert_eq!(l.range(1), Ok((100, 200)));
        assert!(l.range(3).is_err());
        assert_eq!((l.block_len(0), l.block_len(2)), (200, 100));
    }
}
