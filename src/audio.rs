use std::{f32::consts::PI, process::Stdio, sync::Arc, time::Duration};

use anyhow::{Context, Result, bail};
use axum::body::Bytes;
use serde::Serialize;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{ChildStdin, Command},
    sync::mpsc,
    time::{Instant, sleep_until},
};

use crate::{
    inference::{FRAME_BYTES, SAMPLE_RATE},
    radio::{Phase, Segment, Station},
};

const FADE_FRAMES: usize = SAMPLE_RATE * 2;
const FADE_BYTES: usize = FADE_FRAMES * FRAME_BYTES;
const DJ_EDGE_FADE_FRAMES: usize = SAMPLE_RATE / 20; // 50 ms soft speech edge envelope.
const DJ_EDGE_FADE_BYTES: usize = DJ_EDGE_FADE_FRAMES * FRAME_BYTES;
const DJ_INSTRUMENTAL_FADE_IN_FRAMES: usize = SAMPLE_RATE * 3 / 2; // 1.5 s smooth music return.
const DJ_INSTRUMENTAL_FADE_IN_BYTES: usize = DJ_INSTRUMENTAL_FADE_IN_FRAMES * FRAME_BYTES;
const DJ_VOCAL_DECLICK_FRAMES: usize = SAMPLE_RATE * 3 / 100; // 30 ms de-click without clipping quiet vocals.
const DJ_VOCAL_DECLICK_BYTES: usize = DJ_VOCAL_DECLICK_FRAMES * FRAME_BYTES;
const CHUNK_FRAMES: usize = SAMPLE_RATE / 10;
const CHUNK_BYTES: usize = CHUNK_FRAMES * FRAME_BYTES;
const METER_BYTES: usize = SAMPLE_RATE / 20 * FRAME_BYTES;
const QUIET_POWER: f32 = 0.00004; // Approximately -44 dBFS RMS.
const TELEMETRY_BYTES: usize = METER_BYTES; // 50 ms slices (20 Hz).

#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize)]
pub struct AudioLevels {
    pub stream_ms: u64,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
}

const SUBNORMAL_FLOOR: f32 = 1e-20;

/// Second-order Butterworth biquad (Q = 1/sqrt(2)); cascading two identical
/// sections yields a 4th-order Linkwitz-Riley (-24 dB/oct) crossover slope.
#[derive(Clone, Copy)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Biquad {
    fn lowpass(cutoff_hz: f32, sample_rate: f32) -> Self {
        let w0 = 2.0 * PI * cutoff_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f32::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn highpass(cutoff_hz: f32, sample_rate: f32) -> Self {
        let w0 = 2.0 * PI * cutoff_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f32::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: -(1.0 + cos_w0) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn process(&mut self, x: f32) -> f32 {
        let x = if x.is_finite() { x } else { 0.0 };
        let y = self.b0 * x + self.z1;
        let z1 = self.b1 * x - self.a1 * y + self.z2;
        let z2 = self.b2 * x - self.a2 * y;
        if !y.is_finite() || !z1.is_finite() || !z2.is_finite() {
            self.z1 = 0.0;
            self.z2 = 0.0;
            return 0.0;
        }
        self.z1 = if z1.abs() < SUBNORMAL_FLOOR { 0.0 } else { z1 };
        self.z2 = if z2.abs() < SUBNORMAL_FLOOR { 0.0 } else { z2 };
        y
    }
}

struct ChannelBank {
    low_lp1: Biquad,
    low_lp2: Biquad,
    mid_hp1: Biquad,
    mid_hp2: Biquad,
    mid_lp1: Biquad,
    mid_lp2: Biquad,
    high_hp1: Biquad,
    high_hp2: Biquad,
}

impl Default for ChannelBank {
    fn default() -> Self {
        let sr = SAMPLE_RATE as f32;
        Self {
            low_lp1: Biquad::lowpass(250.0, sr),
            low_lp2: Biquad::lowpass(250.0, sr),
            mid_hp1: Biquad::highpass(250.0, sr),
            mid_hp2: Biquad::highpass(250.0, sr),
            mid_lp1: Biquad::lowpass(2000.0, sr),
            mid_lp2: Biquad::lowpass(2000.0, sr),
            high_hp1: Biquad::highpass(2000.0, sr),
            high_hp2: Biquad::highpass(2000.0, sr),
        }
    }
}

impl ChannelBank {
    fn process(&mut self, sample: f32) -> (f32, f32, f32) {
        let low = self.low_lp2.process(self.low_lp1.process(sample));
        let mid_hp = self.mid_hp2.process(self.mid_hp1.process(sample));
        let mid = self.mid_lp2.process(self.mid_lp1.process(mid_hp));
        let high = self.high_hp2.process(self.high_hp1.process(sample));
        (low, mid, high)
    }
}

#[derive(Default)]
pub struct BandMeter {
    left: ChannelBank,
    right: ChannelBank,
}

impl BandMeter {
    #[cfg(test)]
    pub fn analyze_pcm(&mut self, pcm: &[u8]) -> AudioLevels {
        self.analyze_pcm_at(pcm, 0)
    }

    pub fn analyze_pcm_at(&mut self, pcm: &[u8], stream_ms: u64) -> AudioLevels {
        let (frames, _) = pcm.as_chunks::<FRAME_BYTES>();
        if frames.is_empty() {
            return AudioLevels {
                stream_ms,
                ..AudioLevels::default()
            };
        }
        let mut low_sq = 0.0_f64;
        let mut mid_sq = 0.0_f64;
        let mut high_sq = 0.0_f64;
        for frame in frames {
            let left = f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
            let right = f32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
            let (ll, lm, lh) = self.left.process(left);
            let (rl, rm, rh) = self.right.process(right);
            low_sq += 0.5 * (f64::from(ll) * f64::from(ll) + f64::from(rl) * f64::from(rl));
            mid_sq += 0.5 * (f64::from(lm) * f64::from(lm) + f64::from(rm) * f64::from(rm));
            high_sq += 0.5 * (f64::from(lh) * f64::from(lh) + f64::from(rh) * f64::from(rh));
        }
        let n = frames.len() as f64;
        AudioLevels {
            stream_ms,
            low: rms_to_level((low_sq / n).sqrt() as f32),
            mid: rms_to_level((mid_sq / n).sqrt() as f32),
            high: rms_to_level((high_sq / n).sqrt() as f32),
        }
    }
}

fn rms_to_level(rms: f32) -> f32 {
    if rms <= 1e-4 {
        return 0.0;
    }
    let db = 20.0 * rms.log10();
    ((db + 48.0) / 42.0).clamp(0.0, 1.0)
}

pub fn prepare_clip(pcm: &mut Vec<u8>, vocals: bool) -> Result<()> {
    // Use the meter to reject silent clips, but preserve quiet vocal phrases.
    let (windows, _) = pcm.as_chunks::<METER_BYTES>();
    let first = windows
        .iter()
        .position(is_audible)
        .context("generated clip is silent")?;
    let last = windows
        .iter()
        .rposition(is_audible)
        .context("generated clip is silent")?;
    let start = first * METER_BYTES;
    let end = (last + 1) * METER_BYTES;
    if end - start < SAMPLE_RATE * FRAME_BYTES * 10 {
        bail!("generated clip has less than ten seconds of music");
    }
    if !vocals {
        pcm.truncate(end);
        pcm.drain(..start);
    }
    Ok(())
}

fn is_audible(window: &[u8; METER_BYTES]) -> bool {
    let (samples, _) = window.as_chunks::<4>();
    let power: f32 = samples
        .iter()
        .map(|sample| f32::from_le_bytes(*sample).powi(2))
        .sum();
    power > QUIET_POWER * samples.len() as f32
}

pub async fn broadcast(station: Arc<Station>, mut queue: mpsc::Receiver<Segment>) {
    let result = tokio::select! {
        biased;
        _ = station.cancelled.cancelled() => return,
        result = encode(&station, &mut queue) => result,
    };
    if let Err(error) = result {
        tracing::error!(station = station.id, %error, "broadcast stopped");
        station.set_phase(Phase::Failed);
        station.cancelled.cancel();
    }
}

async fn encode(station: &Station, queue: &mut mpsc::Receiver<Segment>) -> Result<()> {
    // Prime two segments before putting the first segment on air.
    let first = queue.recv().await.context("station queue closed")?;
    let second = queue.recv().await.context("station queue closed")?;
    let mut ffmpeg = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-probesize",
            "32",
            "-analyzeduration",
            "0",
            "-i",
            "pipe:0",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "128k",
            "-reservoir",
            "0",
            "-write_xing",
            "0",
            "-id3v2_version",
            "0",
            "-flush_packets",
            "1",
            "-f",
            "mp3",
            "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .context("could not start FFmpeg")?;
    let input = ffmpeg.stdin.take().context("encoder stdin unavailable")?;
    let mut output = ffmpeg.stdout.take().context("encoder stdout unavailable")?;
    let relay = async {
        let mut buffer = [0; 8192];
        loop {
            let count = output.read(&mut buffer).await?;
            if count == 0 {
                return Err::<(), _>(anyhow::anyhow!("encoder closed its output"));
            }
            station.send_audio(Bytes::copy_from_slice(&buffer[..count]));
        }
    };
    tokio::try_join!(mix(station, queue, input, first, second), relay)?;
    Ok(())
}

async fn mix(
    station: &Station,
    queue: &mut mpsc::Receiver<Segment>,
    input: ChildStdin,
    mut current: Segment,
    second: Segment,
) -> Result<()> {
    let mut writer = PacedInput {
        input,
        deadline: Instant::now(),
        meter: BandMeter::default(),
        elapsed_frames: 0,
    };
    if !station.vocals {
        let fade_in = &mut current.pcm[..CHUNK_BYTES * 3];
        let silence = vec![0; fade_in.len()];
        crossfade(&silence, fade_in);
    }
    station.set_current_lyrics(current.lyrics.clone());
    station.set_phase(Phase::Live);
    if station.vocals {
        // Encoder and decoder priming happens ahead of the cleaned vocal clip.
        writer.send(station, &[0; CHUNK_BYTES]).await?;
    }
    let mut transition = vec![0; FADE_BYTES];
    let mut next = Some(second);
    let mut overlap = 0;
    loop {
        let slot = station.begin_track(&current, next.as_ref());
        writer
            .send(
                station,
                &current.pcm[overlap..current.pcm.len() - FADE_BYTES],
            )
            .await?;

        let mut incoming = match next {
            Some(segment) => segment,
            None => match queue.try_recv() {
                Ok(segment) => segment,
                Err(mpsc::error::TryRecvError::Empty) => {
                    station.send_levels(AudioLevels {
                        stream_ms: writer.stream_ms(),
                        ..AudioLevels::default()
                    });
                    station.set_phase(Phase::Buffering);
                    tracing::warn!(station = station.id, "broadcast waiting for audio");
                    let segment = queue.recv().await.context("station queue closed")?;
                    station.set_phase(Phase::Live);
                    segment
                }
                Err(mpsc::error::TryRecvError::Disconnected) => bail!("station queue closed"),
            },
        };
        let tail = &current.pcm[current.pcm.len() - FADE_BYTES..];
        overlap = if let Some(mut break_audio) = station.finish_track(slot) {
            transition.fill(0);
            crossfade(tail, &mut transition);
            writer.send(station, &transition).await?;
            apply_dj_envelope(&mut break_audio.pcm);
            writer.send(station, &break_audio.pcm).await?;
            station.finish_dj(break_audio.lore);
            apply_post_dj_fade_in(&mut incoming.pcm, station.vocals);
            0
        } else if station.vocals {
            // Overlap vocal clips only across digital silence. Quiet audio
            // can contain the first syllable and must be played at full gain.
            transition.fill(0);
            crossfade(tail, &mut transition);
            writer.send(station, &transition).await?;
            silent_prefix(&incoming.pcm[..FADE_BYTES])
        } else {
            crossfade(tail, &mut incoming.pcm[..FADE_BYTES]);
            0
        };
        station.set_current_lyrics(incoming.lyrics.clone());
        station.note_transition();
        current = incoming;
        next = match queue.try_recv() {
            Ok(segment) => Some(segment),
            Err(mpsc::error::TryRecvError::Empty) => None,
            Err(mpsc::error::TryRecvError::Disconnected) => bail!("station queue closed"),
        };
    }
}

fn silent_prefix(pcm: &[u8]) -> usize {
    pcm.as_chunks::<FRAME_BYTES>()
        .0
        .iter()
        .take_while(|frame| {
            frame
                .as_chunks::<4>()
                .0
                .iter()
                .all(|sample| f32::from_le_bytes(*sample) == 0.0)
        })
        .count()
        * FRAME_BYTES
}

struct PacedInput {
    input: ChildStdin,
    deadline: Instant,
    meter: BandMeter,
    elapsed_frames: u64,
}

impl PacedInput {
    fn stream_ms(&self) -> u64 {
        self.elapsed_frames * 1000 / SAMPLE_RATE as u64
    }

    async fn send(&mut self, station: &Station, pcm: &[u8]) -> Result<()> {
        // Restart pacing after a stall instead of sending an accumulated burst.
        self.deadline = self.deadline.max(Instant::now());
        for chunk in pcm.chunks(TELEMETRY_BYTES) {
            sleep_until(self.deadline).await;
            let frames = chunk.len() / FRAME_BYTES;
            let stream_ms = self.stream_ms();
            station.send_levels(self.meter.analyze_pcm_at(chunk, stream_ms));
            self.input.write_all(chunk).await?;
            self.elapsed_frames += frames as u64;
            self.deadline += Duration::from_secs_f64(frames as f64 / SAMPLE_RATE as f64);
        }
        Ok(())
    }
}

fn crossfade(tail: &[u8], head: &mut [u8]) {
    let (tail, _) = tail.as_chunks::<FRAME_BYTES>();
    let (head, _) = head.as_chunks_mut::<FRAME_BYTES>();
    let frames = head.len();
    if frames <= 1 {
        return;
    }
    for (index, (old, new)) in tail.iter().zip(head).enumerate() {
        let progress = index as f32 / (frames - 1) as f32;
        let gain = (1.0 - (progress * std::f32::consts::PI).cos()) * 0.5;
        for (old, new) in old
            .as_chunks::<4>()
            .0
            .iter()
            .zip(new.as_chunks_mut::<4>().0)
        {
            let from = f32::from_le_bytes(*old);
            let to = f32::from_le_bytes(*new);
            *new = (from * (1.0 - gain) + to * gain).to_le_bytes();
        }
    }
}

/// Apply a smooth raised-cosine fade-in from silence over the entire slice.
fn fade_in(pcm: &mut [u8]) {
    let (frames, _) = pcm.as_chunks_mut::<FRAME_BYTES>();
    let len = frames.len();
    if len <= 1 {
        return;
    }
    for (index, frame) in frames.iter_mut().enumerate() {
        let progress = index as f32 / (len - 1) as f32;
        let gain = (1.0 - (progress * PI).cos()) * 0.5;
        for sample in frame.as_chunks_mut::<4>().0 {
            let value = f32::from_le_bytes(*sample);
            *sample = (value * gain).to_le_bytes();
        }
    }
}

/// Apply a smooth raised-cosine fade-out to silence over the entire slice.
fn fade_out(pcm: &mut [u8]) {
    let (frames, _) = pcm.as_chunks_mut::<FRAME_BYTES>();
    let len = frames.len();
    if len <= 1 {
        return;
    }
    for (index, frame) in frames.iter_mut().enumerate() {
        let progress = index as f32 / (len - 1) as f32;
        let gain = (1.0 + (progress * PI).cos()) * 0.5;
        for sample in frame.as_chunks_mut::<4>().0 {
            let value = f32::from_le_bytes(*sample);
            *sample = (value * gain).to_le_bytes();
        }
    }
}

/// Apply soft cosine fade-in and fade-out edges to a DJ speech clip so speech
/// never clicks or pops at the boundaries.
fn apply_dj_envelope(pcm: &mut [u8]) {
    let half = (pcm.len() / 2 / FRAME_BYTES) * FRAME_BYTES;
    let edge = DJ_EDGE_FADE_BYTES.min(half);
    if edge >= FRAME_BYTES * 2 {
        fade_in(&mut pcm[..edge]);
        let start = pcm.len() - edge;
        fade_out(&mut pcm[start..]);
    }
}

/// Smoothly bring incoming music back in after a DJ break.
/// Instrumental tracks use a 1.5 s cosine ramp; vocal tracks use a 30 ms
/// de-click ramp after any leading silence so quiet vocal openings stay intact.
fn apply_post_dj_fade_in(pcm: &mut [u8], vocals: bool) {
    if vocals {
        let start = silent_prefix(pcm);
        let remaining = pcm.len().saturating_sub(start);
        let fade_len = DJ_VOCAL_DECLICK_BYTES.min(remaining);
        if fade_len >= FRAME_BYTES * 2 {
            fade_in(&mut pcm[start..start + fade_len]);
        }
    } else {
        let fade_len = DJ_INSTRUMENTAL_FADE_IN_BYTES.min(pcm.len());
        if fade_len >= FRAME_BYTES * 2 {
            fade_in(&mut pcm[..fade_len]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_crossfade_blends_endpoints_and_midpoint() {
        let tail = [0.8_f32, 0.2].repeat(3);
        let head = [-0.2_f32, 0.4].repeat(3);
        let tail: Vec<_> = tail.into_iter().flat_map(f32::to_le_bytes).collect();
        let mut head: Vec<_> = head.into_iter().flat_map(f32::to_le_bytes).collect();

        crossfade(&tail, &mut head);

        for (sample, expected) in head
            .as_chunks::<4>()
            .0
            .iter()
            .zip([0.8, 0.2, 0.3, 0.3, -0.2, 0.4])
        {
            let sample = f32::from_le_bytes(*sample);
            assert!((sample - expected).abs() < 1e-6);
        }
    }

    #[test]
    fn trims_silent_edges_but_keeps_an_interior_rest() {
        let mut clip = vec![0; 2 * METER_BYTES];
        let mut music: Vec<_> = std::iter::repeat_n(0.25_f32, SAMPLE_RATE * 2 * 11)
            .flat_map(f32::to_le_bytes)
            .collect();
        music[METER_BYTES..2 * METER_BYTES].fill(0);
        clip.extend_from_slice(&music);
        clip.resize(clip.len() + 2 * METER_BYTES, 0);

        prepare_clip(&mut clip, false).unwrap();

        assert_eq!(clip, music);
        assert!(prepare_clip(&mut vec![0; 2 * METER_BYTES], false).is_err());
    }

    #[test]
    fn vocal_clip_keeps_the_quiet_opening_and_only_overlaps_silence() {
        let mut clip = vec![0; 2 * METER_BYTES];
        clip.extend(std::iter::repeat_n(0.005_f32, METER_BYTES / 4).flat_map(f32::to_le_bytes));
        clip.extend(std::iter::repeat_n(0.25_f32, SAMPLE_RATE * 2 * 11).flat_map(f32::to_le_bytes));
        let original = clip.clone();

        prepare_clip(&mut clip, true).unwrap();

        assert_eq!(clip, original);
        assert_eq!(silent_prefix(&clip), 2 * METER_BYTES);
        assert_eq!(silent_prefix(&clip[2 * METER_BYTES..]), 0);
    }

    fn sine_pcm(freq_hz: f32, amplitude: f32, frames: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(frames * FRAME_BYTES);
        for i in 0..frames {
            let t = i as f32 / SAMPLE_RATE as f32;
            let sample = (2.0 * PI * freq_hz * t).sin() * amplitude;
            let bytes = sample.to_le_bytes();
            out.extend_from_slice(&bytes);
            out.extend_from_slice(&bytes);
        }
        out
    }

    #[test]
    fn band_meter_separates_low_mid_high_sines_and_silence() {
        let frames = SAMPLE_RATE / 10; // 100 ms so biquad settles cleanly

        let mut silence_meter = BandMeter::default();
        let silence = silence_meter.analyze_pcm(&vec![0; frames * FRAME_BYTES]);
        assert_eq!(silence, AudioLevels::default());

        let mut low_meter = BandMeter::default();
        let low_pcm = sine_pcm(100.0, 0.5, frames);
        let low = low_meter.analyze_pcm(&low_pcm);
        assert!(low.low > 0.6, "expected strong low band, got {low:?}");
        assert!(
            low.low > low.high + 0.4,
            "expected low >> high for 100 Hz sine, got {low:?}"
        );

        let mut mid_meter = BandMeter::default();
        let mid_pcm = sine_pcm(1000.0, 0.5, frames);
        let mid = mid_meter.analyze_pcm(&mid_pcm);
        assert!(mid.mid > 0.6, "expected strong mid band, got {mid:?}");
        assert!(
            mid.mid > mid.low + 0.3 && mid.mid > mid.high + 0.3,
            "expected mid dominant for 1000 Hz sine, got {mid:?}"
        );

        let mut high_meter = BandMeter::default();
        let high_pcm = sine_pcm(5000.0, 0.5, frames);
        let high = high_meter.analyze_pcm(&high_pcm);
        assert!(high.high > 0.6, "expected strong high band, got {high:?}");
        assert!(
            high.high > high.low + 0.4,
            "expected high >> low for 5000 Hz sine, got {high:?}"
        );
    }

    #[test]
    fn band_meter_preserves_antiphase_stereo_energy() {
        let frames = SAMPLE_RATE / 10;
        let mut antiphase = Vec::with_capacity(frames * FRAME_BYTES);
        for i in 0..frames {
            let t = i as f32 / SAMPLE_RATE as f32;
            let sample = (2.0 * PI * 100.0 * t).sin() * 0.5;
            antiphase.extend_from_slice(&sample.to_le_bytes());
            antiphase.extend_from_slice(&(-sample).to_le_bytes());
        }
        let mut meter = BandMeter::default();
        let levels = meter.analyze_pcm(&antiphase);
        assert!(
            levels.low > 0.6,
            "expected antiphase stereo bass to preserve energy, got {levels:?}"
        );
    }

    #[test]
    fn band_meter_flushes_subnormals_after_tone_to_silence() {
        let frames = SAMPLE_RATE / 10;
        let mut meter = BandMeter::default();
        let _ = meter.analyze_pcm(&sine_pcm(100.0, 0.5, frames));
        let silence = vec![0; frames * FRAME_BYTES];
        for _ in 0..20 {
            let _ = meter.analyze_pcm(&silence);
        }
        let check_biquad = |b: &Biquad| {
            assert!(!b.z1.is_subnormal(), "z1 should not be subnormal: {}", b.z1);
            assert!(!b.z2.is_subnormal(), "z2 should not be subnormal: {}", b.z2);
        };
        for bank in [&meter.left, &meter.right] {
            check_biquad(&bank.low_lp1);
            check_biquad(&bank.low_lp2);
            check_biquad(&bank.mid_hp1);
            check_biquad(&bank.mid_hp2);
            check_biquad(&bank.mid_lp1);
            check_biquad(&bank.mid_lp2);
            check_biquad(&bank.high_hp1);
            check_biquad(&bank.high_hp2);
        }
        assert_eq!(meter.analyze_pcm(&silence), AudioLevels::default());
    }

    #[test]
    fn band_meter_recovers_from_nan_and_inf_samples() {
        let frames = SAMPLE_RATE / 10;
        let mut meter = BandMeter::default();
        let mut bad = Vec::with_capacity(16 * FRAME_BYTES);
        for sample in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.0] {
            for _ in 0..4 {
                bad.extend_from_slice(&sample.to_le_bytes());
                bad.extend_from_slice(&sample.to_le_bytes());
            }
        }
        let bad_levels = meter.analyze_pcm(&bad);
        assert!(bad_levels.low.is_finite());
        assert!(bad_levels.mid.is_finite());
        assert!(bad_levels.high.is_finite());

        let recovered = meter.analyze_pcm(&sine_pcm(1000.0, 0.5, frames));
        assert!(
            recovered.mid > 0.6,
            "expected meter to recover after NaN/Inf, got {recovered:?}"
        );
    }

    #[test]
    fn band_meter_mid_lr4_attenuates_out_of_band_sines() {
        let frames = SAMPLE_RATE / 5; // 200 ms so biquad settles cleanly at 250 Hz
        let mut mid_pass_meter = BandMeter::default();
        let mid_pass = mid_pass_meter.analyze_pcm(&sine_pcm(700.0, 0.5, frames));

        // LR4 crossover at 250 Hz and 2000 Hz is -6 dB (amplitude 0.5), which
        // drops the 42 dB meter by 6/42 ≈ 0.143 (vs 3/42 ≈ 0.071 for LR2/Butterworth2).
        let mut low_edge_meter = BandMeter::default();
        let low_edge = low_edge_meter.analyze_pcm(&sine_pcm(250.0, 0.5, frames));
        let low_drop = mid_pass.mid - low_edge.mid;
        assert!(
            low_drop > 0.11 && low_drop < 0.18,
            "expected LR4 -6 dB drop (~0.143) at 250 Hz crossover, got drop={low_drop:.4} ({low_edge:?} vs {mid_pass:?})"
        );

        let mut high_edge_meter = BandMeter::default();
        let high_edge = high_edge_meter.analyze_pcm(&sine_pcm(2000.0, 0.5, frames));
        let high_drop = mid_pass.mid - high_edge.mid;
        assert!(
            high_drop > 0.11 && high_drop < 0.18,
            "expected LR4 -6 dB drop (~0.143) at 2000 Hz crossover, got drop={high_drop:.4} ({high_edge:?} vs {mid_pass:?})"
        );

        let mut low_meter = BandMeter::default();
        let low = low_meter.analyze_pcm(&sine_pcm(100.0, 0.5, frames));
        assert!(
            low.low > low.mid + 0.35,
            "expected LR4 mid HPF to attenuate 100 Hz sine, got {low:?}"
        );

        let mut high_meter = BandMeter::default();
        let high = high_meter.analyze_pcm(&sine_pcm(5000.0, 0.5, frames));
        assert!(
            high.high > high.mid + 0.35,
            "expected LR4 mid LPF to attenuate 5000 Hz sine, got {high:?}"
        );
    }

    fn frame_left(pcm: &[u8], frame: usize) -> f32 {
        let offset = frame * FRAME_BYTES;
        f32::from_le_bytes(pcm[offset..offset + 4].try_into().unwrap())
    }

    #[test]
    fn dj_envelope_ramps_smoothly_at_both_edges_without_discontinuities() {
        let frames = SAMPLE_RATE; // 1 second constant 0.5 signal
        let mut pcm: Vec<u8> = std::iter::repeat_n(0.5_f32, frames * 2)
            .flat_map(f32::to_le_bytes)
            .collect();

        apply_dj_envelope(&mut pcm);

        assert!(frame_left(&pcm, 0).abs() < 1e-6, "start should be 0.0");
        assert!(
            frame_left(&pcm, frames - 1).abs() < 1e-6,
            "end should be 0.0"
        );
        let mid_edge = DJ_EDGE_FADE_FRAMES / 2;
        assert!(
            (frame_left(&pcm, mid_edge) - 0.25).abs() < 0.01,
            "midpoint of fade-in should be ~0.25"
        );
        assert!(
            (frame_left(&pcm, frames / 2) - 0.5).abs() < 1e-6,
            "interior should remain at full gain"
        );
        assert!(
            (frame_left(&pcm, frames - 1 - mid_edge) - 0.25).abs() < 0.01,
            "midpoint of fade-out should be ~0.25"
        );

        let mut max_step = 0.0_f32;
        for i in 1..frames {
            let a = frame_left(&pcm, i - 1);
            let b = frame_left(&pcm, i);
            assert!(a.is_finite() && b.is_finite());
            max_step = max_step.max((b - a).abs());
        }
        assert!(
            max_step < 0.002,
            "expected no abrupt step discontinuity, got max_step={max_step}"
        );
    }

    #[test]
    fn post_dj_fade_in_ramps_instrumental_over_1_5s_and_preserves_quiet_vocal_openings() {
        let frames = SAMPLE_RATE * 2;
        let mut instrumental: Vec<u8> = std::iter::repeat_n(0.4_f32, frames * 2)
            .flat_map(f32::to_le_bytes)
            .collect();

        apply_post_dj_fade_in(&mut instrumental, false);

        assert!(frame_left(&instrumental, 0).abs() < 1e-6);
        let mid = DJ_INSTRUMENTAL_FADE_IN_FRAMES / 2;
        assert!(
            (frame_left(&instrumental, mid) - 0.2).abs() < 0.01,
            "expected ~0.2 at 0.75s, got {}",
            frame_left(&instrumental, mid)
        );
        assert!(
            (frame_left(&instrumental, DJ_INSTRUMENTAL_FADE_IN_FRAMES) - 0.4).abs() < 1e-6,
            "expected full gain at 1.5s"
        );

        // Vocal clip: 100 ms leading silence followed by quiet 0.005 vocal opening.
        let leading = SAMPLE_RATE / 10;
        let mut vocal = vec![0_u8; leading * FRAME_BYTES];
        vocal.extend(
            std::iter::repeat_n(0.005_f32, (frames - leading) * 2).flat_map(f32::to_le_bytes),
        );

        apply_post_dj_fade_in(&mut vocal, true);

        assert_eq!(frame_left(&vocal, leading), 0.0);
        assert!(
            (frame_left(&vocal, leading + DJ_VOCAL_DECLICK_FRAMES) - 0.005).abs() < 1e-6,
            "quiet vocal opening should reach full gain right after 30 ms de-click"
        );
    }
}
