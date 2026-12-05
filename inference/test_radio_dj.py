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
