use std::{process::Stdio, sync::Arc, time::Duration};

use anyhow::{Context, Result, bail};
use axum::body::Bytes;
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
const CHUNK_FRAMES: usize = SAMPLE_RATE / 10;
const CHUNK_BYTES: usize = CHUNK_FRAMES * FRAME_BYTES;
const METER_BYTES: usize = SAMPLE_RATE / 20 * FRAME_BYTES;
const QUIET_POWER: f32 = 0.00004; // Approximately -44 dBFS RMS.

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
    mut next: Segment,
) -> Result<()> {
    let mut writer = PacedInput {
        input,
        deadline: Instant::now(),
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
        writer.send(&[0; CHUNK_BYTES]).await?;
    }
    writer
        .send(&current.pcm[..current.pcm.len() - FADE_BYTES])
        .await?;

    let mut transition = vec![0; FADE_BYTES];
    loop {
        let tail = &current.pcm[current.pcm.len() - FADE_BYTES..];
        let overlap = if station.vocals {
            // Overlap vocal clips only across digital silence. Quiet audio
            // can contain the first syllable and must be played at full gain.
            transition.fill(0);
            crossfade(tail, &mut transition);
            writer.send(&transition).await?;
            silent_prefix(&next.pcm[..FADE_BYTES])
        } else {
            crossfade(tail, &mut next.pcm[..FADE_BYTES]);
            0
        };
        station.set_current_lyrics(next.lyrics.clone());
        station.note_transition();
        writer
            .send(&next.pcm[overlap..next.pcm.len() - FADE_BYTES])
            .await?;
        current = next;
        next = match queue.try_recv() {
            Ok(segment) => segment,
            Err(mpsc::error::TryRecvError::Empty) => {
                station.set_phase(Phase::Buffering);
                tracing::warn!(station = station.id, "broadcast waiting for audio");
                let segment = queue.recv().await.context("station queue closed")?;
                station.set_phase(Phase::Live);
                segment
            }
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
}

impl PacedInput {
    async fn send(&mut self, pcm: &[u8]) -> Result<()> {
        // Restart pacing after a stall instead of sending an accumulated burst.
        self.deadline = self.deadline.max(Instant::now());
        for chunk in pcm.chunks(CHUNK_BYTES) {
            sleep_until(self.deadline).await;
            self.input.write_all(chunk).await?;
            let frames = chunk.len() / FRAME_BYTES;
            self.deadline += Duration::from_secs_f64(frames as f64 / SAMPLE_RATE as f64);
        }
        Ok(())
    }
}

fn crossfade(tail: &[u8], head: &mut [u8]) {
    let (tail, _) = tail.as_chunks::<FRAME_BYTES>();
    let (head, _) = head.as_chunks_mut::<FRAME_BYTES>();
    let frames = head.len();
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
}
