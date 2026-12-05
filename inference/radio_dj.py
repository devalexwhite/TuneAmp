"""Write and render short TuneAmp radio breaks with local CPU inference."""

import json
import os
import random
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

MEMORY_BYTES = 4096
DJ_RATE = 48_000
DJ_MAX_SECONDS = 25
DJ_MIN_SECONDS = 10
DEFAULT_VOICE = "en_US-ryan-medium.onnx"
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


def voice_path():
    configured = os.environ.get("TUNEAMP_DJ_VOICE")
    if configured:
        return Path(configured).expanduser()
    data = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local/share"))
    return data / "tuneamp/voices" / DEFAULT_VOICE


def synthesize(script, voice):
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
        timeout=7,
    )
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
            (
                "highpass=f=85,lowpass=f=7600,"
                "acompressor=threshold=0.125:ratio=3:attack=8:release=95:makeup=1.6,"
                "alimiter=limit=0.78:level=0:latency=1,adelay=120:all=1,apad=pad_dur=0.16"
            ),
            "-ar",
            str(DJ_RATE),
            "-ac",
            "2",
            "-f",
            "f32le",
            "pipe:1",
        ],
        input=rendered.stdout,
        capture_output=True,
        check=True,
        timeout=3,
    )
    return ffmpeg.stdout


def render(context, complete, sanitize):
    voice = voice_path()
    if not voice.is_file():
        raise FileNotFoundError(
            f"install a Piper voice at {voice} or set TUNEAMP_DJ_VOICE"
        )
    (script, lore), _ = write_script(context, complete, sanitize)
    pcm = synthesize(script, voice)
    bytes_per_second = DJ_RATE * 8
    if (
        not DJ_MIN_SECONDS * bytes_per_second
        <= len(pcm)
        <= DJ_MAX_SECONDS * bytes_per_second
        and script != FALLBACKS[0][0]
    ):
        script, lore = FALLBACKS[0]
        pcm = synthesize(script, voice)
    if (
        not DJ_MIN_SECONDS * bytes_per_second
        <= len(pcm)
        <= DJ_MAX_SECONDS * bytes_per_second
    ):
        raise ValueError("Piper output was outside the Radio DJ duration limit")
    return script, lore, pcm
