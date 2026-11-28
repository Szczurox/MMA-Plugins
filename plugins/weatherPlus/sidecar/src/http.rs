//! HTTP range requests.

use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
pub struct Stats {
    pub requests: AtomicU64,
    pub bytes: AtomicU64,
}

pub fn agent(pool: usize) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .max_idle_connections_per_host(pool.max(4))
        .timeout_connect(std::time::Duration::from_secs(15))
        .timeout_read(std::time::Duration::from_secs(60))
        .build()
}

/// Up to `count` bytes from `from` (fewer only when the file ends first) and the file's ETag,
/// reduced to letters and digits ("" when there is none).
pub fn get_range(
    agent: &ureq::Agent,
    url: &str,
    from: usize,
    count: usize,
    stats: &Stats,
) -> Result<(Vec<u8>, String), String> {
    let range = format!("bytes={}-{}", from, from + count - 1);
    let mut last = String::new();
    // Transient hiccups are routine at this request volume.
    for attempt in 0..4 {
        match agent.get(url).set("Range", &range).call() {
            Ok(resp) if resp.status() == 206 => {
                let version: String =
                    resp.header("ETag").unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric()).collect();
                // What the server says it sends, so a cut-off body is not taken for the file's end.
                let expected = resp.header("Content-Length").and_then(|v| v.parse::<usize>().ok());
                let mut buf = Vec::with_capacity(count);
                match resp.into_reader().take(count as u64).read_to_end(&mut buf) {
                    Ok(_) if expected.is_none_or(|n| n == buf.len()) => {
                        stats.requests.fetch_add(1, Ordering::Relaxed);
                        stats.bytes.fetch_add(buf.len() as u64, Ordering::Relaxed);
                        return Ok((buf, version));
                    }
                    Ok(_) => last = format!("short read of {} bytes", buf.len()),
                    Err(e) => last = e.to_string(),
                }
            }
            Ok(resp) => return Err(format!("GET {url}: expected a partial reply, got {}", resp.status())),
            // The file does not exist: asking again will not change that.
            Err(ureq::Error::Status(404, _)) => return Err(format!("GET {url}: not found")),
            Err(e) => last = e.to_string(),
        }
        std::thread::sleep(std::time::Duration::from_millis(200 * (attempt + 1)));
    }
    Err(format!("range {range} of {url}: {last}"))
}
