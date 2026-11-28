//! Getting a country's ADM2 file: from the cache when it is there, else from geoBoundaries (the
//! API names the file, then the file is downloaded once and kept). Where and how files are kept is
//! `cache.rs`; this file only knows about geoBoundaries.

use crate::cache::Cache;
use crate::index::Index;
use std::io::Read;
use std::time::Duration;

const API: &str = "https://www.geoboundaries.org/api/current/gbOpen";
/// A country with no ADM2 data is not asked about again for this long.
const NONE_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
const MAX_DOWNLOAD: u64 = 300 * 1024 * 1024;

pub fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .user_agent("mma-subdivider/0.1 (Map Making App plugin)")
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(120))
        .build()
}

/// The cache key for a country's file.
fn key(iso3: &str) -> String {
    format!("{iso3}-ADM2.geojson")
}

/// The file URL out of an API reply, which is one object or a list holding it.
pub fn file_url(api_reply: &str) -> Result<Option<String>, String> {
    let v: serde_json::Value = serde_json::from_str(api_reply).map_err(|e| format!("bad API reply: {e}"))?;
    let obj = if v.is_array() { v.get(0) } else { Some(&v) };
    let Some(obj) = obj else { return Ok(None) };
    for name in ["simplifiedGeometryGeoJSON", "gjDownloadURL"] {
        if let Some(url) = obj.get(name).and_then(|u| u.as_str()).filter(|u| u.starts_with("https://")) {
            return Ok(Some(url.to_string()));
        }
    }
    Ok(None)
}

fn get(agent: &ureq::Agent, url: &str) -> Result<ureq::Response, String> {
    let mut last = String::new();
    for attempt in 0..3u64 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(1000 * attempt));
        }
        match agent.get(url).call() {
            Ok(r) => return Ok(r),
            Err(ureq::Error::Status(404, _)) => return Err("404".into()),
            Err(ureq::Error::Status(code, _)) => last = format!("HTTP {code}"),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

/// The country's index, or None when geoBoundaries has no ADM2 data for it.
pub fn load(agent: &ureq::Agent, iso3: &str, cache: &Cache) -> Result<Option<Index>, String> {
    let key = key(iso3);

    if let Some(file) = cache.open(&key) {
        match Index::parse(file) {
            Ok(index) => return Ok(Some(index)),
            Err(e) => {
                eprintln!("{iso3}: dropping bad cached file: {e}");
                cache.remove(&key);
            }
        }
    }
    if cache.is_missing(&key, NONE_TTL) {
        return Ok(None);
    }

    let reply = match get(agent, &format!("{API}/{iso3}/ADM2/")) {
        Ok(r) => r.into_string().map_err(|e| e.to_string())?,
        Err(e) if e == "404" => {
            cache.mark_missing(&key);
            return Ok(None);
        }
        Err(e) => return Err(format!("geoBoundaries API: {e}")),
    };
    let Some(url) = file_url(&reply)? else {
        cache.mark_missing(&key);
        return Ok(None);
    };

    eprintln!("{iso3}: downloading {url}");
    let response = get(agent, &url).map_err(|e| format!("download {iso3}: {e}"))?;
    // A truncated or non-GeoJSON download is refused by the parse and never becomes the cache.
    let index = cache
        .put(
            &key,
            |out| std::io::copy(&mut response.into_reader().take(MAX_DOWNLOAD), out).map(|_| ()),
            Index::parse,
        )
        .map_err(|e| format!("{iso3}: {e}"))?;
    Ok(Some(index))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_simplified_file_from_an_object_or_a_list() {
        let one = r#"{"simplifiedGeometryGeoJSON":"https://x/s.geojson","gjDownloadURL":"https://x/f.geojson"}"#;
        assert_eq!(file_url(one).unwrap().as_deref(), Some("https://x/s.geojson"));
        assert_eq!(file_url(&format!("[{one}]")).unwrap().as_deref(), Some("https://x/s.geojson"));
    }

    #[test]
    fn falls_back_to_the_full_file_and_rejects_non_https() {
        let full_only = r#"{"gjDownloadURL":"https://x/f.geojson"}"#;
        assert_eq!(file_url(full_only).unwrap().as_deref(), Some("https://x/f.geojson"));
        assert_eq!(file_url(r#"{"simplifiedGeometryGeoJSON":"http://x/s"}"#).unwrap(), None);
        assert_eq!(file_url("[]").unwrap(), None);
        assert!(file_url("<html>").is_err());
    }

    #[test]
    fn a_country_is_cached_under_its_own_name() {
        assert_eq!(key("AUS"), "AUS-ADM2.geojson");
    }
}
