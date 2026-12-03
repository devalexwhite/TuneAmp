use std::{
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
    sync::{broadcast, mpsc, watch},
    time::sleep,
};
use tokio_util::sync::CancellationToken;

use crate::{
    audio,
    inference::{Benchmark, Model, Worker, WorkerConfig},
};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Buffering,
    Live,
    Failed,
}

#[derive(Clone, Serialize)]
struct StationStatus {
    id: u64,
    genre: String,
    vocals: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_theme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current_lyrics: Option<String>,
    phase: Phase,
    segments_generated: u64,
    transitions: u64,
    latest_segment: Option<Benchmark>,
}

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
enum WorkerStatus {
    Starting,
    Ready(Model),
    Restarting,
}

#[derive(Serialize)]
pub struct Status {
    worker: WorkerStatus,
    station: Option<StationStatus>,
}

pub struct Station {
    pub id: u64,
    pub cancelled: CancellationToken,
    pub audio: broadcast::Sender<Bytes>,
    prompt: String,
    vocals: bool,
    lyric_theme: Option<String>,
    segments: mpsc::Sender<Vec<u8>>,
    status: Mutex<StationStatus>,
}

impl Station {
    fn new(
        id: u64,
        genre: String,
        vocals: bool,
        lyric_theme: Option<String>,
        cancelled: CancellationToken,
    ) -> (Arc<Self>, mpsc::Receiver<Vec<u8>>) {
        let (segments, queue) = mpsc::channel(2);
        let (audio, _) = broadcast::channel(256);
        let prompt = station_prompt(&genre).to_owned();
        let status = Mutex::new(StationStatus {
            id,
            genre,
            vocals,
            lyric_theme: lyric_theme.clone(),
            current_lyrics: None,
            phase: Phase::Buffering,
            segments_generated: 0,
            transitions: 0,
            latest_segment: None,
        });
        (
            Arc::new(Self {
                id,
                cancelled,
                audio,
                prompt,
                vocals,
                lyric_theme,
                segments,
                status,
            }),
            queue,
        )
    }

    pub fn set_phase(&self, phase: Phase) {
        self.status.lock().unwrap().phase = phase;
    }

    pub fn note_transition(&self) {
        self.status.lock().unwrap().transitions += 1;
    }

    fn note_segment(&self, benchmark: Benchmark, lyrics: Option<String>) {
        let mut status = self.status.lock().unwrap();
        status.segments_generated += 1;
        if lyrics.is_some() {
            status.current_lyrics = lyrics;
        }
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
    selected: watch::Sender<Option<Arc<Station>>>,
    next_id: AtomicU64,
    worker: Mutex<WorkerStatus>,
    shutdown: CancellationToken,
}

impl Radio {
    pub fn new(shutdown: CancellationToken) -> Self {
        Self {
            selected: watch::Sender::new(None),
            next_id: AtomicU64::new(1),
            worker: Mutex::new(WorkerStatus::Starting),
            shutdown,
        }
    }

    pub fn tune(&self, genre: String, vocals: bool, lyric_theme: Option<String>) -> Status {
        let mut tuned = None;
        self.selected.send_modify(|selected| {
            if let Some(station) = selected.take() {
                station.cancelled.cancel();
            }
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            let (station, queue) =
                Station::new(id, genre, vocals, lyric_theme, self.shutdown.child_token());
            tokio::spawn(audio::broadcast(station.clone(), queue));
            *selected = Some(station.clone());
            tuned = Some(station);
        });
        self.status_for(tuned.as_deref())
    }

    pub fn station(&self) -> Option<Arc<Station>> {
        self.selected.borrow().clone()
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

    pub async fn supervise(&self, config: WorkerConfig) {
        let mut selected = self.selected.subscribe();
        loop {
            let launch = tokio::select! {
                _ = self.shutdown.cancelled() => return,
                result = Worker::start(&config) => result,
            };
            match launch {
                Ok((mut worker, model)) => {
                    tracing::info!(model = %model.model, gpu = %model.gpu, precision = %model.precision, "model ready");
                    *self.worker.lock().unwrap() = WorkerStatus::Ready(model);
                    let result = tokio::select! {
                        _ = self.shutdown.cancelled() => {
                            worker.stop().await;
                            return;
                        }
                        result = Self::generate(&mut worker, &mut selected) => result,
                    };
                    worker.stop().await;
                    if let Err(error) = result {
                        tracing::warn!(%error, "inference worker interrupted");
                    }
                }
                Err(error) => tracing::warn!(%error, "inference worker failed to start"),
            }
            *self.worker.lock().unwrap() = WorkerStatus::Restarting;
            tokio::select! {
                _ = self.shutdown.cancelled() => return,
                _ = sleep(Duration::from_secs(3)) => {}
            }
        }
    }

    async fn generate(
        worker: &mut Worker,
        selected: &mut watch::Receiver<Option<Arc<Station>>>,
    ) -> Result<()> {
        loop {
            let station = selected.borrow_and_update().clone();
            let Some(station) = station.filter(|station| !station.cancelled.is_cancelled()) else {
                selected.changed().await.context("tuner closed")?;
                continue;
            };
            let reservation = tokio::select! {
                biased;
                _ = selected.changed() => continue,
                result = station.segments.reserve() => result,
            };
            let Ok(permit) = reservation else {
                selected.changed().await.context("tuner closed")?;
                continue;
            };
            // A retune can discard this result, but let the request finish to preserve
            // the worker's framing and keep the loaded model available for the new station.
            let (mut pcm, benchmark, lyrics) = worker
                .generate(
                    &station.prompt,
                    station.vocals,
                    station.lyric_theme.as_deref(),
                )
                .await?;
            if !station.cancelled.is_cancelled() {
                if let Err(error) = audio::trim_quiet_edges(&mut pcm) {
                    tracing::warn!(station = station.id, %error, "skipped quiet audio");
                    continue;
                }
                station.note_segment(benchmark, lyrics);
                permit.send(pcm);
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
