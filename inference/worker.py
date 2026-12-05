"""Persistent CUDA music generator. JSON lines describe each raw PCM payload."""

import json
import os
import re
import sys
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout

if __package__:
    from . import radio_dj
else:
    import radio_dj


MODEL = "Runware/acestep-v15-turbo-diffusers"
REVISION = "be23effe449c5957947f3020fd63bee23c64abe4"
LYRIC_MODEL = "Qwen/Qwen2.5-0.5B-Instruct"
LYRIC_MAX_NEW_TOKENS = 160
LYRIC_TIMEOUT_SECONDS = 12.0
SAMPLE_RATE = 48_000
MIB = 1024**2

_LANGUAGE_CONFIG = {
    "english": {
        "vocal_language": "en",
        "prompt_cue": "sung in English",
        "system_instruction": (
            "Write concise, evocative song lyrics in English for a 48-second vocal track. "
            "Use ONLY [verse] and [chorus] tags in lowercase brackets. "
            "Write 4 short singable lines for [verse] and 4 short singable lines for [chorus]. "
            "Output ONLY the lyrics with no title or commentary."
        ),
        "user_prefix": "Genre/style",
        "theme_prefix": "Lyric theme",
        "user_suffix": "",
        "few_shot": [],
    },
    "chinese": {
        "vocal_language": "zh",
        "prompt_cue": "sung in Mandarin Chinese",
        "system_instruction": (
            "你是一位专业中文作词人。请严格用简体中文为一段48秒的歌曲写歌词。"
            "只使用 [verse] 和 [chorus] 两个英文小写标签。"
            "[verse] 写4句简短好唱的简体中文歌词，[chorus] 写4句简短好唱的简体中文歌词。"
            "只输出歌词本身，不要英文歌词、标题、拼音、翻译或任何解释。"
        ),
        "user_prefix": "曲风",
        "theme_prefix": "主题",
        "user_suffix": "\n请严格用简体中文创作全新歌词：",
        "few_shot": [
            {"role": "user", "content": "曲风：synthwave\n主题：rain"},
            {
                "role": "assistant",
                "content": (
                    "[verse]\n"
                    "霓虹照亮雨夜的街\n"
                    "微风吹过寂静长夜\n"
                    "心跳跟着节拍回响\n"
                    "灯光倒映在你眼底\n\n"
                    "[chorus]\n"
                    "带我穿过这片星空\n"
                    "让旋律在夜色流动\n"
                    "不再害怕黑夜太长\n"
                    "歌声陪你直到天亮"
                ),
            },
        ],
    },
    "japanese": {
        "vocal_language": "ja",
        "prompt_cue": "sung in Japanese",
        "system_instruction": (
            "あなたはプロの日本語作詞家です。48秒の曲のために、必ず日本語（ひらがな・カタカナ・漢字）だけで歌詞を書いてください。"
            "セクションタグは小文字の英語で [verse] と [chorus] のみを使ってください。"
            "[verse] に短い4行、[chorus] に短い4行の歌いやすい日本語の歌詞を書いてください。"
            "英語の歌詞、タイトル、ローマ字、翻訳、説明は書かず、歌詞だけを出力してください。"
        ),
        "user_prefix": "ジャンル",
        "theme_prefix": "テーマ",
        "user_suffix": "\n必ず日本語だけで新しい歌詞を書いてください：",
        "few_shot": [
            {"role": "user", "content": "ジャンル：synthwave\nテーマ：rain"},
            {
                "role": "assistant",
                "content": (
                    "[verse]\n"
                    "雨上がりの街に光が揺れる\n"
                    "遠いビートが胸に響いて\n"
                    "静かな夜を歩いていく\n"
                    "ネオンの影がそっと微笑む\n\n"
                    "[chorus]\n"
                    "この夜空を越えていこう\n"
                    "メロディが風に溶けていく\n"
                    "言葉より確かな想いを\n"
                    "今夜君に届けたい"
                ),
            },
        ],
    },
}

_SECTION_RE = re.compile(
    r"^\s*[\[【(（]?\s*(verse|chorus|bridge|outro|intro|pre-chorus|主歌|副歌|桥段|尾声|前奏|Aメロ|Bメロ|サビ|コーラス|ブリッジ)(?:\s*\d+)?\s*[\]】)）]?\s*[:：]?\s*$",
    re.IGNORECASE,
)
_SECTION_TAG_MAP = {
    "主歌": "verse",
    "aメロ": "verse",
    "bメロ": "verse",
    "副歌": "chorus",
    "サビ": "chorus",
    "コーラス": "chorus",
    "桥段": "bridge",
    "ブリッジ": "bridge",
    "尾声": "outro",
    "前奏": "intro",
}
_DANGLING_END_RE = re.compile(
    r"\b(the|a|an|in|on|at|to|of|for|with|and|but|or|my|your|our|from|into|through)\.?$",
    re.IGNORECASE,
)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_KANA_RE = re.compile(r"[\u3041-\u3096\u30a1-\u30fa]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z]{2,}")
_SPECIAL_TOKEN_RE = re.compile(r"<\|[^|]*\|>")
_BRACKETED_HEADING_RE = re.compile(r"^\s*[\[【(（][^\[\]【】()（）]{1,32}[\]】)）]\s*[:：]?\s*$")


def _sanitize_user_text(text: str | None, tokenizer=None) -> str:
    """Strip reserved chat/control special tokens from user-supplied prompt or theme text."""
    if not text:
        return ""
    cleaned = _SPECIAL_TOKEN_RE.sub(" ", str(text))
    if tokenizer is not None:
        for tok in getattr(tokenizer, "all_special_tokens", ()) or ():
            if tok and tok in cleaned:
                cleaned = cleaned.replace(tok, " ")
    return " ".join(cleaned.split())


def _build_lyric_messages(
    prompt: str, theme: str | None, language: str = "english", tokenizer=None
) -> list[dict[str, str]]:
    lang = _normalize_language(language)
    lang_cfg = _LANGUAGE_CONFIG[lang]
    safe_prompt = _sanitize_user_text(prompt, tokenizer=tokenizer)
    safe_theme = _sanitize_user_text(theme, tokenizer=tokenizer)
    user_prompt = f"{lang_cfg['user_prefix']}: {safe_prompt}"
    if safe_theme:
        user_prompt += f"\n{lang_cfg['theme_prefix']}: {safe_theme}"
    if lang_cfg["user_suffix"]:
        user_prompt += lang_cfg["user_suffix"]
    return [
        {
            "role": "system",
            "content": lang_cfg["system_instruction"],
        },
        *lang_cfg["few_shot"],
        {"role": "user", "content": user_prompt},
    ]


def _normalize_language(language: str | None) -> str:
    if not language:
        return "english"
    normalized = str(language).strip().lower()
    return normalized if normalized in _LANGUAGE_CONFIG else "english"


def _clean_lyrics(raw: str, truncated: bool = False, language: str = "english") -> str:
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
            raw_tag = match.group(1).lower()
            mapped_tag = _SECTION_TAG_MAP.get(raw_tag, raw_tag)
            current_tag = f"[{mapped_tag}]"
            current_lines = []
            continue
        if _BRACKETED_HEADING_RE.match(line):
            if current_tag and current_lines:
                sections.append((current_tag, current_lines))
            current_tag = "[other]"
            current_lines = []
            continue
        # Strip leading markdown bullets without stripping CJK text or punctuation
        line = line.lstrip("-*•・ ").strip()
        if not line:
            continue
        if current_tag is None:
            current_tag = "[verse]"
        current_lines.append(line)

    if current_tag and current_lines:
        # Drop an incomplete trailing line if generation hit max_new_tokens or ends on a dangling English word
        is_dangling_en = language == "english" and bool(_DANGLING_END_RE.search(current_lines[-1]))
        if truncated or is_dangling_en:
            current_lines = current_lines[:-1]
        if current_lines and not (len(sections) >= 2 and len(current_lines) < 2):
            sections.append((current_tag, current_lines))

    # Keep only the first [verse] and [chorus] sections so extra off-format sections
    # (such as [bridge]/[outro]) are discarded and lyrics fit cleanly in a 48s track.
    kept = []
    seen_tags = set()
    for tag, lines in sections:
        if tag in ("[verse]", "[chorus]") and tag not in seen_tags:
            kept.append((tag, lines))
            seen_tags.add(tag)

    out = []
    for tag, lines in kept:
        out.append(tag)
        out.extend(lines[:4])
        out.append("")
    return "\n".join(out).strip()


def _parse_sections(lyrics: str) -> dict[str, list[str]]:
    section_lines: dict[str, list[str]] = {}
    current = None
    for raw_line in lyrics.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            current = line.lower()
            section_lines.setdefault(current, [])
        elif current is not None:
            section_lines[current].append(line)
    return section_lines


def _has_verse_and_chorus(lyrics: str) -> bool:
    section_lines = _parse_sections(lyrics)
    return len(section_lines.get("[verse]", [])) >= 1 and len(section_lines.get("[chorus]", [])) >= 1


def _section_matches_language(lines: list[str], language: str) -> bool:
    if not lines:
        return False
    normalized_lines = [unicodedata.normalize("NFKC", line) for line in lines]
    joined = "\n".join(normalized_lines)
    if language == "chinese":
        if len(_CJK_RE.findall(joined)) < 4 or _KANA_RE.search(joined):
            return False
        return all(len(_LATIN_WORD_RE.findall(line)) < 2 for line in normalized_lines)
    if language == "japanese":
        if len(_KANA_RE.findall(joined)) < 2:
            return False
        return all(len(_LATIN_WORD_RE.findall(line)) < 2 for line in normalized_lines)
    # English: reject CJK/Kana and require Latin words
    if _CJK_RE.search(joined) or _KANA_RE.search(joined):
        return False
    return len(_LATIN_WORD_RE.findall(joined)) >= 2


def _matches_language(lyrics: str, language: str) -> bool:
    sections = _parse_sections(lyrics)
    if set(sections.keys()) != {"[verse]", "[chorus]"}:
        return False
    verse = sections.get("[verse]", [])
    chorus = sections.get("[chorus]", [])
    if not verse or not chorus:
        return False
    return _section_matches_language(verse, language) and _section_matches_language(
        chorus, language
    )


def _fallback_lyrics(prompt: str, theme: str | None, language: str = "english") -> str:
    lang = _normalize_language(language)
    if lang == "chinese":
        return (
            "[verse]\n"
            "霓虹在雨夜里缓缓闪烁\n"
            "微弱的信号穿过沉默\n"
            "每道光影都藏着回忆\n"
            "在城市尽头轻轻呼唤\n\n"
            "[chorus]\n"
            "守住今晚流动的频率\n"
            "让回声带我们远行\n"
            "在雨幕与星火之间\n"
            "所有旋律都回到你身边"
        )
    if lang == "japanese":
        return (
            "[verse]\n"
            "雨のネオンが静かに揺れて\n"
            "遠いノイズが夜を包む\n"
            "記憶の欠片が光るたび\n"
            "街の鼓動が胸に響く\n\n"
            "[chorus]\n"
            "今夜の周波数を離さないで\n"
            "響くエコーが風に溶ける\n"
            "濡れたアスファルトの向こう\n"
            "すべての波が君へ帰る"
        )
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
    """Share one background-loaded CPU text model between lyrics and Radio DJ."""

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
        except Exception as exc:  # noqa: BLE001 - the worker can still play music without the text model.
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

    def _generate_sync(
        self, torch, prompt: str, theme: str | None, language: str = "english"
    ) -> str:
        lang = _normalize_language(language)
        messages = _build_lyric_messages(prompt, theme, lang, tokenizer=self._tokenizer)
        raw, truncated = self._complete(torch, messages, LYRIC_MAX_NEW_TOKENS, 0.85, self._timeout)
        cleaned = _clean_lyrics(raw, truncated=truncated, language=lang)
        if (
            not cleaned
            or len(cleaned.splitlines()) < 4
            or not _has_verse_and_chorus(cleaned)
            or not _matches_language(cleaned, lang)
        ):
            return _fallback_lyrics(prompt, theme, lang)
        return cleaned

    def _complete(self, torch, messages, token_limit, temperature, time_limit, opening=""):
        torch.init_num_threads()
        text = self._tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        inputs = self._tokenizer(text + opening, return_tensors="pt")
        with torch.inference_mode():
            out = self._model.generate(
                **inputs,
                max_new_tokens=token_limit,
                max_time=time_limit,
                do_sample=True,
                temperature=temperature,
                top_p=0.9,
            )
        tokens = out[0][inputs["input_ids"].shape[1] :]
        raw = (opening + self._tokenizer.decode(tokens, skip_special_tokens=True)).strip()
        return raw, len(tokens) >= token_limit

    def _submit(self, torch, fn, *args):
        if not self._ready.is_set():
            self._trigger_load(torch)
            raise RuntimeError("CPU text model is warming up")
        with self._lock:
            if self._in_flight is not None and not self._in_flight.done():
                raise RuntimeError("CPU text model is busy")
            self._in_flight = self._executor.submit(fn, torch, *args)
            return self._in_flight

    def complete_dj(self, torch, messages, opening):
        future = self._submit(torch, self._complete, messages, 65, 0.72, 9.0, opening)
        return future.result(timeout=10)[0]

    def generate(
        self, torch, prompt: str, theme: str | None, language: str = "english"
    ) -> tuple[str, float]:
        lang = _normalize_language(language)
        start = time.monotonic()
        try:
            future = self._submit(torch, self._generate_sync, prompt, theme, lang)
            cleaned = future.result(timeout=self._timeout)
        except FutureTimeout:
            print(
                f"Lyric generation exceeded {self._timeout:.1f}s, using fallback",
                file=sys.stderr,
                flush=True,
            )
            cleaned = _fallback_lyrics(prompt, theme, lang)
        except Exception as exc:  # noqa: BLE001 - lyrics have a fallback for any text inference failure.
            print(f"Lyric generation fallback: {exc}", file=sys.stderr, flush=True)
            cleaned = _fallback_lyrics(prompt, theme, lang)
        return cleaned, round(time.monotonic() - start, 3)


def load_model():
    import torch
    from accelerate import cpu_offload_with_hook
    from diffusers import AceStepPipeline
    from huggingface_hub import snapshot_download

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


def generate(
    pipe,
    torch,
    decoder_hook,
    lyric_gen,
    prompt,
    duration,
    vocals=False,
    lyric_theme=None,
    lyric_language="english",
):
    lang = _normalize_language(lyric_language)
    lang_cfg = _LANGUAGE_CONFIG[lang]
    lyrics = "[Instrumental]"
    lyric_seconds = None
    vocal_language = "en"
    if vocals:
        lyrics, lyric_seconds = lyric_gen.generate(torch, prompt, lyric_theme, lang)
        vocal_language = lang_cfg["vocal_language"]
        full_prompt = (
            f"Vocal-forward song {lang_cfg['prompt_cue']}, "
            f"clear expressive lead vocals entering early, well-enunciated singing, "
            f"{prompt}."
        )
    else:
        full_prompt = f"{prompt}. Instrumental music, no vocals."

    start = time.monotonic()
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        audio = pipe(
            prompt=full_prompt,
            lyrics=lyrics,
            vocal_language=vocal_language,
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

        protocol_lock = threading.Lock()

        def send(message, pcm=b""):
            with protocol_lock:
                protocol.write(json.dumps(message).encode("utf-8") + b"\n")
                protocol.write(pcm)
                protocol.flush()

        try:
            pipe, torch, decoder_hook = load_model()
        except Exception as exc:
            send({"type": "error", "message": str(exc)})
            raise
        lyric_gen = LyricGenerator()
        dj_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="radio-dj")
        dj_future = None

        def dj_reply(request_id):
            return {"type": "dj", "id": request_id, "bytes": 0, "script": "", "lore": ""}

        def render_dj(request):
            reply = dj_reply(request["id"])
            pcm = b""
            try:
                script, lore, pcm = radio_dj.render(
                    request["context"],
                    lambda messages, opening: lyric_gen.complete_dj(torch, messages, opening),
                    lambda text: _sanitize_user_text(text, lyric_gen._tokenizer),
                )
                reply.update(script=script, lore=lore, bytes=len(pcm))
            except Exception as exc:  # noqa: BLE001 - any speech failure skips this slot.
                print(f"Radio DJ skipped: {exc}", file=sys.stderr, flush=True)
            send(reply, pcm)

        send({
            "type": "ready",
            "model": "ACE-Step 1.5 Turbo",
            "gpu": torch.cuda.get_device_name(),
            "precision": "BF16",
        })
        for line in sys.stdin:
            try:
                request = json.loads(line)
                if request.get("type") == "dj":
                    if dj_future is None or dj_future.done():
                        dj_future = dj_executor.submit(render_dj, request)
                    else:
                        send(dj_reply(request["id"]))
                    continue
                if request.get("radio_dj"):
                    lyric_gen._trigger_load(torch)
                header, pcm = generate(
                    pipe,
                    torch,
                    decoder_hook,
                    lyric_gen,
                    request["prompt"],
                    request["seconds"],
                    vocals=bool(request.get("vocals", False)),
                    lyric_theme=request.get("lyric_theme"),
                    lyric_language=request.get("lyric_language", "english"),
                )
            except Exception as exc:
                send({"type": "error", "message": str(exc)})
                raise
            send(header, pcm)


if __name__ == "__main__":
    main()
