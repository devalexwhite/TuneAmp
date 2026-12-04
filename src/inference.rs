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
}

#[derive(Serialize)]
struct Request<'a> {
    prompt: &'a str,
    seconds: usize,
    vocals: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    lyric_theme: Option<&'a str>,
    lyric_language: &'a str,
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
        Ok(Self {
            input: child.stdin.take().context("worker stdin unavailable")?,
            output: BufReader::new(child.stdout.take().context("worker stdout unavailable")?),
            child,
        })
    }

    pub async fn ready(&mut self) -> Result<Model> {
        match timeout(Duration::from_secs(1_800), self.reply())
            .await
            .context("worker startup timed out")??
        {
            Reply::Ready(model) => Ok(model),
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

    pub async fn generate(
        &mut self,
        prompt: &str,
        vocals: bool,
        lyric_theme: Option<&str>,
        lyric_language: &str,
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
        })?;
        request.push(b'\n');
        timeout(Duration::from_secs(180), async {
            self.input.write_all(&request).await?;
            match self.reply().await? {
                Reply::Segment {
                    bytes,
                    lyrics,
                    benchmark,
                } => {
                    ensure!(
                        bytes == expected_bytes && benchmark.seconds == seconds,
                        "worker returned unexpected audio size"
                    );
                    let mut pcm = vec![0; bytes];
                    self.output.read_exact(&mut pcm).await?;
                    Ok((pcm, benchmark, lyrics))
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
