# TuneAmp

TuneAmp is a local AI radio station. Pick a preset or type a genre or mood, then press **Tune**. The station is shared across listeners on the same server. Play, pause, and volume are local to each browser. Resuming playback rejoins the live stream.

## Run locally

On Linux x86-64, install Rust 1.88 or later, [uv](https://docs.astral.sh/uv/), FFmpeg with `libmp3lame`, and an NVIDIA driver compatible with CUDA 12.8. The inference environment uses Python 3.12 and an NVIDIA GPU with BF16 support.

```sh
uv sync --locked
cargo build --locked --release
./target/release/tuneamp
```

Open `http://localhost:7842`, or `http://100.65.171.21:7842` over this host’s Tailscale network. The server binds to all IPv4 interfaces. `TUNEAMP_PORT` overrides the default port. Run from the repository root, or set `TUNEAMP_PYTHON` and `TUNEAMP_WORKER` to the absolute paths of the virtual environment’s Python and `inference/worker.py`.

The worker downloads about 5.5 GiB of weights to the Hugging Face cache on first launch. The [pinned ACE-Step 1.5 Turbo checkpoint](https://huggingface.co/Runware/acestep-v15-turbo-diffusers/tree/be23effe449c5957947f3020fd63bee23c64abe4) is an ungated Diffusers conversion of the [ACE-Step 1.5](https://huggingface.co/ACE-Music/Ace-Step1.5) 2B turbo model. The CUDA worker keeps the denoiser in VRAM and moves auxiliary models to CUDA as needed. Login is unnecessary for downloading the weights.

## Public access

Loopback, private LAN, and Tailscale clients connect without a password. Other clients see the sign-in page. For a manual launch, set `TUNEAMP_PASSWORD` to a strong password in the server's environment. When the password is unset or empty, the server returns `503 Service Unavailable` to public clients. Sessions last 30 days and are invalidated when the password changes.

TuneAmp uses the direct TCP peer address. Use port forwarding that preserves the client's source address. A reverse proxy connecting from a trusted address gives its clients passwordless access. If a host firewall such as UFW is enabled, check that its TCP rule for port `7842` allows the networks you intend to reach. Direct HTTP port forwarding sends the password and session cookie without encryption. Use HTTPS for encrypted public access with a setup that preserves the client's address at TuneAmp.

## How the station streams

The first listener starts the CUDA worker and primes two stereo segments (24 seconds for instrumental, 48 seconds for vocals). TuneAmp keeps up to two segments queued. It trims quiet instrumental edges and crossfades instrumental tracks over two seconds. For vocal tracks, the outgoing fade overlaps only digital silence in the incoming clip, so even quiet openings play at full gain. One FFmpeg encoder sends the shared 128 kbps stereo MP3 stream for each playback session.

Retuning closes the previous stream and discards its buffer. When the last listener leaves, TuneAmp stops queuing music. A generation already in progress can finish during the grace period. The worker exits after `TUNEAMP_IDLE_UNLOAD_SECS` without listeners (300 seconds by default), releasing its GPU memory. The next listener starts at the opening of a fresh playback session. If the worker is still warm, the new session reuses it.

- `POST /api/station` accepts `{"genre":"Blade Runner Synthwave"}` and returns the new station ID in `station.id`.
- `GET /api/status` returns the engine and current station status, including segment timing, peak CUDA allocator memory, and transition counts.
- `GET /api/stream/{station_id}` starts a chunked MP3 response for the current station. Connect as soon as tuning returns the ID, including during engine warm-up.

## Radio DJ

TuneAmp prefers [Kokoro-82M](https://github.com/thewh1teagle/kokoro-onnx) (`kokoro-onnx`, CPU ONNX) with the warm late-night `am_michael` voice, and falls back automatically to local [Piper](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/CLI.md#install) (`en_US-ryan-medium`) if Kokoro weights are not installed.

Download the Kokoro v1.0 ONNX model and voice pack once after setting up the inference environment:

```sh
kokoro_dir="${XDG_DATA_HOME:-$HOME/.local/share}/tuneamp/voices/kokoro"
mkdir -p "$kokoro_dir"
curl -fsSL -o "$kokoro_dir/kokoro-v1.0.onnx" \
  https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
curl -fsSL -o "$kokoro_dir/voices-v1.0.bin" \
  https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
```

Optional environment variables:
- `TUNEAMP_DJ_BACKEND`: `auto` (default, Kokoro with Piper fallback), `kokoro`, or `piper`.
- `TUNEAMP_DJ_KOKORO_VOICE`: Kokoro voice ID (default `am_michael`; e.g., `am_fenrir`, `am_adam`, `bm_george`).
- `TUNEAMP_DJ_KOKORO_SPEED`: speaking speed multiplier (default `0.92`).
- `TUNEAMP_DJ_KOKORO_MODEL` / `TUNEAMP_DJ_KOKORO_VOICES`: override paths for `kokoro-v1.0.onnx` and `voices-v1.0.bin`.
- `TUNEAMP_DJ_VOICE`: local Piper `.onnx` fallback voice (default `en_US-ryan-medium.onnx` in `${XDG_DATA_HOME:-$HOME/.local/share}/tuneamp/voices`).

To also install the optional Piper fallback voice:

```sh
voice_dir="${XDG_DATA_HOME:-$HOME/.local/share}/tuneamp/voices"
mkdir -p "$voice_dir"
uv run --locked python -m piper.download_voices --download-dir "$voice_dir" en_US-ryan-medium
```

Turn on **Radio DJ** in the tuner to hear a 10–25 second late-night break after a randomly chosen 10–20 finished songs. The toggle controls the shared station and can be changed while listening. Turning it off cancels pending breaks and lets speech already on air finish. Turning it back on starts a fresh count.

The DJ shares the CPU Qwen model used for lyrics. Both Kokoro and Piper run on the CPU in bounded subprocesses so they never contend with ACE-Step's GPU VRAM, and TuneAmp blends the mastered speech into the same 48 kHz stereo MP3 stream with smooth fade-out and fade-in transitions. A slow or unavailable script model uses prewritten banter. If no voice backend is available or a break misses its slot, the station goes straight into the next song.

After a break finishes, TuneAmp saves a short lore note to `${XDG_STATE_HOME:-$HOME/.local/state}/tuneamp/memory.md`. Set `TUNEAMP_DJ_MEMORY` to use a different path. New scripts read the most recent notes and TuneAmp keeps the Markdown file to 4 KiB. Each append locks the file and replaces it atomically.

- Enable the DJ at tune time with `"radio_dj":true` in `POST /api/station`.
- Change the live setting with `PUT /api/station/{station_id}/dj` and `{"enabled":true}` or `{"enabled":false}`.
- `GET /api/status` includes `station.radio_dj` and `station.dj_transcript` while a break is on air.

## Install as a user service

From the main checkout at `/home/aaw/Projects/TuneAmp`:

```sh
./deploy/install-service.sh
```

The installer syncs the inference environment, builds the release binary, installs the unit, and enables user lingering so the service starts at boot. Run the same command after updating the checkout. Follow the server and inference logs with `journalctl --user -u tuneamp.service -f`.

On the first run, the installer generates a random password in `~/.config/tuneamp/auth.env`. The file is readable only by your user, and subsequent installs preserve it. Read the `TUNEAMP_PASSWORD` value from that file when signing in remotely. To rotate the password, edit the file and run `systemctl --user restart tuneamp.service`.
