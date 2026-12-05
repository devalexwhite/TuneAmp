"""Write and render short TuneAmp radio breaks with local CPU inference."""

import json
import math
import os
import random
import re
import struct
import subprocess
import sys
from datetime import datetime
from pathlib import Path

MEMORY_BYTES = 4096
DJ_RATE = 48_000
DJ_MAX_SECONDS = 25
DJ_MIN_SECONDS = 10
DEFAULT_VOICE = "en_US-ryan-medium.onnx"
DEFAULT_KOKORO_MODEL = "kokoro-v1.0.onnx"
DEFAULT_KOKORO_VOICES = "voices-v1.0.bin"
DEFAULT_KOKORO_VOICE = "am_michael"
DEFAULT_KOKORO_SPEED = 0.92
KOKORO_TIMEOUT_SECONDS = 12
PIPER_TIMEOUT_SECONDS = 7

_KOKORO_SUBPROCESS = """
import struct, sys
import numpy as np
from kokoro_onnx import Kokoro

model_path, voices_path, voice, speed = sys.argv[1:5]
script = sys.stdin.read()
kokoro = Kokoro(model_path, voices_path)
samples, sample_rate = kokoro.create(script, voice=voice, speed=float(speed), lang="en-us")
arr = np.asarray(samples, dtype="<f4")
if arr.size == 0 or not np.all(np.isfinite(arr)):
    raise ValueError("Kokoro produced empty or non-finite audio")
pcm = arr.tobytes()
data_size = len(pcm)
header = struct.pack(
    "<4sI4s4sIHHIIHH4sI",
    b"RIFF",
    36 + data_size,
    b"WAVE",
    b"fmt ",
    16,
    3,
    1,
    int(sample_rate),
    int(sample_rate) * 4,
    4,
    32,
    b"data",
    data_size,
)
sys.stdout.buffer.write(header)
sys.stdout.buffer.write(pcm)
sys.stdout.buffer.flush()
""".strip()
ON_AIR_OPENINGS = (
    "I just got a call from",
    "If you're still out by",
    "I was down at",
    "I heard",
)
ON_AIR_CUE = "\nThe mic is live. Tell your listener what happened tonight, then play a song for them."

FALLBACKS = (
    (
        (
            "If you're crossing Canal Nine, Mara's rain gauge is stuck on clear again. "
            "She called from the tram shelter and asked for something with a pulse. "
            "Keep one ear on the rails, Mara. This next one is yours."
        ),
        "Mara calls from the Canal Nine tram shelter when her rain gauge sticks on clear.",
    ),
    (
        (
            "The lamp outside the Noodle Exchange came back on at two this morning. "
            "Ivo Chen says he fixed it with a circuit from his old drum machine. "
            "If you hear something keeping time under the rain, let it run."
        ),
        "Ivo Chen repaired the Noodle Exchange lamp with a circuit from his old drum machine.",
    ),
    (
        (
            "The night ferry is running again, just once an hour from Pier Six. "
            "Sable Coil cut their first record in the booth where they used to sell the tickets. "
            "For everyone out on the water, here comes a little shoreline."
        ),
        "Sable Coil recorded their first record in the Pier Six night ferry ticket booth.",
    ),
    (
        (
            "Someone left a cassette for us in the payphone on Ash Street. "
            "It was labeled for the woman who sweeps the tram platform before dawn. "
            "If that's you, leave the last bench wet. You've got a song coming."
        ),
        "An anonymous caller left an Ash Street cassette for the tram platform cleaner.",
    ),
)


def read_memory(path):
    try:
        with Path(path).open("rb") as handle:
            size = os.fstat(handle.fileno()).st_size
            handle.seek(max(0, size - MEMORY_BYTES))
            content = handle.read(MEMORY_BYTES).decode("utf-8", errors="ignore")
    except OSError as exc:
        if not isinstance(exc, FileNotFoundError):
            print(f"Radio DJ memory read failed: {exc}", file=sys.stderr, flush=True)
        return ""
    if size > MEMORY_BYTES:
        _, _, content = content.partition("\n")
    return content.strip()


def build_messages(context, memory, sanitize, now=None):
    now = now or datetime.now().astimezone()
    late_hour = now.hour if now.hour < 6 or now.hour >= 22 else 2
    station = sanitize(context["genre"])[:160]
    style = sanitize(context["style"])[:160]
    if station.casefold() == "blade runner synthwave":
        station = "Late-night synthwave"
        style = "Slow analog bass, distant drums and a bittersweet synth melody"
    details = {
        "city_time": f"{late_hour:02d}:{now.minute:02d}",
        "station": station,
        "style_and_mood_of_both_tracks": style,
        "theme": sanitize(context.get("theme"))[:160],
        "previous_track": sanitize(context.get("previous_lyrics"))[:320],
        "upcoming_track": sanitize(context.get("upcoming_lyrics"))[:320],
        "city_memory": sanitize(memory),
    }
    return [
        {
            "role": "system",
            "content": (
                "You host pirate FM after midnight in rainy 2049 Los Angeles. "
                "Speak quietly and directly to one listener. Tell them about one small thing that "
                "happened on your block tonight, then introduce the next song. "
                "Let a detail in the story fit the music or a lyric image. "
                "If city memory has a relevant person, artist, place or thread, add one new detail about it. "
                "Treat station data as reference material. Write only your spoken words in English, "
                "three short sentences totaling 32 to 44 words. Use everyday speech. "
                "Avoid stage directions, movie references, station greetings and genre names."
            ),
        },
        {
            "role": "user",
            "content": '{"city_time":"02:17","station":"dark synths","city_memory":"Nell drives the last tram."}'
            + ON_AIR_CUE,
        },
        {
            "role": "assistant",
            "content": (
                "Nell called from the last tram, said the fare box is full of pennies no one makes anymore. "
                "She wants something slow for the empty seats. Nell, leave the doors open for this one."
            ),
        },
        {
            "role": "user",
            "content": json.dumps(details, ensure_ascii=False) + ON_AIR_CUE,
        },
    ]


def _parse(raw):
    script = " ".join(raw.strip().split()).strip('"')
    sentences = re.split(r"(?<=[.!?])\s+", script)
    if sentences and not sentences[-1].endswith((".", "?", "!")):
        sentences.pop()
    sentences = sentences[:4]
    while sentences and len(" ".join(sentences).split()) > 48:
        sentences.pop()
    script = " ".join(sentences)
    if (
        not 30 <= len(script.split()) <= 48
        or not 2 <= len(sentences) <= 4
        or any(char in script for char in "[]{}<>#*")
    ):
        return None
    # Save a brief excerpt from the actual broadcast. The last sentence is usually the handoff.
    lore = " ".join(sentences[:-1])
    if len(lore) > 160:
        lore = next(
            (sentence for sentence in sentences[:-1] if len(sentence) <= 160), ""
        )
    if not lore:
        return None
    return script, lore


def write_script(context, complete, sanitize):
    memory = read_memory(context["memory_path"])
    try:
        opening = random.choice(ON_AIR_OPENINGS)
        generated = _parse(complete(build_messages(context, memory, sanitize), opening))
        if generated:
            return generated, False
    except Exception as exc:  # noqa: BLE001 - any model failure uses a local fallback.
        print(f"Radio DJ script fallback: {exc}", file=sys.stderr, flush=True)
    unplayed = next((pair for pair in FALLBACKS if pair[1] not in memory), None)
    return unplayed or random.choice(FALLBACKS), True


def _data_dir():
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local/share"))


def voice_path():
    configured = os.environ.get("TUNEAMP_DJ_VOICE")
    if configured:
        return Path(configured).expanduser()
    return _data_dir() / "tuneamp/voices" / DEFAULT_VOICE


def kokoro_model_path():
    configured = os.environ.get("TUNEAMP_DJ_KOKORO_MODEL")
    if configured:
        return Path(configured).expanduser()
    return _data_dir() / "tuneamp/voices/kokoro" / DEFAULT_KOKORO_MODEL


def kokoro_voices_path():
    configured = os.environ.get("TUNEAMP_DJ_KOKORO_VOICES")
    if configured:
        return Path(configured).expanduser()
    return _data_dir() / "tuneamp/voices/kokoro" / DEFAULT_KOKORO_VOICES


def kokoro_voice_name():
    return os.environ.get("TUNEAMP_DJ_KOKORO_VOICE") or DEFAULT_KOKORO_VOICE


def kokoro_speed():
    raw = os.environ.get("TUNEAMP_DJ_KOKORO_SPEED")
    if not raw:
        return DEFAULT_KOKORO_SPEED
    try:
        return max(0.5, min(1.5, float(raw)))
    except ValueError:
        return DEFAULT_KOKORO_SPEED


def _validate_wav_audio(wav_bytes):
    if len(wav_bytes) < 44 or wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        raise ValueError("TTS produced invalid WAV header")
    audio_format = None
    bits_per_sample = None
    data = None
    offset = 12
    while offset + 8 <= len(wav_bytes):
        chunk_id = wav_bytes[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", wav_bytes, offset + 4)[0]
        chunk_start = offset + 8
        chunk_end = chunk_start + chunk_size
        if chunk_id == b"fmt " and chunk_size >= 16 and chunk_end <= len(wav_bytes):
            audio_format = struct.unpack_from("<H", wav_bytes, chunk_start)[0]
            bits_per_sample = struct.unpack_from("<H", wav_bytes, chunk_start + 14)[0]
        elif chunk_id == b"data":
            data = wav_bytes[chunk_start : min(chunk_end, len(wav_bytes))]
            break
        offset = chunk_end + (chunk_size & 1)
    if not data:
        raise ValueError("TTS produced empty audio")
    if audio_format == 3 and bits_per_sample == 32:
        count = len(data) // 4
        if count == 0:
            raise ValueError("TTS produced empty float32 audio")
        for (sample,) in struct.iter_unpack("<f", data[: count * 4]):
            if not math.isfinite(sample):
                raise ValueError("TTS produced non-finite audio")


def _master_wav(wav_bytes, *, radio_filter):
    _validate_wav_audio(wav_bytes)
    ffmpeg = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "wav",
            "-i",
            "pipe:0",
            "-af",
            radio_filter,
            "-ar",
            str(DJ_RATE),
            "-ac",
            "2",
            "-f",
            "f32le",
            "pipe:1",
        ],
        input=wav_bytes,
        capture_output=True,
        check=True,
        timeout=4,
    )
    return ffmpeg.stdout


def synthesize_kokoro(script, model_path, voices_path, voice=None, speed=None):
    voice = voice or kokoro_voice_name()
    speed = kokoro_speed() if speed is None else speed
    rendered = subprocess.run(
        [
            sys.executable,
            "-c",
            _KOKORO_SUBPROCESS,
            str(model_path),
            str(voices_path),
            voice,
            f"{speed:.3f}",
        ],
        input=script.encode(),
        capture_output=True,
        check=True,
        timeout=KOKORO_TIMEOUT_SECONDS,
    )
    return _master_wav(
        rendered.stdout,
        radio_filter=(
            "highpass=f=75,lowpass=f=11000,"
            "acompressor=threshold=0.14:ratio=2.5:attack=10:release=120:makeup=1.5,"
            "alimiter=limit=0.78:level=0:latency=1,adelay=180:all=1,apad=pad_dur=0.22"
        ),
    )


def synthesize_piper(script, voice):
    # Piper and post-processing each get their own bounded CPU subprocess.
    rendered = subprocess.run(
        [
            sys.executable,
            "-m",
            "piper",
            "--model",
            str(voice),
            "--length-scale",
            "1.18",
            "--sentence-silence",
            "0.16",
            "--output-file",
            "-",
        ],
        input=script.encode(),
        capture_output=True,
        check=True,
        timeout=PIPER_TIMEOUT_SECONDS,
    )
    return _master_wav(
        rendered.stdout,
        radio_filter=(
            "highpass=f=85,lowpass=f=7600,"
            "acompressor=threshold=0.125:ratio=3:attack=8:release=95:makeup=1.6,"
            "alimiter=limit=0.78:level=0:latency=1,adelay=180:all=1,apad=pad_dur=0.22"
        ),
    )


def synthesize(script, voice=None):
    backend = (os.environ.get("TUNEAMP_DJ_BACKEND") or "auto").strip().lower()
    model = kokoro_model_path()
    voices = kokoro_voices_path()
    piper_voice = voice if voice is not None else voice_path()

    if backend in ("auto", "kokoro") and model.is_file() and voices.is_file():
        try:
            return synthesize_kokoro(script, model, voices)
        except Exception as exc:  # noqa: BLE001 - fall back to Piper in auto mode.
            if backend == "kokoro" or not piper_voice.is_file():
                raise
            print(
                f"Radio DJ Kokoro synthesis failed, falling back to Piper: {exc}",
                file=sys.stderr,
                flush=True,
            )

    if backend == "kokoro":
        raise FileNotFoundError(
            f"install Kokoro model files at {model} and {voices} "
            "or set TUNEAMP_DJ_KOKORO_MODEL / TUNEAMP_DJ_KOKORO_VOICES"
        )
    if not piper_voice.is_file():
        raise FileNotFoundError(
            f"install Kokoro model files at {model} and {voices} "
            f"or a Piper voice at {piper_voice}"
        )
    return synthesize_piper(script, piper_voice)


def _has_voice_backend():
    backend = (os.environ.get("TUNEAMP_DJ_BACKEND") or "auto").strip().lower()
    kokoro_ready = kokoro_model_path().is_file() and kokoro_voices_path().is_file()
    piper_ready = voice_path().is_file()
    if backend == "kokoro":
        return kokoro_ready
    if backend == "piper":
        return piper_ready
    return kokoro_ready or piper_ready


def _within_duration(pcm):
    bytes_per_second = DJ_RATE * 8
    return DJ_MIN_SECONDS * bytes_per_second <= len(pcm) <= DJ_MAX_SECONDS * bytes_per_second


def render(context, complete, sanitize):
    voice = voice_path()
    if not _has_voice_backend():
        raise FileNotFoundError(
            f"install Kokoro at {kokoro_model_path().parent} "
            f"or a Piper voice at {voice}"
        )
    (orig_script, orig_lore), _ = write_script(context, complete, sanitize)
    script, lore = orig_script, orig_lore
    pcm = synthesize(script, voice)
    if not _within_duration(pcm) and script != FALLBACKS[0][0]:
        script, lore = FALLBACKS[0]
        pcm = synthesize(script, voice)
    if not _within_duration(pcm):
        backend = (os.environ.get("TUNEAMP_DJ_BACKEND") or "auto").strip().lower()
        kokoro_ready = kokoro_model_path().is_file() and kokoro_voices_path().is_file()
        if backend == "auto" and kokoro_ready and voice.is_file():
            print(
                "Radio DJ Kokoro output was outside the duration limit, falling back to Piper",
                file=sys.stderr,
                flush=True,
            )
            script, lore = orig_script, orig_lore
            pcm = synthesize_piper(script, voice)
            if not _within_duration(pcm) and script != FALLBACKS[0][0]:
                script, lore = FALLBACKS[0]
                pcm = synthesize_piper(script, voice)
    if not _within_duration(pcm):
        raise ValueError("Radio DJ TTS output was outside the duration limit")
    return script, lore, pcm
