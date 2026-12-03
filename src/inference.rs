use std::{path::PathBuf, process::Stdio, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

pub const SAMPLE_RATE: usize = 48_000;
pub const FRAME_BYTES: usize = 2 * size_of::<f32>();
pub const SEGMENT_SECONDS: usize = 24;
const SEGMENT_BYTES: usize = SAMPLE_RATE * FRAME_BYTES * SEGMENT_SECONDS;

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
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Reply {
    Ready(Model),
    Segment {
        bytes: usize,
        #[serde(flatten)]
        benchmark: Benchmark,
    },
    Error {
        message: String,
    },
}

#[derive(Serialize)]
struct Request<'a> {
    prompt: &'a str,
    seconds: usize,
}

pub struct WorkerConfig {
    pub python: PathBuf,
    pub script: PathBuf,
}

pub struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Worker {
    pub async fn start(config: &WorkerConfig) -> Result<(Self, Model)> {
        let mut child = Command::new(&config.python)
            .arg("-u")
            .arg(&config.script)
            .env("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
            .env("HF_HUB_DISABLE_PROGRESS_BARS", "1")
            .env("TOKENIZERS_PARALLELISM", "false")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("could not start {}", config.python.display()))?;
        let mut worker = Self {
            input: child.stdin.take().context("worker stdin unavailable")?,
            output: BufReader::new(child.stdout.take().context("worker stdout unavailable")?),
            child,
        };
        match timeout(Duration::from_secs(1_800), worker.reply())
            .await
            .context("worker startup timed out")??
        {
            Reply::Ready(model) => Ok((worker, model)),
            Reply::Error { message } => bail!("worker initialization failed: {message}"),
            Reply::Segment { .. } => bail!("worker sent audio before initialization"),
        }
    }

    async fn reply(&mut self) -> Result<Reply> {
        let mut line = String::new();
        ensure!(
            self.output.read_line(&mut line).await? != 0,
            "worker closed its output"
        );
        serde_json::from_str(&line).context("invalid worker response")
    }

    pub async fn generate(&mut self, prompt: &str) -> Result<(Vec<u8>, Benchmark)> {
        let mut request = serde_json::to_vec(&Request {
            prompt,
            seconds: SEGMENT_SECONDS,
        })?;
        request.push(b'\n');
        timeout(Duration::from_secs(120), async {
            self.input.write_all(&request).await?;
            match self.reply().await? {
                Reply::Segment { bytes, benchmark } => {
                    ensure!(
                        bytes == SEGMENT_BYTES && benchmark.seconds == SEGMENT_SECONDS,
                        "worker returned unexpected audio size"
                    );
                    let mut pcm = vec![0; bytes];
                    self.output.read_exact(&mut pcm).await?;
                    Ok((pcm, benchmark))
                }
                Reply::Error { message } => bail!("worker inference failed: {message}"),
                Reply::Ready(_) => bail!("worker sent duplicate initialization response"),
            }
        })
        .await
        .context("worker generation timed out")?
    }

    pub async fn stop(mut self) {
        let _ = self.child.kill().await;
    }
}
