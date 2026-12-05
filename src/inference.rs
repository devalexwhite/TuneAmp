use std::{
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::timeout,
};

use crate::dj;

pub const SAMPLE_RATE: usize = 48_000;
pub const FRAME_BYTES: usize = 2 * size_of::<f32>();
pub const SEGMENT_SECONDS: usize = 24;
pub const VOCAL_SEGMENT_SECONDS: usize = 48;

#[derive(Serialize, Deserialize, Clone)]
pub struct Model {
    pub model: String,
    pub gpu: String,
    pub precision: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Benchmark {
    pub seconds: usize,
    pub generation_seconds: f64,
    pub peak_allocated_mib: usize,
    pub peak_reserved_mib: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lyric_generation_seconds: Option<f64>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Reply {
    Ready(Model),
    Segment {
        bytes: usize,
        #[serde(default)]
        lyrics: Option<String>,
        #[serde(flatten)]
        benchmark: Benchmark,
    },
    Error {
        message: String,
    },
    Dj {
        id: u64,
        bytes: usize,
        script: String,
        lore: String,
    },
}

type PendingDj = Arc<Mutex<Option<(u64, oneshot::Sender<dj::Break>)>>>;

#[derive(Serialize)]
struct Request<'a> {
    prompt: &'a str,
    seconds: usize,
    vocals: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_theme: Option<&'a str>,
    lyric_language: &'a str,
    radio_dj: bool,
}

#[derive(Serialize)]
struct DjRequest {
    #[serde(rename = "type")]
    kind: &'static str,
    id: u64,
    context: dj::Context,
}

pub struct WorkerConfig {
    pub python: PathBuf,
    pub script: PathBuf,
}

pub struct Worker {
    child: Child,
    input: ChildStdin,
    replies: mpsc::Receiver<Result<(Reply, Vec<u8>)>>,
    reader: JoinHandle<()>,
    pending_dj: PendingDj,
    next_dj_id: u64,
}

impl Worker {
    pub fn start(config: &WorkerConfig) -> Result<Self> {
        let mut child = Command::new(&config.python)
            .arg("-u")
            .arg(&config.script)
            .env_remove("TUNEAMP_PASSWORD")
            .env("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
            .env("HF_HUB_DISABLE_PROGRESS_BARS", "1")
            .env("TOKENIZERS_PARALLELISM", "false")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("could not start {}", config.python.display()))?;
        let input = child.stdin.take().context("worker stdin unavailable")?;
        let output = child.stdout.take().context("worker stdout unavailable")?;
        let (replies_tx, replies) = mpsc::channel(1);
        let pending_dj = PendingDj::default();
        let reader = tokio::spawn(read_replies(output, replies_tx, pending_dj.clone()));
        Ok(Self {
            input,
            replies,
            reader,
            pending_dj,
            next_dj_id: 0,
            child,
        })
    }

    pub async fn ready(&mut self) -> Result<Model> {
        match timeout(Duration::from_secs(1_800), self.reply())
            .await
            .context("worker startup timed out")??
        {
            (Reply::Ready(model), _) => Ok(model),
            (Reply::Error { message }, _) => bail!("worker initialization failed: {message}"),
            _ => bail!("worker sent audio before initialization"),
        }
    }

    async fn reply(&mut self) -> Result<(Reply, Vec<u8>)> {
        self.replies
            .recv()
            .await
            .context("worker closed its output")?
    }

    pub async fn prepare_dj(&mut self, job: dj::Job) -> Result<()> {
        if job.result.is_closed() {
            return Ok(());
        }
        self.next_dj_id += 1;
        let id = self.next_dj_id;
        let mut request = match serde_json::to_vec(&DjRequest {
            kind: "dj",
            id,
            context: job.context,
        }) {
            Ok(request) => request,
            Err(error) => {
                tracing::warn!(%error, "could not prepare Radio DJ request");
                return Ok(());
            }
        };
        request.push(b'\n');
        *self.pending_dj.lock().unwrap() = Some((id, job.result));
        timeout(Duration::from_secs(2), self.input.write_all(&request))
            .await
            .context("worker DJ request timed out")??;
        Ok(())
    }

    pub async fn generate(
        &mut self,
        prompt: &str,
        vocals: bool,
        lyric_theme: Option<&str>,
        lyric_language: &str,
        radio_dj: bool,
    ) -> Result<(Vec<u8>, Benchmark, Option<String>)> {
        let seconds = if vocals {
            VOCAL_SEGMENT_SECONDS
        } else {
            SEGMENT_SECONDS
        };
        let expected_bytes = SAMPLE_RATE * FRAME_BYTES * seconds;
        let mut request = serde_json::to_vec(&Request {
            prompt,
            seconds,
            vocals,
            lyric_theme,
            lyric_language,
            radio_dj,
        })?;
        request.push(b'\n');
        timeout(Duration::from_secs(180), async {
            self.input.write_all(&request).await?;
            let (reply, pcm) = self.reply().await?;
            match reply {
                Reply::Segment {
                    bytes,
                    lyrics,
                    benchmark,
                } => {
                    ensure!(
                        bytes == expected_bytes && benchmark.seconds == seconds,
                        "worker returned unexpected audio size"
                    );
                    Ok((pcm, benchmark, lyrics))
                }
                Reply::Error { message } => bail!("worker inference failed: {message}"),
                Reply::Ready(_) => bail!("worker sent duplicate initialization response"),
                Reply::Dj { .. } => unreachable!("DJ replies are routed to their own receiver"),
            }
        })
        .await
        .context("worker generation timed out")?
    }

    pub async fn stop(mut self) {
        self.reader.abort();
        let _ = self.child.kill().await;
    }
}

async fn read_replies(
    output: ChildStdout,
    replies: mpsc::Sender<Result<(Reply, Vec<u8>)>>,
    pending_dj: PendingDj,
) {
    let mut output = BufReader::new(output);
    loop {
        match read_reply(&mut output).await {
            Ok((
                Reply::Dj {
                    id, script, lore, ..
                },
                pcm,
            )) => {
                let mut pending = pending_dj.lock().unwrap();
                if pending.as_ref().is_some_and(|(request, _)| *request == id) {
                    let (_, sender) = pending.take().unwrap();
                    if !pcm.is_empty() {
                        let _ = sender.send(dj::Break { pcm, script, lore });
                    }
                }
            }
            Ok(reply) => {
                if replies.send(Ok(reply)).await.is_err() {
                    break;
                }
            }
            Err(error) => {
                let _ = replies.send(Err(error)).await;
                break;
            }
        }
    }
}

async fn read_reply(output: &mut BufReader<ChildStdout>) -> Result<(Reply, Vec<u8>)> {
    let mut line = String::new();
    ensure!(
        output.read_line(&mut line).await? != 0,
        "worker closed its output"
    );
    let reply = serde_json::from_str(&line).context("invalid worker response")?;
    let bytes = match &reply {
        Reply::Segment { bytes, .. } => {
            ensure!(
                *bytes <= VOCAL_SEGMENT_SECONDS * SAMPLE_RATE * FRAME_BYTES,
                "oversized song"
            );
            *bytes
        }
        Reply::Dj { bytes, .. } => {
            let bytes_per_second = SAMPLE_RATE * FRAME_BYTES;
            ensure!(
                *bytes == 0
                    || ((10 * bytes_per_second..=25 * bytes_per_second).contains(bytes)
                        && bytes % FRAME_BYTES == 0),
                "invalid DJ audio size"
            );
            *bytes
        }
        _ => 0,
    };
    let mut pcm = vec![0; bytes];
    output.read_exact(&mut pcm).await?;
    Ok((reply, pcm))
}
