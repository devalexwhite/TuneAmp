use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

use anyhow::Result;
use serde::Serialize;
use tokio::sync::oneshot;

const MEMORY_HEADER: &str = "# TuneAmp Radio DJ memory\n\n";
const MEMORY_BYTES: usize = 4096;

#[derive(Default)]
pub struct Cadence {
    remaining: Option<u8>,
    generation: u64,
}

impl Cadence {
    pub fn enabled(&self) -> bool {
        self.remaining.is_some()
    }

    pub fn set(&mut self, enabled: bool) {
        if enabled != self.enabled() {
            self.generation += 1;
            self.remaining = enabled.then(interval);
        }
    }

    pub fn track(&self) -> Option<(u64, bool)> {
        self.remaining.map(|left| (self.generation, left == 1))
    }

    pub fn complete(&mut self, generation: u64) -> bool {
        if generation != self.generation {
            return false;
        }
        let Some(remaining) = &mut self.remaining else {
            return false;
        };
        *remaining -= 1;
        if *remaining == 0 {
            *remaining = interval();
            return true;
        }
        false
    }
}

fn interval() -> u8 {
    fastrand::u8(10..=20)
}

#[derive(Serialize)]
pub struct Context {
    pub genre: String,
    pub style: String,
    pub theme: Option<String>,
    pub previous_lyrics: Option<String>,
    pub upcoming_lyrics: Option<String>,
    pub memory_path: PathBuf,
}

pub struct Job {
    pub context: Context,
    pub result: oneshot::Sender<Break>,
}

pub struct Break {
    pub pcm: Vec<u8>,
    pub script: String,
    pub lore: String,
}

pub fn memory_path() -> PathBuf {
    std::env::var_os("TUNEAMP_DJ_MEMORY")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("XDG_STATE_HOME")
                .filter(|path| !path.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state"))
                })
                .unwrap_or_else(|| PathBuf::from(".tuneamp-state"))
                .join("tuneamp/memory.md")
        })
}

pub fn remember(path: &Path, lore: &str) -> Result<()> {
    let lore: String = lore
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect();
    if lore.is_empty() {
        return Ok(());
    }
    let parent = path
        .parent()
        .filter(|part| !part.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    // Keep the lock on a separate inode so it survives replacement of memory.md.
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("md.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;

    let mut existing = Vec::new();
    match File::open(path) {
        Ok(mut file) => {
            let length = file.metadata()?.len();
            file.seek(SeekFrom::Start(length.saturating_sub(MEMORY_BYTES as u64)))?;
            file.take(MEMORY_BYTES as u64).read_to_end(&mut existing)?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let old = String::from_utf8_lossy(&existing);
    let entries = old.lines().filter_map(|line| line.strip_prefix("- "));
    if entries.clone().any(|note| note == lore) {
        return Ok(());
    }
    let mut entries: Vec<_> = entries.chain([lore.as_str()]).collect();
    let mut total = MEMORY_HEADER.len() + entries.iter().map(|line| line.len() + 3).sum::<usize>();
    let mut drop_count = 0;
    while total > MEMORY_BYTES {
        total -= entries[drop_count].len() + 3;
        drop_count += 1;
    }
    entries.drain(..drop_count);

    let mut replacement = tempfile::NamedTempFile::new_in(parent)?;
    replacement.write_all(MEMORY_HEADER.as_bytes())?;
    for entry in entries {
        writeln!(replacement, "- {entry}")?;
    }
    replacement.as_file().sync_all()?;
    replacement.persist(path)?;
    File::open(parent)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cadence_counts_full_songs_and_discards_progress_after_a_toggle() {
        let mut cadence = Cadence::default();
        assert!(cadence.track().is_none());
        for _ in 0..100 {
            cadence.set(true);
            let mut songs = 0;
            loop {
                songs += 1;
                let (generation, due) = cadence.track().unwrap();
                assert_eq!(cadence.complete(generation), due);
                if due {
                    break;
                }
            }
            assert!((10..=20).contains(&songs));
        }
        let (before_toggle, _) = cadence.track().unwrap();
        cadence.set(false);
        assert!(!cadence.complete(before_toggle));
        assert!(cadence.track().is_none());
        cadence.set(true);
        assert!(!cadence.complete(before_toggle));
        assert!((10..=20).contains(&cadence.remaining.unwrap()));
    }

    #[test]
    fn memory_survives_sessions_and_bounds_concurrent_writes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("memory.md");
        remember(&path, "Mara fixes the rain gauges.").unwrap();
        remember(&path, "Mara fixes the rain gauges.").unwrap();
        assert_eq!(
            fs::read_to_string(&path).unwrap().matches("Mara").count(),
            1
        );
        std::thread::scope(|scope| {
            for number in 0..8 {
                let path = &path;
                scope.spawn(move || remember(path, &format!("Caller {number}")).unwrap());
            }
        });
        assert_eq!(
            fs::read_to_string(&path)
                .unwrap()
                .matches("- Caller ")
                .count(),
            8
        );
        for number in 0..80 {
            remember(&path, &format!("Signal {number} from {}", "雨".repeat(100))).unwrap();
        }
        let memory = fs::read_to_string(path).unwrap();
        assert!(memory.len() <= MEMORY_BYTES);
        assert!(memory.starts_with(MEMORY_HEADER));
        assert!(memory.contains("- Signal 79 "));
        assert!(!memory.contains("- Mara"));
    }
}
