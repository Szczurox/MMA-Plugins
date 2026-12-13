//! Getting tile headers and blocks: from the disk cache when they are there, else by a range
//! request, saved to the cache. Many requests run at once on a pool of their own.

use crate::cache::Cache;
use crate::grid::{BlockId, TileId};
use crate::tiff::{parse_header, Blocks, HEADER_BYTES};
use rayon::prelude::*;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const ATTEMPTS: u32 = 4;
/// A tile that did not exist is not asked for again for this long.
const MISSING_FOR: Duration = Duration::from_secs(30 * 24 * 3600);
/// Requests in flight at once.
const CONNECTIONS: usize = 128;

pub struct Http {
    agent: ureq::Agent,
    pub requests: AtomicU64,
    pub bytes: AtomicU64,
}

impl Http {
    pub fn new() -> Http {
        Http {
            agent: ureq::AgentBuilder::new()
                .max_idle_connections_per_host(CONNECTIONS)
                .timeout_connect(Duration::from_secs(8))
                // A block is at most a few hundred KB: a request still going after this has stalled.
                .timeout(Duration::from_secs(12))
                .build(),
            requests: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
        }
    }

    /// `len` bytes from `from`; `None` for a file that does not exist. Anything but a 206 is an
    /// error, so a server that ignores the range is never taken for a block.
    pub fn range(&self, url: &str, from: u64, len: u64) -> Result<Option<Vec<u8>>, String> {
        let mut last = String::new();
        for attempt in 0..ATTEMPTS {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(200 << attempt));
            }
            match self.agent.get(url).set("Range", &format!("bytes={}-{}", from, from + len - 1)).call() {
                Ok(reply) => {
                    if reply.status() != 206 {
                        return Err(format!("GET {url}: HTTP {} (expected 206)", reply.status()));
                    }
                    let mut body = Vec::with_capacity(len as usize);
                    match reply.into_reader().take(len + 1).read_to_end(&mut body) {
                        Ok(_) if body.len() as u64 <= len => {
                            self.requests.fetch_add(1, Ordering::Relaxed);
                            self.bytes.fetch_add(body.len() as u64, Ordering::Relaxed);
                            return Ok(Some(body));
                        }
                        Ok(_) => return Err(format!("GET {url}: more than the {len} bytes asked for")),
                        Err(e) => last = e.to_string(),
                    }
                }
                Err(ureq::Error::Status(404, _)) => return Ok(None),
                Err(ureq::Error::Status(code, _)) if matches!(code, 429 | 500 | 502 | 503 | 504) => last = format!("HTTP {code}"),
                Err(ureq::Error::Status(code, _)) => return Err(format!("GET {url}: HTTP {code}")),
                Err(e) => last = e.to_string(),
            }
        }
        Err(format!("GET {url}: {last}"))
    }
}

#[derive(Clone)]
pub enum Header {
    Missing,
    Found(Arc<Blocks>),
    Failed(String),
}

#[derive(Clone)]
pub enum Packed {
    /// The tile does not exist.
    Missing,
    /// The file holds no pixels for the block.
    Empty,
    Bytes(Arc<Vec<u8>>),
    Failed(String),
}

pub struct Store {
    pub http: Http,
    cache: Cache,
    pool: rayon::ThreadPool,
    headers: Mutex<HashMap<TileId, Arc<Blocks>>>,
}

fn read_all(mut file: std::fs::File) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

impl Store {
    pub fn new(cache: Cache) -> Store {
        Store {
            http: Http::new(),
            cache,
            pool: rayon::ThreadPoolBuilder::new().num_threads(CONNECTIONS).build().expect("thread pool"),
            headers: Mutex::new(HashMap::new()),
        }
    }

    pub fn cache(&self) -> &Cache {
        &self.cache
    }

    fn header(&self, tile: TileId) -> Header {
        if let Some(found) = self.headers.lock().unwrap().get(&tile) {
            return Header::Found(found.clone());
        }
        let key = format!("hdr_{}_{}_{}", tile.kind.name(), tile.col, tile.row);
        if let Some(bytes) = self.cache.open(&key).and_then(read_all) {
            match parse_header(&bytes, tile.kind) {
                Ok(blocks) => return self.remember(tile, blocks),
                Err(_) => self.cache.remove(&key),
            }
        }
        if self.cache.is_missing(&key, MISSING_FOR) {
            return Header::Missing;
        }
        match self.http.range(&tile.url(), 0, HEADER_BYTES) {
            Ok(None) => {
                self.cache.mark_missing(&key);
                Header::Missing
            }
            Ok(Some(body)) => {
                let saved = self.cache.put(&key, |w| w.write_all(&body), |_| parse_header(&body, tile.kind));
                match saved {
                    Ok(blocks) => self.remember(tile, blocks),
                    Err(e) => Header::Failed(format!("{}: {e}", tile.url())),
                }
            }
            Err(e) => Header::Failed(e),
        }
    }

    fn remember(&self, tile: TileId, blocks: Blocks) -> Header {
        let blocks = Arc::new(blocks);
        self.headers.lock().unwrap().insert(tile, blocks.clone());
        Header::Found(blocks)
    }

    /// The headers of these tiles.
    pub fn headers(&self, tiles: &[TileId]) -> HashMap<TileId, Header> {
        self.pool.install(|| tiles.par_iter().map(|&t| (t, self.header(t))).collect())
    }

    fn block(&self, id: BlockId, header: &Header) -> Packed {
        let blocks = match header {
            Header::Missing => return Packed::Missing,
            Header::Failed(e) => return Packed::Failed(e.clone()),
            Header::Found(b) => b,
        };
        let index = id.index as usize;
        let (offset, count) = (blocks.offsets[index] as u64, blocks.counts[index] as u64);
        if count == 0 {
            return Packed::Empty;
        }
        let key = format!("blk_{}_{}_{}_{}", id.tile.kind.name(), id.tile.col, id.tile.row, id.index);
        if let Some(bytes) = self.cache.open(&key).and_then(read_all) {
            if bytes.len() as u64 == count {
                return Packed::Bytes(Arc::new(bytes));
            }
            self.cache.remove(&key);
        }
        match self.http.range(&id.tile.url(), offset, count) {
            Ok(Some(body)) if body.len() as u64 == count => {
                // A block that cannot be saved is still good for this run.
                let _ = self.cache.put(&key, |w| w.write_all(&body), |_| Ok(()));
                Packed::Bytes(Arc::new(body))
            }
            Ok(Some(body)) => Packed::Failed(format!("{}: {} of {count} bytes", id.tile.url(), body.len())),
            Ok(None) => Packed::Missing,
            Err(e) => Packed::Failed(e),
        }
    }

    /// The downloaded (or cached) blocks, given the headers of their tiles.
    pub fn blocks(&self, ids: &[BlockId], headers: &HashMap<TileId, Header>) -> HashMap<BlockId, Packed> {
        self.pool.install(|| ids.par_iter().map(|&id| (id, self.block(id, &headers[&id.tile]))).collect())
    }
}
