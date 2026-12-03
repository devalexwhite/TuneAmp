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

Rust starts the inference worker and primes two 24-second stereo segments before going live. It keeps up to two segments queued, trims quiet audio at the edges, and mixes a two-second crossfade in PCM. One FFmpeg encoder runs for the lifetime of the station. Each listener receives the same live 128 kbps stereo MP3 stream. Retuning closes the previous stream and discards its queued audio. Any generation already underway finishes before the worker starts the new station.

- `POST /api/station` accepts `{"genre":"Blade Runner Synthwave"}` and returns the new station ID in `station.id`.
- `GET /api/status` returns the engine and current station status, including segment timing, peak CUDA allocator memory, and transition counts.
- `GET /api/stream/{station_id}` starts a chunked MP3 response for the current station.

## Install as a user service

From the main checkout at `/home/aaw/Projects/TuneAmp`:

```sh
./deploy/install-service.sh
```

The installer syncs the inference environment, builds the release binary, installs the unit, and enables user lingering so the service starts at boot. Run the same command after updating the checkout. Follow the server and inference logs with `journalctl --user -u tuneamp.service -f`.

On the first run, the installer generates a random password in `~/.config/tuneamp/auth.env`. The file is readable only by your user, and subsequent installs preserve it. Read the `TUNEAMP_PASSWORD` value from that file when signing in remotely. To rotate the password, edit the file and run `systemctl --user restart tuneamp.service`.
