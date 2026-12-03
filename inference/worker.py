"""Persistent CUDA music generator. JSON lines describe each raw PCM payload."""

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
import json
import os
import re
import sys
import threading
import time


MODEL = "Runware/acestep-v15-turbo-diffusers"
REVISION = "be23effe449c5957947f3020fd63bee23c64abe4"
LYRIC_MODEL = "Qwen/Qwen2.5-0.5B-Instruct"
LYRIC_MAX_NEW_TOKENS = 96
LYRIC_TIMEOUT_SECONDS = 12.0
SAMPLE_RATE = 48_000
MIB = 1024**2

_SECTION_RE = re.compile(
    r"^\s*\[?\s*(verse|chorus|bridge|outro|intro|pre-chorus)(?:\s*\d+)?\s*\]?\s*:?\s*$",
    re.IGNORECASE,
)
_DANGLING_END_RE = re.compile(
    r"\b(the|a|an|in|on|at|to|of|for|with|and|but|or|my|your|our|from|into|through)\.?$",
    re.IGNORECASE,
)


def _clean_lyrics(raw: str, truncated: bool = False) -> str:
    """Normalize generated lyrics into clean lowercase [verse]/[chorus] sections."""
    sections = []
    current_tag = None
    current_lines = []

    for raw_line in raw.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = _SECTION_RE.match(line)
        if match:
            if current_tag and current_lines:
                sections.append((current_tag, current_lines))
            current_tag = f"[{match.group(1).lower()}]"
            current_lines = []
            continue
        # Strip leading markdown bullets or quotes
        line = line.lstrip("-*• ").strip()
        if not line:
            continue
        if current_tag is None:
            current_tag = "[verse]"
        current_lines.append(line)

    if current_tag and current_lines:
        # Drop an incomplete trailing line if generation hit max_new_tokens or ends on a dangling word
        if truncated or _DANGLING_END_RE.search(current_lines[-1]):
            current_lines = current_lines[:-1]
        if current_lines and not (len(sections) >= 2 and len(current_lines) < 2):
            sections.append((current_tag, current_lines))

    # Keep at most 2-3 concise sections so they fit cleanly in a 48s track
    sections = sections[:3]
    out = []
    for tag, lines in sections:
        out.append(tag)
        out.extend(lines[:4])
        out.append("")
    return "\n".join(out).strip()


def _fallback_lyrics(prompt: str, theme: str | None) -> str:
    subject = (theme or prompt or "midnight").strip()
    return (
        "[verse]\n"
        f"Signals fading through {subject}\n"
        "Static glowing in the dark\n"
        "Every shadow holds a memory\n"
        "Waiting for a quiet spark\n\n"
        "[chorus]\n"
        "Hold the frequency tonight\n"
        "Let the echo carry through\n"
        "Underneath the neon sky\n"
        "Every wave returns to you"
    )


class LyricGenerator:
    """Non-blocking, background-loaded CPU-only lyric generator (0 MiB GPU VRAM)."""

    def __init__(self, timeout_seconds: float = LYRIC_TIMEOUT_SECONDS):
        self._tokenizer = None
        self._model = None
        self._timeout = timeout_seconds
        self._lock = threading.Lock()
        self._loading = False
        self._ready = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="lyrics")
        self._in_flight = None

    def _load_background(self, torch):
        try:
            from transformers import AutoModelForCausalLM, AutoTokenizer

            tokenizer = AutoTokenizer.from_pretrained(LYRIC_MODEL, token=False)
            model = AutoModelForCausalLM.from_pretrained(
                LYRIC_MODEL,
                dtype=torch.float32,
                token=False,
            )
            model.eval()
            self._tokenizer = tokenizer
            self._model = model
            self._ready.set()
            print("CPU lyric model ready", file=sys.stderr, flush=True)
        except Exception as exc:
            print(f"CPU lyric model load failed: {exc}", file=sys.stderr, flush=True)
        finally:
            with self._lock:
                self._loading = False

    def _trigger_load(self, torch):
        with self._lock:
            if self._ready.is_set() or self._loading:
                return
            self._loading = True
        threading.Thread(
            target=self._load_background,
            args=(torch,),
            name="lyrics-loader",
            daemon=True,
        ).start()

    def _generate_sync(self, torch, prompt: str, theme: str | None) -> str:
        prev_threads = torch.get_num_threads()
        torch.set_num_threads(8)
        try:
            user_prompt = f"Genre/style: {prompt}"
            if theme:
                user_prompt += f"\nLyric theme: {theme}"
            messages = [
                {
                    "role": "system",
                    "content": (
                        "Write concise, evocative song lyrics for a 48-second vocal track. "
                        "Use ONLY [verse] and [chorus] tags in lowercase brackets. "
                        "Write 4 short singable lines for [verse] and 4 short singable lines for [chorus]. "
                        "Output ONLY the lyrics with no title or commentary."
                    ),
                },
                {"role": "user", "content": user_prompt},
            ]
            text = self._tokenizer.apply_chat_template(
                messages, tokenize=False, add_generation_prompt=True
            )
            inputs = self._tokenizer(text, return_tensors="pt")
            with torch.inference_mode():
                out = self._model.generate(
                    **inputs,
                    max_new_tokens=LYRIC_MAX_NEW_TOKENS,
                    do_sample=True,
                    temperature=0.85,
                    top_p=0.9,
                )
            generated_tokens = out[0][inputs["input_ids"].shape[1] :]
            truncated = len(generated_tokens) >= LYRIC_MAX_NEW_TOKENS
            raw = self._tokenizer.decode(
                generated_tokens,
                skip_special_tokens=True,
            ).strip()
        finally:
            torch.set_num_threads(prev_threads)
        cleaned = _clean_lyrics(raw, truncated=truncated)
        if not cleaned or len(cleaned.splitlines()) < 4:
            return _fallback_lyrics(prompt, theme)
        return cleaned

    def generate(self, torch, prompt: str, theme: str | None) -> tuple[str, float]:
        start = time.monotonic()
        if not self._ready.is_set():
            self._trigger_load(torch)
            return _fallback_lyrics(prompt, theme), round(time.monotonic() - start, 3)

        if self._in_flight is not None and not self._in_flight.done():
            print("Lyric generator busy, using fallback", file=sys.stderr, flush=True)
            return _fallback_lyrics(prompt, theme), round(time.monotonic() - start, 3)

        future = self._executor.submit(self._generate_sync, torch, prompt, theme)
        self._in_flight = future
        try:
            cleaned = future.result(timeout=self._timeout)
        except FutureTimeout:
            print(
                f"Lyric generation exceeded {self._timeout:.1f}s, using fallback",
                file=sys.stderr,
                flush=True,
            )
            cleaned = _fallback_lyrics(prompt, theme)
        except Exception as exc:
            print(f"Lyric generation fallback: {exc}", file=sys.stderr, flush=True)
            cleaned = _fallback_lyrics(prompt, theme)
        return cleaned, round(time.monotonic() - start, 3)


def load_model():
    from accelerate import cpu_offload_with_hook
    from diffusers import AceStepPipeline
    from huggingface_hub import snapshot_download
    import torch

    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("TuneAmp requires an NVIDIA GPU with CUDA and BF16 support")
    checkpoint = snapshot_download(
        MODEL,
        revision=REVISION,
        token=False,
        ignore_patterns=["audio_token*/*", "silence_latent.pt"],
    )
    torch.set_num_threads(4)
    pipe = AceStepPipeline.from_pretrained(
        checkpoint,
        dtype=torch.bfloat16,
        audio_tokenizer=None,
        audio_token_detokenizer=None,
    )
    pipe.set_progress_bar_config(disable=True)
    pipe.vae.enable_tiling()
    pipe.vae.tile_latent_min_length = 256
    # Keep the denoiser resident. Move the auxiliary models to CUDA as needed.
    device = torch.device("cuda:0")
    pipe.transformer.to(device)
    _, text_hook = cpu_offload_with_hook(pipe.text_encoder, device)
    _, condition_hook = cpu_offload_with_hook(
        pipe.condition_encoder, device, prev_module_hook=text_hook
    )
    _, decoder_hook = cpu_offload_with_hook(
        pipe.vae, device, prev_module_hook=condition_hook
    )
    if pipe.sample_rate != SAMPLE_RATE:
        raise RuntimeError(f"Unexpected model sample rate: {pipe.sample_rate}")
    return pipe, torch, decoder_hook


def generate(pipe, torch, decoder_hook, lyric_gen, prompt, duration, vocals=False, lyric_theme=None):
    lyrics = "[Instrumental]"
    lyric_seconds = None
    if vocals:
        lyrics, lyric_seconds = lyric_gen.generate(torch, prompt, lyric_theme)
        full_prompt = f"{prompt}. Clear expressive lead vocals, well-enunciated singing."
    else:
        full_prompt = f"{prompt}. Instrumental music, no vocals."

    start = time.monotonic()
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        audio = pipe(
            prompt=full_prompt,
            lyrics=lyrics,
            audio_duration=duration,
            guidance_scale=1.0,
            num_inference_steps=8,
        ).audios[0]
        decoder_hook.offload()
        if audio.shape != (2, duration * SAMPLE_RATE) or not torch.isfinite(audio).all():
            raise RuntimeError(f"Invalid stereo audio from model: {audio.shape}")
        pcm = audio.T.cpu().numpy().astype("<f4", copy=False).tobytes()
    header = {
        "type": "segment",
        "bytes": len(pcm),
        "seconds": duration,
        "generation_seconds": round(time.monotonic() - start, 3),
        "peak_allocated_mib": round(torch.cuda.max_memory_allocated() / MIB),
        "peak_reserved_mib": round(torch.cuda.max_memory_reserved() / MIB),
    }
    if vocals:
        header["lyrics"] = lyrics
        header["lyric_generation_seconds"] = lyric_seconds
    return header, pcm


def main():
    # Keep even native library stdout out of the protocol.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as protocol:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

        def send(message, pcm=b""):
            protocol.write(json.dumps(message).encode("utf-8") + b"\n")
            protocol.write(pcm)
            protocol.flush()

        try:
            pipe, torch, decoder_hook = load_model()
        except Exception as exc:
            send({"type": "error", "message": str(exc)})
            raise
        lyric_gen = LyricGenerator()
        send({
            "type": "ready",
            "model": "ACE-Step 1.5 Turbo",
            "gpu": torch.cuda.get_device_name(),
            "precision": "BF16",
        })
        for line in sys.stdin:
            try:
                request = json.loads(line)
                header, pcm = generate(
                    pipe,
                    torch,
                    decoder_hook,
                    lyric_gen,
                    request["prompt"],
                    request["seconds"],
                    vocals=bool(request.get("vocals", False)),
                    lyric_theme=request.get("lyric_theme"),
                )
            except Exception as exc:
                send({"type": "error", "message": str(exc)})
                raise
            send(header, pcm)


if __name__ == "__main__":
    main()
