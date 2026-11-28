//! Downloads from the public DEM bucket, with a few retries.

use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const ATTEMPTS: u32 = 4;

pub struct Http {
    agent: ureq::Agent,
    pub requests: AtomicU64,
    pub bytes: AtomicU64,
}

impl Http {
    pub fn new() -> Http {
        Http {
            agent: ureq::AgentBuilder::new()
                .max_idle_connections_per_host(16)
                .timeout_connect(Duration::from_secs(15))
                .timeout_read(Duration::from_secs(60))
                .build(),
            requests: AtomicU64::new(0),
            bytes: AtomicU64::new(0),
        }
    }

    /// The whole file. A reply shorter than the server announced is an error, so a cut-off body
    /// is never taken for the file.
    pub fn get(&self, url: &str) -> Result<Vec<u8>, String> {
        let mut last = String::new();
        for attempt in 0..ATTEMPTS {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(500 << attempt));
            }
            match self.agent.get(url).call() {
                Ok(reply) => {
                    let expected = reply
                        .header("Content-Length")
                        .and_then(|v| v.parse::<usize>().ok());
                    let mut body = Vec::with_capacity(expected.unwrap_or(0));
                    match reply.into_reader().read_to_end(&mut body) {
                        Ok(_) if expected.is_none_or(|n| n == body.len()) => {
                            self.requests.fetch_add(1, Ordering::Relaxed);
                            self.bytes.fetch_add(body.len() as u64, Ordering::Relaxed);
                            return Ok(body);
                        }
                        Ok(_) => last = format!("short read of {} bytes", body.len()),
                        Err(e) => last = e.to_string(),
                    }
                }
                // Asking again will not make a missing file appear.
                Err(ureq::Error::Status(code @ (403 | 404), _)) => {
                    return Err(format!("GET {url}: HTTP {code}"));
                }
                Err(e) => last = e.to_string(),
            }
        }
        Err(format!("GET {url}: {last}"))
    }
}
