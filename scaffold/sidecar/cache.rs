//! A small on-disk cache for files a sidecar downloads. Shared by every sidecar and not specific
//! to any plugin; it needs only std. Include it from a sidecar's `src/main.rs` with
//!
//! ```ignore
//! #[path = "../../../../scaffold/sidecar/cache.rs"]
//! mod cache;
//! ```
//!
//! (the path is relative to `plugins/<id>/sidecar/src/`), and do not copy it into the plugin.
//!
//! - Where: `Cache::for_plugin(data_dir, "name")` uses `<data_dir>/name-cache` when the host gave
//!   a `--data-dir`, else `<temp>/mma-name`; `Cache::new(dir)` takes an exact folder. The folder is
//!   created when first written to.
//! - Keys are file names. Anything that is not a letter, digit, `.`, `_` or `-` becomes `_`, so a
//!   key can never name a file outside the cache folder.
//! - `put` saves a file safely: it is written to a temp file next to it, a caller-supplied check
//!   must accept it, and only then is it renamed into place. A failed or truncated download leaves
//!   no cache. Threads and processes saving the same key at once each use their own temp file.
//! - Some things do not exist (a country with no data). `mark_missing` records that, and
//!   `is_missing(key, ttl)` answers "known missing, and recently enough to trust" so the caller
//!   does not ask again until the marker is older than `ttl`. A successful `put` clears it.
//! - Nothing is deleted unless a sidecar asks: `prune` keeps one kind of file within a size cap.
//!   A crashed process can leave a `*.part` file behind; the user can delete the folder at any time.

// Shared by several sidecars: not every one uses every method.
#![allow(dead_code)]

use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

/// Makes each `put` in this process use a temp file name of its own.
static PUTS: AtomicU64 = AtomicU64::new(0);

pub struct Cache {
    dir: PathBuf,
}

/// A key as one flat, safe file name.
fn flat(key: &str) -> String {
    let name: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' })
        .collect();
    // "", "." and ".." would name the folder itself or its parent.
    if name.chars().all(|c| c == '.') {
        "_".to_string()
    } else {
        name
    }
}

impl Cache {
    pub fn new(dir: impl Into<PathBuf>) -> Cache {
        Cache { dir: dir.into() }
    }

    /// The cache for a plugin: under the host's `--data-dir` when it passed one, else in the
    /// system temp folder.
    pub fn for_plugin(data_dir: Option<&str>, name: &str) -> Cache {
        match data_dir {
            Some(d) if !d.is_empty() => Cache::new(Path::new(d).join(format!("{name}-cache"))),
            _ => Cache::new(std::env::temp_dir().join(format!("mma-{name}"))),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn path(&self, key: &str) -> PathBuf {
        self.dir.join(flat(key))
    }

    /// The cached file, or None when there is none.
    pub fn open(&self, key: &str) -> Option<File> {
        File::open(self.path(key)).ok()
    }

    /// Forgets a cached file, for example one that no longer parses.
    pub fn remove(&self, key: &str) {
        let _ = fs::remove_file(self.path(key));
    }

    /// Saves a file: `write` fills a temp file, `check` reads it back and either accepts it (its
    /// result is returned, and the file is renamed to `key`) or refuses it (the temp file is
    /// deleted and the cache is left as it was). `check` gets the file by value, so it is closed
    /// again before the rename, which Windows needs.
    pub fn put<T>(
        &self,
        key: &str,
        write: impl FnOnce(&mut BufWriter<File>) -> io::Result<()>,
        check: impl FnOnce(File) -> Result<T, String>,
    ) -> Result<T, String> {
        fs::create_dir_all(&self.dir).map_err(|e| format!("cannot create {}: {e}", self.dir.display()))?;
        let finished = self.path(key);
        let part = PathBuf::from(format!(
            "{}.{}-{}.part",
            finished.display(),
            std::process::id(),
            PUTS.fetch_add(1, Ordering::Relaxed)
        ));

        let written = File::create(&part).map(BufWriter::new).and_then(|mut out| {
            write(&mut out)?;
            out.flush()
        });
        if let Err(e) = written {
            let _ = fs::remove_file(&part);
            return Err(format!("cannot write {}: {e}", part.display()));
        }

        let checked = File::open(&part).map_err(|e| e.to_string()).and_then(check);
        match checked {
            Ok(value) => {
                if let Err(e) = fs::rename(&part, &finished) {
                    let _ = fs::remove_file(&part);
                    return Err(format!("cannot save {}: {e}", finished.display()));
                }
                let _ = fs::remove_file(self.marker(key));
                Ok(value)
            }
            Err(e) => {
                let _ = fs::remove_file(&part);
                Err(e)
            }
        }
    }

    /// Keeps the saved files whose names start with `prefix` within `max_bytes` in total, deleting
    /// the ones saved longest ago first. Other files are left alone.
    pub fn prune(&self, prefix: &str, max_bytes: u64) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
            .filter_map(|e| e.ok())
            .filter(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.starts_with(prefix) && !name.ends_with(".part")
            })
            .filter_map(|e| {
                let m = e.metadata().ok()?;
                Some((m.modified().ok()?, m.len(), e.path()))
            })
            .collect();
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        files.sort();
        for (_, len, path) in files {
            if total <= max_bytes {
                break;
            }
            if fs::remove_file(path).is_ok() {
                total -= len;
            }
        }
    }

    fn marker(&self, key: &str) -> PathBuf {
        PathBuf::from(format!("{}.none", self.path(key).display()))
    }

    /// Records that `key` does not exist at the source. Calling it again refreshes the time.
    pub fn mark_missing(&self, key: &str) {
        if fs::create_dir_all(&self.dir).is_ok() {
            let _ = File::create(self.marker(key));
        }
    }

    /// True when `key` was marked missing less than `ttl` ago.
    pub fn is_missing(&self, key: &str, ttl: Duration) -> bool {
        fs::metadata(self.marker(key))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .map_or(false, |age| age < ttl)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// A fresh, empty folder per test.
    fn cache(name: &str) -> Cache {
        let dir = std::env::temp_dir().join(format!("mma-cache-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        Cache::new(dir)
    }

    fn read_all(mut f: File) -> String {
        let mut s = String::new();
        f.read_to_string(&mut s).unwrap();
        s
    }

    fn files(c: &Cache) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(c.dir())
            .map(|d| d.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        v.sort();
        v
    }

    #[test]
    fn a_saved_file_can_be_opened_and_leaves_no_temp_file() {
        let c = cache("roundtrip");
        assert!(c.open("a.txt").is_none());
        let len = c.put("a.txt", |w| w.write_all(b"hello"), |f| Ok(read_all(f).len())).unwrap();
        assert_eq!(len, 5);
        assert_eq!(read_all(c.open("a.txt").unwrap()), "hello");
        assert_eq!(files(&c), vec!["a.txt"]);
        // Saving again replaces it.
        c.put("a.txt", |w| w.write_all(b"newer"), |_| Ok(())).unwrap();
        assert_eq!(read_all(c.open("a.txt").unwrap()), "newer");
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn a_refused_file_is_not_cached_and_does_not_replace_the_old_one() {
        let c = cache("refused");
        c.put("a.txt", |w| w.write_all(b"good"), |_| Ok(())).unwrap();
        let r: Result<(), String> = c.put("a.txt", |w| w.write_all(b"<html>"), |_| Err("not data".into()));
        assert_eq!(r.unwrap_err(), "not data");
        assert_eq!(read_all(c.open("a.txt").unwrap()), "good");
        assert_eq!(files(&c), vec!["a.txt"]);
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn a_failed_write_leaves_nothing_behind() {
        let c = cache("failwrite");
        let r: Result<(), String> =
            c.put("a.txt", |_| Err(io::Error::new(io::ErrorKind::Other, "disk gone")), |_| Ok(()));
        assert!(r.unwrap_err().contains("disk gone"));
        assert!(files(&c).is_empty());
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn remove_forgets_a_file() {
        let c = cache("remove");
        c.put("a.txt", |w| w.write_all(b"x"), |_| Ok(())).unwrap();
        c.remove("a.txt");
        assert!(c.open("a.txt").is_none());
        c.remove("never-there.txt"); // not an error
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn a_missing_marker_is_trusted_only_for_its_ttl_and_a_save_clears_it() {
        let c = cache("missing");
        assert!(!c.is_missing("AUS", Duration::from_secs(3600)));
        c.mark_missing("AUS");
        assert!(c.is_missing("AUS", Duration::from_secs(3600)));
        assert!(!c.is_missing("AUS", Duration::ZERO)); // older than a zero ttl: ask again
        assert!(!c.is_missing("NZL", Duration::from_secs(3600))); // per key
        c.put("AUS", |w| w.write_all(b"x"), |_| Ok(())).unwrap();
        assert!(!c.is_missing("AUS", Duration::from_secs(3600)));
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn prune_drops_the_oldest_files_of_one_kind() {
        let c = cache("prune");
        for name in ["blk_a", "blk_b", "blk_c", "mask"] {
            c.put(name, |w| w.write_all(&[0u8; 100]), |_| Ok(())).unwrap();
            std::thread::sleep(Duration::from_millis(30));
        }
        c.prune("blk_", 300);
        assert_eq!(files(&c).len(), 4, "within the cap nothing goes");
        c.prune("blk_", 250);
        assert_eq!(files(&c), vec!["blk_b", "blk_c", "mask"]);
        c.prune("blk_", 0);
        assert_eq!(files(&c), vec!["mask"]);
        let _ = fs::remove_dir_all(c.dir());
    }

    #[test]
    fn keys_cannot_leave_the_cache_folder() {
        let c = cache("keys");
        for key in ["../x", "a/b", "a\\b", "..", ".", "", "C:\\x"] {
            let p = c.path(key);
            assert_eq!(p.parent(), Some(c.dir()), "{key:?} gave {p:?}");
            assert_ne!(p, c.dir().to_path_buf());
        }
        assert_eq!(flat("AUS-ADM2.geojson"), "AUS-ADM2.geojson");
    }

    #[test]
    fn the_folder_is_under_the_data_dir_or_temp() {
        assert_eq!(Cache::for_plugin(Some("d"), "thing").dir(), Path::new("d").join("thing-cache"));
        assert_eq!(Cache::for_plugin(None, "thing").dir(), std::env::temp_dir().join("mma-thing"));
        assert_eq!(Cache::for_plugin(Some(""), "thing").dir(), std::env::temp_dir().join("mma-thing"));
    }

    #[test]
    fn threads_saving_the_same_key_at_once_do_not_clash() {
        let c = std::sync::Arc::new(cache("threads"));
        let handles: Vec<_> = (0..16)
            .map(|_| {
                let c = c.clone();
                std::thread::spawn(move || {
                    c.put(
                        "same.bin",
                        |w| w.write_all(&vec![7u8; 100_000]),
                        |mut f| {
                            let mut bytes = Vec::new();
                            f.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
                            if bytes.len() == 100_000 && bytes.iter().all(|&b| b == 7) {
                                Ok(())
                            } else {
                                Err("torn file".to_string())
                            }
                        },
                    )
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap().unwrap();
        }
        assert_eq!(files(&c), vec!["same.bin"]); // no leftover temp files
        let _ = fs::remove_dir_all(c.dir());
    }
}
