use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    ops::RangeInclusive,
    path::{Path, PathBuf},
};

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

const MEMORY_HEADER: &str = "# TuneAmp Radio DJ memory\n\n";
const MEMORY_BYTES: usize = 4096;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(try_from = "u8")]
pub struct Frequency(u8);

impl Default for Frequency {
    fn default() -> Self {
        Self(3)
    }
}

impl TryFrom<u8> for Frequency {
    type Error = &'static str;

    fn try_from(value: u8) -> std::result::Result<Self, Self::Error> {
        match value {
            1..=5 => Ok(Self(value)),
            _ => Err("DJ frequency must be from 1 to 5"),
        }
    }
}

impl Frequency {
    fn song_range(self) -> RangeInclusive<u8> {
        [30..=40, 20..=30, 10..=20, 6..=10, 3..=5][usize::from(self.0 - 1)].clone()
    }

    fn interval(self) -> u8 {
        fastrand::u8(self.song_range())
    }
}

#[derive(Clone, Copy, Default)]
pub struct Settings {
    pub enabled: bool,
    pub frequency: Frequency,
}

#[derive(Default)]
pub struct Cadence {
    target: Option<u8>,
    completed: u8,
    generation: u64,
    frequency: Frequency,
}

impl Cadence {
    pub fn enabled(&self) -> bool {
        self.target.is_some()
    }

    pub fn set(&mut self, enabled: Option<bool>, frequency: Option<Frequency>) -> Settings {
        let enabled = enabled.unwrap_or_else(|| self.enabled());
        let frequency = frequency.unwrap_or(self.frequency);
        let toggled = enabled != self.enabled();
        if toggled {
            self.generation += 1;
            self.completed = 0;
        }
        if toggled || frequency != self.frequency {
            self.frequency = frequency;
            self.target = enabled.then(|| frequency.interval());
        }
        Settings { enabled, frequency }
    }

    pub fn track(&self) -> Option<(u64, bool)> {
        self.target
            .map(|target| (self.generation, self.completed + 1 >= target))
    }

    pub fn complete(&mut self, generation: u64, scheduled: bool) -> bool {
        if generation != self.generation {
            return false;
        }
        let Some(target) = self.target else {
            return false;
        };
        self.completed += 1;
        // If the new cadence became due mid-song, prepare the break during
        // the next song so the transition has the usual preparation time.
        if self.completed >= target && scheduled {
            self.completed = 0;
            self.target = Some(self.frequency.interval());
            return true;
        }
        false
    }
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
        cadence.set(Some(true), None);
        for _ in 0..100 {
            let mut songs = 0;
            loop {
                songs += 1;
                let (generation, due) = cadence.track().unwrap();
                assert_eq!(cadence.complete(generation, due), due);
                if due {
                    break;
                }
            }
            assert!((10..=20).contains(&songs));
        }
        let (before_toggle, _) = cadence.track().unwrap();
        cadence.set(Some(false), None);
        assert!(!cadence.complete(before_toggle, false));
        assert!(cadence.track().is_none());
        cadence.set(Some(true), None);
        assert!(!cadence.complete(before_toggle, false));
        assert!((10..=20).contains(&cadence.target.unwrap()));
    }

    #[test]
    fn frequency_maps_all_five_stops_to_random_song_ranges() {
        for (value, range) in [
            (1, 30..=40),
            (2, 20..=30),
            (3, 10..=20),
            (4, 6..=10),
            (5, 3..=5),
        ] {
            let frequency = Frequency::try_from(value).unwrap();
            assert_eq!(frequency.song_range(), range);
            let mut cadence = Cadence::default();
            cadence.set(Some(true), Some(frequency));
            for _ in 0..25 {
                let mut songs = 0;
                loop {
                    songs += 1;
                    let (generation, due) = cadence.track().unwrap();
                    if cadence.complete(generation, due) {
                        break;
                    }
                }
                assert!(range.contains(&songs));
            }
        }
    }

    #[test]
    fn frequency_changes_keep_completed_songs_and_reschedule_pending_breaks() {
        let mut cadence = Cadence::default();
        let frequent = Frequency::try_from(5).unwrap();
        let infrequent = Frequency::try_from(1).unwrap();
        cadence.set(Some(true), Some(infrequent));
        for _ in 0..6 {
            let (generation, false) = cadence.track().unwrap() else {
                panic!("break due early")
            };
            assert!(!cadence.complete(generation, false));
        }

        let (current, false) = cadence.track().unwrap() else {
            panic!("break due early")
        };
        cadence.set(None, Some(frequent));
        assert!(!cadence.complete(current, false));
        assert_eq!(cadence.completed, 7);
        assert_eq!(cadence.track(), Some((current, true)));

        cadence.set(None, Some(infrequent));
        assert!(!cadence.complete(current, true));
        assert_eq!(cadence.completed, 8);
        assert_eq!(cadence.track(), Some((current, false)));
        let target = cadence.target;
        cadence.set(Some(true), Some(infrequent));
        assert_eq!(cadence.target, target);

        cadence.set(None, Some(frequent));
        let (generation, due) = cadence.track().unwrap();
        assert!(cadence.complete(generation, due));
        assert_eq!(cadence.completed, 0);
        assert!((3..=5).contains(&cadence.target.unwrap()));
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
