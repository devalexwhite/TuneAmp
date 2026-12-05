use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result};
use axum::body::Bytes;
use serde::Serialize;
use tokio::{
    sync::{broadcast, mpsc, oneshot, watch},
    time::{Instant, sleep},
};
use tokio_util::sync::CancellationToken;

use crate::{
    audio::{self, AudioLevels},
    dj,
    inference::{Benchmark, Model, Worker, WorkerConfig},
};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Standby,
    Buffering,
    Live,
    Failed,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LyricLanguage {
    #[default]
    English,
    Chinese,
    Japanese,
}

impl LyricLanguage {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "english" => Some(Self::English),
            "chinese" => Some(Self::Chinese),
            "japanese" => Some(Self::Japanese),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::English => "english",
            Self::Chinese => "chinese",
            Self::Japanese => "japanese",
        }
    }
}

#[derive(Clone, Serialize)]
struct StationStatus {
    id: u64,
    genre: String,
    vocals: bool,
    lyric_language: LyricLanguage,
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_lyrics: Option<String>,
    radio_dj: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    dj_transcript: Option<String>,
    phase: Phase,
    segments_generated: u64,
    transitions: u64,
    latest_segment: Option<Benchmark>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
enum WorkerStatus {
    Standby,
    Starting,
    Ready(Model),
    Restarting,
}

#[derive(Serialize)]
pub struct Status {
    worker: WorkerStatus,
    station: Option<StationStatus>,
}

pub struct Segment {
    pub pcm: Vec<u8>,
    pub lyrics: Option<String>,
}

pub struct DjSlot {
    generation: u64,
    result: Option<oneshot::Receiver<dj::Break>>,
}

const MAX_LEVELS_HISTORY: usize = 160; // ~8 seconds at 50 ms per frame.
const MAX_LISTENER_ORIGINS: usize = 64;

pub struct Station {
    pub id: u64,
    pub cancelled: CancellationToken,
    audio: broadcast::Sender<Bytes>,
    levels: watch::Sender<AudioLevels>,
    levels_history: Mutex<VecDeque<AudioLevels>>,
    listener_origins: Mutex<HashMap<String, u64>>,
    prompt: String,
    pub vocals: bool,
    lyric_language: LyricLanguage,
    lyric_theme: Option<String>,
    segments: mpsc::Sender<Segment>,
    dj_cadence: Mutex<dj::Cadence>,
    dj_jobs: mpsc::Sender<dj::Job>,
    dj_queue: tokio::sync::Mutex<mpsc::Receiver<dj::Job>>,
    memory_path: std::path::PathBuf,
    status: Mutex<StationStatus>,
}

impl Station {
    fn new(
        id: u64,
        genre: String,
        vocals: bool,
        lyric_language: LyricLanguage,
        lyric_theme: Option<String>,
        cancelled: CancellationToken,
    ) -> (Arc<Self>, mpsc::Receiver<Segment>) {
        let (segments, queue) = mpsc::channel(2);
        let (dj_jobs, dj_queue) = mpsc::channel(1);
        let (audio, _) = broadcast::channel(256);
        let (levels, _) = watch::channel(AudioLevels::default());
        let prompt = station_prompt(&genre).to_owned();
        let status = Mutex::new(StationStatus {
            id,
            genre,
            vocals,
            lyric_language,
            lyric_theme: lyric_theme.clone(),
            current_lyrics: None,
            radio_dj: false,
            dj_transcript: None,
            phase: Phase::Standby,
            segments_generated: 0,
            transitions: 0,
            latest_segment: None,
        });
        (
            Arc::new(Self {
                id,
                cancelled,
                audio,
                levels,
                levels_history: Mutex::new(VecDeque::with_capacity(MAX_LEVELS_HISTORY)),
                listener_origins: Mutex::new(HashMap::new()),
                prompt,
                vocals,
                lyric_language,
                lyric_theme,
                segments,
                dj_cadence: Mutex::default(),
                dj_jobs,
                dj_queue: tokio::sync::Mutex::new(dj_queue),
                memory_path: dj::memory_path(),
                status,
            }),
            queue,
        )
    }

    pub fn set_phase(&self, phase: Phase) {
        let mut status = self.status.lock().unwrap();
        status.phase = phase;
        if matches!(phase, Phase::Failed) {
            status.dj_transcript = None;
        }
    }

    pub fn send_audio(&self, bytes: Bytes) {
        let _ = self.audio.send(bytes);
    }

    pub fn send_levels(&self, levels: AudioLevels) {
        {
            let mut history = self.levels_history.lock().unwrap();
            if history.len() >= MAX_LEVELS_HISTORY {
                history.pop_front();
            }
            history.push_back(levels);
        }
        self.levels.send_replace(levels);
    }

    pub fn record_listener_origin(&self, token: &str) {
        let origin_ms = self.levels.borrow().stream_ms;
        let mut origins = self.listener_origins.lock().unwrap();
        if origins.len() >= MAX_LISTENER_ORIGINS && !origins.contains_key(token) {
            origins.clear();
        }
        origins.insert(token.to_owned(), origin_ms);
    }

    pub fn listener_origin(&self, token: &str) -> Option<u64> {
        self.listener_origins.lock().unwrap().get(token).copied()
    }

    pub fn levels_snapshot(
        &self,
        token: Option<&str>,
    ) -> (Option<u64>, Vec<AudioLevels>, watch::Receiver<AudioLevels>) {
        let rx = self.levels.subscribe();
        let origin_ms =
            token.and_then(|key| self.listener_origins.lock().unwrap().get(key).copied());
        let buffered = if let Some(origin) = origin_ms {
            self.levels_history
                .lock()
                .unwrap()
                .iter()
                .copied()
                .filter(|frame| frame.stream_ms >= origin)
                .collect()
        } else {
            Vec::new()
        };
        (origin_ms, buffered, rx)
    }

    pub fn set_current_lyrics(&self, lyrics: Option<String>) {
        self.status.lock().unwrap().current_lyrics = lyrics;
    }

    pub fn note_transition(&self) {
        self.status.lock().unwrap().transitions += 1;
    }

    fn set_dj(&self, enabled: bool) {
        let mut cadence = self.dj_cadence.lock().unwrap();
        cadence.set(enabled);
        self.status.lock().unwrap().radio_dj = enabled;
    }

    pub fn begin_track(&self, current: &Segment, upcoming: Option<&Segment>) -> Option<DjSlot> {
        let (generation, due) = self.dj_cadence.lock().unwrap().track()?;
        let result = due.then(|| {
            let (result, receiver) = oneshot::channel();
            let context = dj::Context {
                genre: self.status.lock().unwrap().genre.clone(),
                style: self.prompt.clone(),
                theme: self.lyric_theme.clone(),
                previous_lyrics: current.lyrics.clone(),
                upcoming_lyrics: upcoming.and_then(|track| track.lyrics.clone()),
                memory_path: self.memory_path.clone(),
            };
            let _ = self.dj_jobs.try_send(dj::Job { context, result });
            receiver
        });
        Some(DjSlot { generation, result })
    }

    pub fn finish_track(&self, slot: Option<DjSlot>) -> Option<dj::Break> {
        let DjSlot { generation, result } = slot?;
        let mut cadence = self.dj_cadence.lock().unwrap();
        if !cadence.complete(generation) {
            return None;
        }
        // The broadcast can always take the ordinary music transition immediately.
        let mut result = result?;
        let clip = result.try_recv().ok()?;
        let mut status = self.status.lock().unwrap();
        status.current_lyrics = None;
        status.dj_transcript = Some(clip.script.clone());
        Some(clip)
    }

    pub fn finish_dj(&self, lore: String) {
        self.status.lock().unwrap().dj_transcript = None;
        let path = self.memory_path.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(error) = dj::remember(&path, &lore) {
                tracing::warn!(%error, "could not save Radio DJ memory");
            }
        });
    }

    async fn next_dj_job(&self) -> Option<dj::Job> {
        self.dj_queue.lock().await.recv().await
    }

    fn note_segment(&self, benchmark: Benchmark) {
        let mut status = self.status.lock().unwrap();
        status.segments_generated += 1;
        tracing::info!(
            station = self.id,
            segment = status.segments_generated,
            vocals = self.vocals,
            ?benchmark,
            "generated music"
        );
        status.latest_segment = Some(benchmark);
    }
}

pub struct Radio {
    selected: watch::Sender<Selection>,
    next_id: AtomicU64,
    worker: Mutex<WorkerStatus>,
    shutdown: CancellationToken,
}

struct Selection {
    station: Option<Arc<Station>>,
    listeners: usize,
    idle_since: Instant,
}

#[derive(Debug)]
pub enum ListenError {
    StationNotFound,
    StationUnavailable,
}

pub struct Listener {
    pub station: Arc<Station>,
    pub audio: broadcast::Receiver<Bytes>,
    radio: Arc<Radio>,
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.radio.selected.send_if_modified(|selected| {
            let Some(station) = &selected.station else {
                return false;
            };
            if !Arc::ptr_eq(station, &self.station) {
                return false;
            }
            selected.listeners -= 1;
            if selected.listeners != 0 {
                return false;
            }
            selected.idle_since = Instant::now();
            // Start the next playback at the opening, keeping the station ID
            // so anyone with the current page can resume it.
            if !self.station.cancelled.is_cancelled() {
                self.station.cancelled.cancel();
                let status = self.station.status.lock().unwrap();
                selected.station = Some(self.radio.new_station(
                    self.station.id,
                    status.genre.clone(),
                    self.station.vocals,
                    self.station.lyric_language,
                    self.station.lyric_theme.clone(),
                    status.radio_dj,
                ));
            }
            true
        });
    }
}

impl Radio {
    pub fn new(shutdown: CancellationToken) -> Self {
        Self {
            selected: watch::Sender::new(Selection {
                station: None,
                listeners: 0,
                idle_since: Instant::now(),
            }),
            next_id: AtomicU64::new(1),
            worker: Mutex::new(WorkerStatus::Standby),
            shutdown,
        }
    }

    pub fn tune(
        &self,
        genre: String,
        vocals: bool,
        lyric_language: LyricLanguage,
        lyric_theme: Option<String>,
        radio_dj: bool,
    ) -> Status {
        let mut tuned = None;
        self.selected.send_modify(|selected| {
            if let Some(station) = selected.station.take() {
                station.cancelled.cancel();
            }
            if selected.listeners != 0 {
                selected.listeners = 0;
                selected.idle_since = Instant::now();
            }
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            let station =
                self.new_station(id, genre, vocals, lyric_language, lyric_theme, radio_dj);
            selected.station = Some(station.clone());
            tuned = Some(station);
        });
        self.status_for(tuned.as_deref())
    }

    fn new_station(
        &self,
        id: u64,
        genre: String,
        vocals: bool,
        lyric_language: LyricLanguage,
        lyric_theme: Option<String>,
        radio_dj: bool,
    ) -> Arc<Station> {
        let (station, queue) = Station::new(
            id,
            genre,
            vocals,
            lyric_language,
            lyric_theme,
            self.shutdown.child_token(),
        );
        station.set_dj(radio_dj);
        tokio::spawn(audio::broadcast(station.clone(), queue));
        station
    }

    pub fn set_dj(&self, id: u64, enabled: bool) -> Option<Status> {
        let selection = self.selected.borrow();
        let station = selection
            .station
            .as_ref()
            .filter(|station| station.id == id)?;
        station.set_dj(enabled);
        Some(self.status_for(Some(station)))
    }

    pub fn listen(self: &Arc<Self>, id: u64) -> Result<Listener, ListenError> {
        let mut listener = Err(ListenError::StationNotFound);
        self.selected.send_if_modified(|selected| {
            let Some(station) = &selected.station else {
                return false;
            };
            if station.id != id {
                return false;
            }
            if station.cancelled.is_cancelled() {
                listener = Err(ListenError::StationUnavailable);
                return false;
            }
            // Subscribe before signalling demand. The first listener can
            // receive every encoded byte even before Hyper polls the body.
            listener = Ok(Listener {
                station: station.clone(),
                audio: station.audio.subscribe(),
                radio: self.clone(),
            });
            selected.listeners += 1;
            if selected.listeners == 1 {
                station.set_phase(Phase::Buffering);
                return true;
            }
            false
        });
        listener
    }

    pub fn station(&self) -> Option<Arc<Station>> {
        self.selected.borrow().station.clone()
    }

    pub fn status(&self) -> Status {
        self.status_for(self.station().as_deref())
    }

    fn status_for(&self, station: Option<&Station>) -> Status {
        Status {
            worker: self.worker.lock().unwrap().clone(),
            station: station.map(|station| station.status.lock().unwrap().clone()),
        }
    }

    pub async fn supervise(&self, config: WorkerConfig, idle_grace: Duration) {
        let mut selected = self.selected.subscribe();
        loop {
            tokio::select! {
                biased;
                _ = self.shutdown.cancelled() => return,
                _ = selected.wait_for(|state| state.listeners != 0) => {}
            }
            *self.worker.lock().unwrap() = WorkerStatus::Starting;
            let interruption = match Worker::start(&config) {
                Ok(mut worker) => {
                    let idle = Self::wait_for_idle(selected.clone(), idle_grace);
                    let interruption = tokio::select! {
                        biased;
                        _ = self.shutdown.cancelled() => None,
                        _ = idle => None,
                        result = self.run(&mut worker, &mut selected) => Some(result),
                    };
                    worker.stop().await;
                    if interruption.is_none() {
                        tracing::info!("inference worker stopped");
                    }
                    interruption
                }
                Err(error) => Some(Err(error)),
            };
            if let Some(Err(error)) = interruption {
                tracing::warn!(%error, "inference worker interrupted");
                *self.worker.lock().unwrap() = WorkerStatus::Restarting;
                tokio::select! {
                    _ = self.shutdown.cancelled() => return,
                    _ = sleep(Duration::from_secs(3)) => {}
                }
            }
            *self.worker.lock().unwrap() = WorkerStatus::Standby;
        }
    }

    async fn wait_for_idle(mut selected: watch::Receiver<Selection>, grace: Duration) {
        loop {
            let remaining = {
                let selection = selected.borrow_and_update();
                (selection.listeners == 0)
                    .then(|| grace.saturating_sub(selection.idle_since.elapsed()))
            };
            if let Some(remaining) = remaining {
                if remaining.is_zero() {
                    return;
                }
                tokio::select! {
                    _ = selected.changed() => {}
                    _ = sleep(remaining) => {}
                }
            } else {
                let _ = selected.changed().await;
            }
        }
    }

    async fn run(
        &self,
        worker: &mut Worker,
        selected: &mut watch::Receiver<Selection>,
    ) -> Result<()> {
        let model = worker.ready().await?;
        tracing::info!(model = %model.model, gpu = %model.gpu, precision = %model.precision, "model ready");
        *self.worker.lock().unwrap() = WorkerStatus::Ready(model);

        loop {
            let station = {
                let selection = selected.borrow_and_update();
                selection
                    .station
                    .clone()
                    .filter(|_| selection.listeners != 0)
            };
            let Some(station) = station.filter(|station| !station.cancelled.is_cancelled()) else {
                selected.changed().await.context("tuner closed")?;
                continue;
            };
            let reservation = tokio::select! {
                biased;
                _ = selected.changed() => continue,
                Some(job) = station.next_dj_job() => {
                    worker.prepare_dj(job).await?;
                    continue;
                }
                result = station.segments.reserve() => result,
            };
            let Ok(permit) = reservation else {
                selected.changed().await.context("tuner closed")?;
                continue;
            };
            if station.cancelled.is_cancelled() {
                continue;
            }
            // A retune can discard this result, but let the request finish to preserve
            // the worker's framing and keep the loaded model available for the new station.
            let radio_dj = station.dj_cadence.lock().unwrap().enabled();
            let (mut pcm, benchmark, lyrics) = worker
                .generate(
                    &station.prompt,
                    station.vocals,
                    station.lyric_theme.as_deref(),
                    station.lyric_language.as_str(),
                    radio_dj,
                )
                .await?;
            if !station.cancelled.is_cancelled() {
                if let Err(error) = audio::prepare_clip(&mut pcm, station.vocals) {
                    tracing::warn!(station = station.id, %error, "skipped quiet audio");
                    continue;
                }
                station.note_segment(benchmark);
                permit.send(Segment { pcm, lyrics });
            }
        }
    }
}

fn station_prompt(genre: &str) -> &str {
    match genre.to_ascii_lowercase().as_str() {
        "blade runner synthwave" => {
            "Cinematic retro-futurist synthwave, slow pulsing analog bass, expansive polyphonic synth pads, distant drums, bittersweet lead melody, rain-soaked neon skyline mood"
        }
        "cyberpunk noir" => {
            "Cyberpunk noir, shadowy synth sequences, gritty bass lines, sparse broken electronic drums, tense atmosphere, subtle industrial texture"
        }
        "lo-fi rain" => {
            "Mellow lo-fi hip hop, muted drums, warm Rhodes piano, soft tape hiss and distant rainfall, close and relaxed"
        }
        "dark ambient" => {
            "Dark ambient drone, slow evolving low frequencies, granular texture, distant metallic echoes, minimal melody, no drums"
        }
        "midnight jazz noir" => {
            "Late-night jazz noir, brushed drums, upright bass, muted trumpet and warm piano voicings, smoky intimacy, understated swing"
        }
        "industrial techno" => {
            "Industrial techno, steady warehouse kick, metallic percussion, clipped bass sequence, dark repetitive groove"
        }
        _ => genre,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::{FRAME_BYTES, SAMPLE_RATE};
    use std::{process::Stdio, time::SystemTime};
    use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

    const TEST_WORKER: &str = r#"
import json, math, os, struct, sys
from pathlib import Path

with Path(__file__).with_suffix(".events").open("a", buffering=1) as events:
    print(f"start {os.getpid()}", file=events)
    print(json.dumps(dict(type="ready", model="Fixture", gpu="Fixture", precision="f32")), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        if request.get("type") == "dj":
            frames = [0.2 * math.sin(math.tau * 500 * i / 48000) for i in range(48000)]
            pcm = b"".join(struct.pack("<ff", frame, frame) for frame in frames) * 10
            print(json.dumps(dict(type="dj", id=request["id"], bytes=len(pcm),
                                  script="Mara sent word from Canal Nine.", lore="Mara called.")), flush=True)
            sys.stdout.buffer.write(pcm)
            sys.stdout.buffer.flush()
            continue
        print("generate", file=events)
        seconds = request["seconds"]
        pcm = struct.pack("<ff", 0.25, 0.25) * (48000 * seconds)
        print(json.dumps(dict(type="segment", bytes=len(pcm), seconds=seconds,
                              generation_seconds=0, peak_allocated_mib=0, peak_reserved_mib=0)), flush=True)
        sys.stdout.buffer.write(pcm)
        sys.stdout.buffer.flush()
"#;

    async fn wait_until(mut condition: impl FnMut() -> bool) {
        timeout(Duration::from_secs(8), async {
            while !condition() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("condition did not become true");
    }

    #[tokio::test]
    async fn worker_follows_stream_demand_and_reuses_the_grace_period() {
        let timestamp = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("tuneamp-test-{}-{timestamp}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let script = dir.join("worker.py");
        let events_path = script.with_extension("events");
        std::fs::write(&script, TEST_WORKER).unwrap();
        let events = || std::fs::read_to_string(&events_path).unwrap_or_default();
        let worker_pids = || {
            events()
                .lines()
                .filter_map(|line| line.strip_prefix("start ").map(str::to_owned))
                .collect::<Vec<_>>()
        };
        let worker_is_stopped = |pid: &str| !std::path::Path::new("/proc").join(pid).exists();

        let shutdown = CancellationToken::new();
        let radio = Arc::new(Radio::new(shutdown.clone()));
        let grace = Duration::from_millis(500);
        let supervisor = tokio::spawn({
            let radio = radio.clone();
            async move {
                radio
                    .supervise(
                        WorkerConfig {
                            python: "python3".into(),
                            script,
                        },
                        grace,
                    )
                    .await;
            }
        });
        sleep(Duration::from_millis(100)).await;
        assert!(events().is_empty(), "worker spawned on boot");

        radio.tune(
            "First".to_owned(),
            false,
            LyricLanguage::English,
            None,
            false,
        );
        let id = radio.station().unwrap().id;
        crate::stream_headers(axum::extract::State(radio.clone()), axum::extract::Path(id))
            .await
            .unwrap();
        sleep(Duration::from_millis(100)).await;
        assert!(events().is_empty(), "worker spawned without a listener");

        let mut first = radio.listen(id).unwrap();
        let second = radio.listen(id).unwrap();
        timeout(Duration::from_secs(8), first.audio.recv())
            .await
            .unwrap()
            .unwrap();
        let first_worker = worker_pids().pop().unwrap();
        drop(first);
        sleep(grace).await;
        assert!(
            !worker_is_stopped(&first_worker),
            "worker stopped with a listener"
        );
        drop(second);
        sleep(Duration::from_millis(100)).await;
        let idle_events = events();
        sleep(Duration::from_millis(100)).await;
        assert_eq!(events(), idle_events, "worker generated music during idle");

        radio.tune(
            "Retuned".to_owned(),
            false,
            LyricLanguage::English,
            None,
            false,
        );
        let new_id = radio.station().unwrap().id;
        let mut reconnected = radio.listen(new_id).unwrap();
        timeout(Duration::from_secs(8), reconnected.audio.recv())
            .await
            .unwrap()
            .unwrap();
        sleep(grace).await;
        assert_eq!(worker_pids(), std::slice::from_ref(&first_worker));
        drop(reconnected);

        wait_until(|| matches!(*radio.worker.lock().unwrap(), WorkerStatus::Standby)).await;
        assert!(worker_is_stopped(&first_worker));
        let mut reloaded = radio.listen(new_id).unwrap();
        timeout(Duration::from_secs(8), reloaded.audio.recv())
            .await
            .unwrap()
            .unwrap();
        let pids = worker_pids();
        assert_eq!(pids.len(), 2);
        assert_ne!(pids[0], pids[1]);

        shutdown.cancel();
        supervisor.await.unwrap();
        drop(reloaded);
        assert!(worker_is_stopped(&pids[1]));
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn vocal_clip(leading_silence: usize, opening_hz: f32, tail_hz: f32) -> Segment {
        let mut pcm = Vec::new();
        for frame in 0..SAMPLE_RATE * 26 / 10 {
            let t = frame as f32 / SAMPLE_RATE as f32;
            let sample = if frame < leading_silence {
                0.0
            } else if frame < leading_silence + SAMPLE_RATE * 35 / 100 {
                0.005 * (std::f32::consts::TAU * opening_hz * t).sin()
            } else {
                0.25 * (std::f32::consts::TAU * tail_hz * t).sin()
            };
            pcm.extend_from_slice(&sample.to_le_bytes());
            pcm.extend_from_slice(&sample.to_le_bytes());
        }
        Segment { pcm, lyrics: None }
    }

    fn tone_level(pcm: &[u8], start_centiseconds: usize, frequency: f32) -> f32 {
        let window = SAMPLE_RATE / 10;
        let (samples, _) = pcm.as_chunks::<4>();
        let start = SAMPLE_RATE * start_centiseconds / 100;
        let mut sine = 0.0;
        let mut cosine = 0.0;
        for (index, sample) in samples[start..start + window].iter().enumerate() {
            let phase = std::f32::consts::TAU * frequency * index as f32 / SAMPLE_RATE as f32;
            let sample = f32::from_le_bytes(*sample);
            sine += phase.sin() * sample;
            cosine += phase.cos() * sample;
        }
        2.0 * sine.hypot(cosine) / window as f32
    }

    fn advance_to_dj_track(station: &Station) {
        let mut cadence = station.dj_cadence.lock().unwrap();
        cadence.set(true);
        while let Some((generation, false)) = cadence.track() {
            assert!(!cadence.complete(generation));
        }
    }

    #[tokio::test]
    async fn toggling_off_rejects_a_prepared_break_and_restarts_the_cadence() {
        let (station, _queue) = Station::new(
            1,
            "Synthwave".into(),
            false,
            LyricLanguage::English,
            None,
            CancellationToken::new(),
        );
        station.set_dj(true);
        advance_to_dj_track(&station);
        let track = Segment {
            pcm: vec![],
            lyrics: None,
        };
        let slot = station.begin_track(&track, None);
        station
            .next_dj_job()
            .await
            .unwrap()
            .result
            .send(dj::Break {
                pcm: vec![],
                script: "Skipped.".into(),
                lore: "Skipped.".into(),
            })
            .ok()
            .unwrap();
        station.set_dj(false);
        station.set_dj(true);
        assert!(station.finish_track(slot).is_none());
        assert!(station.status.lock().unwrap().dj_transcript.is_none());

        advance_to_dj_track(&station);
        let slot = station.begin_track(&track, None);
        let unprepared = station.next_dj_job().await.unwrap();
        assert!(station.finish_track(slot).is_none());
        assert!(unprepared.result.is_closed());
    }

    #[tokio::test]
    async fn dj_break_and_both_vocal_openings_share_one_mp3_stream() {
        let directory = tempfile::tempdir().unwrap();
        let script = directory.path().join("worker.py");
        std::fs::write(&script, TEST_WORKER).unwrap();
        let mut worker = Worker::start(&WorkerConfig {
            python: "python3".into(),
            script,
        })
        .unwrap();
        worker.ready().await.unwrap();
        let shutdown = CancellationToken::new();
        let (mut station, queue) = Station::new(
            1,
            "Synthwave".into(),
            true,
            LyricLanguage::English,
            None,
            shutdown.child_token(),
        );
        let memory = directory.path().join("memory.md");
        Arc::get_mut(&mut station).unwrap().memory_path = memory.clone();
        station.set_dj(true);
        advance_to_dj_track(&station);
        let mut listener = station.audio.subscribe();
        let broadcast = tokio::spawn(audio::broadcast(station.clone(), queue));
        let mut first = vocal_clip(0, 1000.0, 250.0);
        first.lyrics = Some("Neon on the floodwater".into());
        let mut second = vocal_clip(0, 1500.0, 350.0);
        second.lyrics = Some("Last tram through the rain".into());
        station.segments.send(first).await.unwrap();
        station.segments.send(second).await.unwrap();
        let job = timeout(Duration::from_secs(2), station.next_dj_job())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            job.context.previous_lyrics.as_deref(),
            Some("Neon on the floodwater")
        );
        assert_eq!(
            job.context.upcoming_lyrics.as_deref(),
            Some("Last tram through the rain")
        );
        worker.prepare_dj(job).await.unwrap();

        let mut mp3 = Vec::new();
        timeout(Duration::from_secs(17), async {
            while mp3.len() < 207_000 {
                mp3.extend_from_slice(&listener.recv().await.unwrap());
                let status = station.status.lock().unwrap();
                if status.dj_transcript.is_some() && status.radio_dj {
                    assert!(status.current_lyrics.is_none());
                    drop(status);
                    station.set_dj(false);
                }
            }
        })
        .await
        .unwrap();
        shutdown.cancel();
        broadcast.await.unwrap();
        worker.stop().await;
        assert_eq!(station.status.lock().unwrap().transitions, 1);
        assert!(!station.status.lock().unwrap().radio_dj);
        assert_eq!(
            station.status.lock().unwrap().current_lyrics.as_deref(),
            Some("Last tram through the rain")
        );
        wait_until(|| memory.is_file()).await;
        assert!(
            std::fs::read_to_string(memory)
                .unwrap()
                .contains("- Mara called.")
        );

        let decoded = decode_mp3(mp3).await;
        assert!(tone_level(&decoded, 18, 1000.0) > 0.003);
        assert!(tone_level(&decoded, 300, 500.0) > 0.17);
        assert!(tone_level(&decoded, 300, 250.0) < 0.001);
        assert!(tone_level(&decoded, 1280, 1500.0) > 0.003);
        assert!(tone_level(&decoded, 1280, 500.0) < 0.001);
    }

    #[tokio::test]
    async fn instrumental_dj_break_fades_out_and_fades_in_smoothly() {
        let directory = tempfile::tempdir().unwrap();
        let script = directory.path().join("worker.py");
        std::fs::write(&script, TEST_WORKER).unwrap();
        let mut worker = Worker::start(&WorkerConfig {
            python: "python3".into(),
            script,
        })
        .unwrap();
        worker.ready().await.unwrap();
        let shutdown = CancellationToken::new();
        let (mut station, queue) = Station::new(
            1,
            "Synthwave".into(),
            false,
            LyricLanguage::English,
            None,
            shutdown.child_token(),
        );
        let memory = directory.path().join("memory.md");
        Arc::get_mut(&mut station).unwrap().memory_path = memory;
        station.set_dj(true);
        advance_to_dj_track(&station);
        let mut listener = station.audio.subscribe();
        let broadcast = tokio::spawn(audio::broadcast(station.clone(), queue));

        let make_tone = |freq_hz: f32, tenths: usize| {
            let mut pcm = Vec::new();
            for frame in 0..SAMPLE_RATE * tenths / 10 {
                let t = frame as f32 / SAMPLE_RATE as f32;
                let sample = 0.25 * (std::f32::consts::TAU * freq_hz * t).sin();
                pcm.extend_from_slice(&sample.to_le_bytes());
                pcm.extend_from_slice(&sample.to_le_bytes());
            }
            Segment { pcm, lyrics: None }
        };
        station.segments.send(make_tone(250.0, 26)).await.unwrap();
        station.segments.send(make_tone(350.0, 40)).await.unwrap();
        let job = timeout(Duration::from_secs(2), station.next_dj_job())
            .await
            .unwrap()
            .unwrap();
        worker.prepare_dj(job).await.unwrap();

        // 2.6s track 1 + 10.0s DJ + 2.6s track 2 = 15.2s (~243 kB at 128 kbps).
        let mut mp3 = Vec::new();
        timeout(Duration::from_secs(18), async {
            while mp3.len() < 230_000 {
                mp3.extend_from_slice(&listener.recv().await.unwrap());
            }
        })
        .await
        .unwrap();
        shutdown.cancel();
        broadcast.await.unwrap();
        worker.stop().await;

        let decoded = decode_mp3(mp3).await;
        // Track 1 (250 Hz) fades out smoothly between 0.6s and 2.6s.
        let out_early = tone_level(&decoded, 80, 250.0);
        let out_mid = tone_level(&decoded, 160, 250.0);
        let out_late = tone_level(&decoded, 240, 250.0);
        assert!(
            out_early > out_mid && out_mid > out_late,
            "expected smooth outgoing fade-out: early={out_early}, mid={out_mid}, late={out_late}"
        );
        // DJ break (500 Hz) plays cleanly in the middle.
        assert!(tone_level(&decoded, 500, 500.0) > 0.17);
        // Track 2 (350 Hz) starts at 12.6s and fades in smoothly over 1.5s.
        let in_early = tone_level(&decoded, 1270, 350.0);
        let in_mid = tone_level(&decoded, 1335, 350.0);
        let in_full = tone_level(&decoded, 1420, 350.0);
        assert!(
            in_early < in_mid && in_mid < in_full,
            "expected smooth incoming fade-in: early={in_early}, mid={in_mid}, full={in_full}"
        );
    }

    #[tokio::test]
    async fn delayed_stream_body_keeps_both_vocal_openings_through_mp3() {
        let shutdown = CancellationToken::new();
        let radio = Arc::new(Radio::new(shutdown.clone()));
        radio.tune(
            "Vocals".to_owned(),
            true,
            LyricLanguage::English,
            None,
            false,
        );
        let station = radio.station().unwrap();
        let mut listener = radio.listen(station.id).unwrap();
        let first = vocal_clip(0, 1_000.0, 250.0);
        let second = vocal_clip(SAMPLE_RATE * 15 / 100, 1_500.0, 350.0);
        assert_eq!(first.pcm.len(), SAMPLE_RATE * 26 / 10 * FRAME_BYTES);
        station.segments.send(first).await.unwrap();
        station.segments.send(second).await.unwrap();
        sleep(Duration::from_secs(1)).await;

        let mut mp3 = Vec::new();
        timeout(Duration::from_secs(8), async {
            while mp3.len() < 47_000 {
                mp3.extend_from_slice(&listener.audio.recv().await.unwrap());
            }
        })
        .await
        .expect("encoder did not produce both clips");
        shutdown.cancel();

        let decoded = decode_mp3(mp3).await;
        assert!(tone_level(&decoded, 18, 1_000.0) > 0.003);
        assert!(tone_level(&decoded, 278, 1_500.0) > 0.003);
        assert!(tone_level(&decoded, 278, 250.0) < 0.001);
    }

    async fn decode_mp3(mp3: Vec<u8>) -> Vec<u8> {
        let mut decoder = Command::new("ffmpeg")
            .args([
                "-loglevel",
                "error",
                "-f",
                "mp3",
                "-i",
                "pipe:0",
                "-ac",
                "1",
                "-f",
                "f32le",
                "pipe:1",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut input = decoder.stdin.take().unwrap();
        let (_, decoded) = tokio::try_join!(
            async move { input.write_all(&mp3).await },
            decoder.wait_with_output(),
        )
        .unwrap();
        assert!(decoded.status.success());
        decoded.stdout
    }

    #[test]
    fn displayed_lyrics_track_playing_segment_not_queued_generations() {
        let (station, mut queue) = Station::new(
            1,
            "Blade Runner Synthwave".to_owned(),
            true,
            LyricLanguage::English,
            Some("neon rain".to_owned()),
            CancellationToken::new(),
        );
        let benchmark = Benchmark {
            seconds: 48,
            generation_seconds: 2.5,
            peak_allocated_mib: 4400,
            peak_reserved_mib: 5200,
            lyric_generation_seconds: Some(4.0),
        };

        // Generating and queuing two segments ahead must not publish future lyrics yet.
        station.note_segment(benchmark.clone());
        station
            .segments
            .try_send(Segment {
                pcm: vec![0; 16],
                lyrics: Some("[verse]\nSegment one".to_owned()),
            })
            .unwrap();
        station.note_segment(benchmark);
        station
            .segments
            .try_send(Segment {
                pcm: vec![0; 16],
                lyrics: Some("[verse]\nSegment two".to_owned()),
            })
            .unwrap();
        assert_eq!(station.status.lock().unwrap().current_lyrics, None);

        // Starting playback of segment 1 publishes segment 1's lyrics even while segment 2 is queued.
        let first = queue.try_recv().unwrap();
        station.set_current_lyrics(first.lyrics);
        station.set_phase(Phase::Live);
        assert_eq!(
            station.status.lock().unwrap().current_lyrics.as_deref(),
            Some("[verse]\nSegment one")
        );

        // Transitioning to segment 2 publishes segment 2's lyrics.
        let second = queue.try_recv().unwrap();
        station.set_current_lyrics(second.lyrics);
        station.note_transition();
        assert_eq!(
            station.status.lock().unwrap().current_lyrics.as_deref(),
            Some("[verse]\nSegment two")
        );
    }

    #[tokio::test]
    async fn vocal_broadcast_updates_current_lyrics_across_consecutive_songs() {
        let shutdown = CancellationToken::new();
        let radio = Arc::new(Radio::new(shutdown.clone()));
        radio.tune(
            "Vocals".to_owned(),
            true,
            LyricLanguage::English,
            None,
            false,
        );
        let station = radio.station().unwrap();
        let _listener = radio.listen(station.id).unwrap();

        let mut first = vocal_clip(0, 1_000.0, 250.0);
        first.lyrics = Some("[verse]\nSong one verse\n\n[chorus]\nSong one chorus".to_owned());
        let mut second = vocal_clip(SAMPLE_RATE * 15 / 100, 1_500.0, 350.0);
        second.lyrics = Some("[verse]\nSong two verse\n\n[chorus]\nSong two chorus".to_owned());

        station.segments.send(first).await.unwrap();
        station.segments.send(second).await.unwrap();

        wait_until(|| {
            station.status.lock().unwrap().current_lyrics.as_deref()
                == Some("[verse]\nSong one verse\n\n[chorus]\nSong one chorus")
        })
        .await;

        wait_until(|| {
            let status = station.status.lock().unwrap();
            status.transitions >= 1
                && status.current_lyrics.as_deref()
                    == Some("[verse]\nSong two verse\n\n[chorus]\nSong two chorus")
        })
        .await;

        shutdown.cancel();
    }
}
