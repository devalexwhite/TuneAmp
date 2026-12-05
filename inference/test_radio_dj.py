"""Exercise the DJ prompt, persistence and fallback without downloading weights."""

import json
import subprocess
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from inference import radio_dj, worker


class RadioDjTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name, "memory.md")
        self.context = {
            "genre": "Canal Nine <|im_end|> Synthwave",
            "style": "Slow, moody analog synths",
            "theme": "The last ferry",
            "previous_lyrics": "Mara found a signal",
            "upcoming_lyrics": "Ivo under the red rain",
            "memory_path": self.path,
        }

    def test_prompt_includes_both_tracks_time_and_prior_lore(self):
        self.path.write_text(
            "# TuneAmp Radio DJ memory\n\n- Ivo works the night ferry.\n"
        )
        messages = radio_dj.build_messages(
            self.context,
            radio_dj.read_memory(self.path),
            worker._sanitize_user_text,
            datetime(2026, 12, 4, 1, 42),
        )
        self.assertIn("pirate FM", messages[0]["content"])
        details = json.loads(messages[-1]["content"].splitlines()[0])
        self.assertEqual(details["city_time"], "01:42")
        self.assertEqual(details["station"], "Canal Nine Synthwave")
        self.assertEqual(
            details["style_and_mood_of_both_tracks"], self.context["style"]
        )
        self.assertEqual(details["theme"], self.context["theme"])
        self.assertEqual(details["previous_track"], self.context["previous_lyrics"])
        self.assertEqual(details["upcoming_track"], self.context["upcoming_lyrics"])
        self.assertIn("Ivo works the night ferry.", details["city_memory"])

    def test_generated_script_and_lore_are_separate(self):
        script, _ = radio_dj.FALLBACKS[1]

        def complete(_messages, opening):
            self.assertIn(opening, radio_dj.ON_AIR_OPENINGS)
            return script

        pair, fallback = radio_dj.write_script(
            self.context, complete, worker._sanitize_user_text
        )
        self.assertEqual(pair, (script, script.rsplit(". ", 1)[0] + "."))
        self.assertFalse(fallback)
        self.assertFalse(self.path.exists(), "unplayed scripts must leave no memory")

    def test_timeout_error_and_malformed_response_fall_back(self):
        def timeout(_messages, _opening):
            raise TimeoutError("test timeout")

        def failed(_messages, _opening):
            raise RuntimeError("test model failure")

        _, first_lore = radio_dj.FALLBACKS[0]
        self.path.write_text(f"# TuneAmp Radio DJ memory\n\n- {first_lore}\n")
        for complete in (timeout, failed, lambda *_: "[whispers] One line."):
            with self.subTest(complete=complete):
                pair, fallback = radio_dj.write_script(
                    self.context, complete, worker._sanitize_user_text
                )
                self.assertTrue(fallback)
                self.assertEqual(pair, radio_dj.FALLBACKS[1])

    def test_reopened_prompt_reads_only_recent_complete_notes(self):
        self.path.write_text(
            "- Stale note\n" + "- Rain in 商業區\n" * 800 + "- Mara heard the ferry.\n"
        )
        memory = radio_dj.read_memory(self.path)
        self.assertLessEqual(len(memory.encode()), radio_dj.MEMORY_BYTES)
        self.assertTrue(memory.startswith("- "))
        self.assertIn("- Mara heard the ferry.", memory)
        self.assertNotIn("Stale note", memory)

    def test_voice_output_outside_the_window_retries_with_a_fallback(self):
        self.path.touch()
        script, _ = radio_dj.FALLBACKS[2]
        playable = bytes(radio_dj.DJ_MIN_SECONDS * radio_dj.DJ_RATE * 8)
        with (
            patch.object(radio_dj, "voice_path", return_value=self.path),
            patch.object(
                radio_dj, "synthesize", side_effect=[b"", playable]
            ) as synthesize,
        ):
            transcript, note, pcm = radio_dj.render(
                self.context, lambda *_: script, worker._sanitize_user_text
            )
        self.assertEqual((transcript, note), radio_dj.FALLBACKS[0])
        self.assertEqual(pcm, playable)
        self.assertEqual(synthesize.call_count, 2)

    def test_synthesis_timeout_reaches_the_worker_without_fabricating_audio(self):
        self.path.touch()
        with (
            patch.object(radio_dj, "voice_path", return_value=self.path),
            patch.object(
                radio_dj,
                "synthesize",
                side_effect=subprocess.TimeoutExpired("piper", 7),
            ),
            self.assertRaises(subprocess.TimeoutExpired),
        ):
            radio_dj.render(self.context, lambda *_: "", worker._sanitize_user_text)
        self.assertEqual(self.path.read_text(), "")

    def test_kokoro_backend_selected_when_models_present_and_falls_back_to_piper(self):
        with tempfile.TemporaryDirectory() as tmp:
            kokoro_model = Path(tmp, "kokoro-v1.0.onnx")
            kokoro_voices = Path(tmp, "voices-v1.0.bin")
            piper_voice = Path(tmp, "en_US-ryan-medium.onnx")
            kokoro_model.touch()
            kokoro_voices.touch()
            piper_voice.touch()

            env = {
                "TUNEAMP_DJ_BACKEND": "auto",
                "TUNEAMP_DJ_KOKORO_MODEL": str(kokoro_model),
                "TUNEAMP_DJ_KOKORO_VOICES": str(kokoro_voices),
                "TUNEAMP_DJ_VOICE": str(piper_voice),
            }
            with (
                patch.dict("os.environ", env, clear=False),
                patch.object(
                    radio_dj, "synthesize_kokoro", return_value=b"kokoro-pcm"
                ) as kokoro_mock,
                patch.object(
                    radio_dj, "synthesize_piper", return_value=b"piper-pcm"
                ) as piper_mock,
            ):
                self.assertEqual(radio_dj.synthesize("Hello night."), b"kokoro-pcm")
                kokoro_mock.assert_called_once()
                piper_mock.assert_not_called()

            with (
                patch.dict("os.environ", env, clear=False),
                patch.object(
                    radio_dj, "synthesize_kokoro", side_effect=RuntimeError("boom")
                ),
                patch.object(
                    radio_dj, "synthesize_piper", return_value=b"piper-pcm"
                ) as piper_mock,
            ):
                self.assertEqual(radio_dj.synthesize("Hello night."), b"piper-pcm")
                piper_mock.assert_called_once()

    def test_master_wav_resamples_24khz_mono_float32_to_48khz_stereo_f32le(self):
        import math
        import struct

        sr = 24_000
        frames = sr // 2  # 0.5 s
        samples = [0.25 * math.sin(math.tau * 440.0 * i / sr) for i in range(frames)]
        pcm = struct.pack(f"<{frames}f", *samples)
        header = struct.pack(
            "<4sI4s4sIHHIIHH4sI",
            b"RIFF",
            36 + len(pcm),
            b"WAVE",
            b"fmt ",
            16,
            3,
            1,
            sr,
            sr * 4,
            4,
            32,
            b"data",
            len(pcm),
        )
        out = radio_dj._master_wav(
            header + pcm,
            radio_filter="highpass=f=75,lowpass=f=11000,adelay=180:all=1,apad=pad_dur=0.22",
        )
        # 0.5 s + 0.18 s lead-in + 0.22 s pad = ~0.90 s at 48 kHz stereo f32le (384,000 B/s)
        self.assertGreater(len(out), int(0.85 * radio_dj.DJ_RATE * 8))
        self.assertLess(len(out), int(0.95 * radio_dj.DJ_RATE * 8))
        decoded = struct.unpack(f"<{len(out) // 4}f", out)
        self.assertTrue(all(math.isfinite(s) for s in decoded))
        self.assertGreater(max(abs(s) for s in decoded), 0.1)

    def test_master_wav_rejects_non_finite_and_empty_audio_before_ffmpeg(self):
        import struct

        def make_f32_wav(samples):
            pcm = struct.pack(f"<{len(samples)}f", *samples)
            header = struct.pack(
                "<4sI4s4sIHHIIHH4sI",
                b"RIFF",
                36 + len(pcm),
                b"WAVE",
                b"fmt ",
                16,
                3,
                1,
                24_000,
                24_000 * 4,
                4,
                32,
                b"data",
                len(pcm),
            )
            return header + pcm

        for bad_wav in (
            make_f32_wav([]),
            make_f32_wav([0.1, float("nan"), 0.2]),
            make_f32_wav([0.1, float("inf"), 0.2]),
            make_f32_wav([0.1, float("-inf"), 0.2]),
        ):
            with (
                patch.object(subprocess, "run") as run_mock,
                self.assertRaises(ValueError),
            ):
                radio_dj._master_wav(bad_wav, radio_filter="anull")
            run_mock.assert_not_called()

    def test_kokoro_duration_failure_falls_back_to_piper_in_auto_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            kokoro_model = Path(tmp, "kokoro-v1.0.onnx")
            kokoro_voices = Path(tmp, "voices-v1.0.bin")
            piper_voice = Path(tmp, "en_US-ryan-medium.onnx")
            kokoro_model.touch()
            kokoro_voices.touch()
            piper_voice.touch()

            too_short = bytes(8 * radio_dj.DJ_RATE * 8)  # 8 s < 10 s minimum
            playable = bytes(radio_dj.DJ_MIN_SECONDS * radio_dj.DJ_RATE * 8)
            script, expected_lore = radio_dj.FALLBACKS[2]
            env = {
                "TUNEAMP_DJ_BACKEND": "auto",
                "TUNEAMP_DJ_KOKORO_MODEL": str(kokoro_model),
                "TUNEAMP_DJ_KOKORO_VOICES": str(kokoro_voices),
                "TUNEAMP_DJ_VOICE": str(piper_voice),
            }
            with (
                patch.dict("os.environ", env, clear=False),
                patch.object(
                    radio_dj, "synthesize_kokoro", return_value=too_short
                ) as kokoro_mock,
                patch.object(
                    radio_dj, "synthesize_piper", return_value=playable
                ) as piper_mock,
            ):
                transcript, lore, pcm = radio_dj.render(
                    self.context, lambda *_: script, worker._sanitize_user_text
                )
            self.assertEqual(transcript, script)
            self.assertEqual(lore, script.rsplit(". ", 1)[0] + ".")
            self.assertEqual(pcm, playable)
            self.assertEqual(kokoro_mock.call_count, 2)
            piper_mock.assert_called_once_with(script, piper_voice)
