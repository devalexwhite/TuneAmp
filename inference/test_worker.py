"""Unit tests for inference/worker.py lyric and vocal prompt handling."""

import unittest

from inference import worker


class WorkerTests(unittest.TestCase):
    def test_clean_lyrics_accepts_parenthesized_and_cjk_headers(self):
        raw = (
            "(Verse 1)\n"
            "月光洒落静谧街道\n"
            "微风轻拂心弦低吟\n\n"
            "（Chorus）\n"
            "夜色流动在星河里\n"
            "歌声回荡直到天明"
        )
        cleaned = worker._clean_lyrics(raw, language="chinese")
        self.assertTrue(worker._has_verse_and_chorus(cleaned))
        self.assertTrue(worker._matches_language(cleaned, "chinese"))
        self.assertIn("[verse]", cleaned)
        self.assertIn("[chorus]", cleaned)

    def test_cjk_languages_use_native_prompts_and_few_shot_examples(self):
        for lang in ("chinese", "japanese"):
            cfg = worker._LANGUAGE_CONFIG[lang]
            self.assertTrue(cfg["few_shot"], f"{lang} should include a native few-shot example")
            assistant_example = cfg["few_shot"][-1]["content"]
            self.assertTrue(worker._has_verse_and_chorus(assistant_example))
            self.assertTrue(worker._matches_language(assistant_example, lang))

    def test_generate_puts_vocal_cue_before_instrumental_prompt(self):
        captured = {}

        class FakeAudio:
            def __init__(self):
                self.shape = (2, 48 * worker.SAMPLE_RATE)

            @property
            def T(self):
                return self

            def cpu(self):
                return self

            def numpy(self):
                class FakeArray:
                    def astype(self, _dtype, copy=False):
                        return self

                    def tobytes(self):
                        return b"\x00" * 16

                return FakeArray()

        class FakeOutput:
            audios = [FakeAudio()]

        def fake_pipe(**kwargs):
            captured.update(kwargs)
            return FakeOutput()

        class FakeCuda:
            @staticmethod
            def reset_peak_memory_stats():
                pass

            @staticmethod
            def max_memory_allocated():
                return 0

            @staticmethod
            def max_memory_reserved():
                return 0

        class FakeContext:
            def __enter__(self):
                return None

            def __exit__(self, *args):
                return False

        class FakeTorch:
            cuda = FakeCuda()

            @staticmethod
            def inference_mode():
                return FakeContext()

            @staticmethod
            def isfinite(_audio):
                class AllTrue:
                    @staticmethod
                    def all():
                        return True

                return AllTrue()

        class FakeHook:
            def offload(self):
                pass

        class FakeLyricGen:
            def generate(self, _torch, _prompt, _theme, _lang):
                return "[verse]\nLine one\n\n[chorus]\nLine two", 0.5

        header, _pcm = worker.generate(
            fake_pipe,
            FakeTorch(),
            FakeHook(),
            FakeLyricGen(),
            "Late-night jazz noir, brushed drums, upright bass",
            48,
            vocals=True,
            lyric_language="japanese",
        )
        self.assertTrue(captured["prompt"].startswith("Vocal-forward song sung in Japanese,"))
        self.assertEqual(captured["vocal_language"], "ja")
        self.assertEqual(header["lyrics"], "[verse]\nLine one\n\n[chorus]\nLine two")


if __name__ == "__main__":
    unittest.main()
