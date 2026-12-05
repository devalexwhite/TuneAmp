"""Persistent CUDA music generator. JSON lines describe each raw PCM payload."""

from collections import deque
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
LYRIC_TIMEOUT_SECONDS = 20.0
SAMPLE_RATE = 48_000
MIB = 1024**2

_ACE_STEP_LYRIC_TAGS = {"[verse]": "[Verse 1]", "[chorus]": "[Chorus]"}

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
_INSTRUMENTAL_CUE_RE = re.compile(
    r"\[instrumental\]|\b(?:"
    r"instrumental(?:[- ]only)?(?!\s+(?:break|interlude))"
    r"|(?:no|without)\s+(?:any\s+)?(?:vocals?|singing|lyrics)"
    r"(?:\s+(?:or|and)\s+(?:vocals?|singing|lyrics))*"
    r"|(?:vocals?|lyrics)[- ]free|non[- ]vocal)\b",
    re.IGNORECASE,
)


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


def _vocal_style(prompt: str) -> str:
    # An explicit instrumental directive competes with the lyric conditioning.
    style = _INSTRUMENTAL_CUE_RE.sub(" ", _sanitize_user_text(prompt))
    style = re.sub(r"(?:\s*[,;]\s*)+", ", ", style).strip(" ,.;:-")
    return " ".join(style.split())


_SONG_ANGLES = {
    "english": [
        "late-night train window reflections",
        "neon rain on empty crossroads",
        "rooftop wind before sunrise",
        "distant radio static and memory",
        "quiet footsteps down a glowing alley",
        "amber streetlights fading into fog",
        "drifting headlights on a wet highway",
        "midnight skyline heartbeat",
    ],
    "chinese": [
        "深夜列车窗外的流光",
        "雨后十字路口的霓虹倒影",
        "黎明前天台的微风",
        "电台微弱信号里的旧日记忆",
        "寂静小巷里渐远的脚步声",
        "雾色中渐暗的暖黄路灯",
        "潮湿高架桥上流动的车灯",
        "午夜天际线下的城市脉搏",
    ],
    "japanese": [
        "深夜の車窓に流れる光",
        "雨上がりの交差点に揺れるネオン",
        "夜明け前の屋上を吹く風",
        "遠いラジオのノイズと記憶",
        "静かな路地に響く足音",
        "霧の中へ溶けていく街灯",
        "濡れた高速道路を走るヘッドライト",
        "真夜中のスカイラインの鼓動",
    ],
}

_FALLBACK_POOLS = {
    "english": [
        (
            "[verse]\n"
            "Signals fading through {subject}\n"
            "Static glowing in the dark\n"
            "Every shadow holds a memory\n"
            "Waiting for a quiet spark\n\n"
            "[chorus]\n"
            "Hold the frequency tonight\n"
            "Let the echo carry through\n"
            "Underneath the neon sky\n"
            "Every wave returns to you"
        ),
        (
            "[verse]\n"
            "Raindrops tracing {subject} glass\n"
            "Headlights drifting out of view\n"
            "Footsteps echo down the avenue\n"
            "Turning silver into blue\n\n"
            "[chorus]\n"
            "Stay inside this midnight glow\n"
            "Let the rhythm pull us near\n"
            "Through the hum of distant streets\n"
            "Only melodies stay clear"
        ),
        (
            "[verse]\n"
            "Skyline breathing {subject} air\n"
            "Soft reflections on the street\n"
            "Every corner hums a quiet tune\n"
            "Moving to a steady beat\n\n"
            "[chorus]\n"
            "Carry me across the night\n"
            "Where the amber lanterns burn\n"
            "Even when the hours fade\n"
            "This is where our hearts return"
        ),
        (
            "[verse]\n"
            "Distant trains past {subject} lights\n"
            "Windows blurring into gold\n"
            "Whispered stories on the avenue\n"
            "Keep the evening from the cold\n\n"
            "[chorus]\n"
            "Follow where the night winds go\n"
            "Let the skyline sing our name\n"
            "Every heartbeat in the dark\n"
            "Keeps the quiet spark aflame"
        ),
        (
            "[verse]\n"
            "Velvet clouds and {subject} haze\n"
            "Rooftop shadows stretch and sway\n"
            "Neon rivers in the wet asphalt\n"
            "Guide the weary hours away\n\n"
            "[chorus]\n"
            "Spin the dial until it shines\n"
            "Let the chorus fill the room\n"
            "Hand in hand beneath the mist\n"
            "We outrun the midnight gloom"
        ),
        (
            "[verse]\n"
            "Quiet pulse of {subject} dreams\n"
            "Lanterns flickering in the rain\n"
            "Every note becomes a sanctuary\n"
            "Washing out the heavy strain\n\n"
            "[chorus]\n"
            "Rise above the city hum\n"
            "Let the open horizon gleam\n"
            "Till the morning breaks the dark\n"
            "We are living in the stream"
        ),
    ],
    "chinese": [
        (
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
        ),
        (
            "[verse]\n"
            "末班车穿过寂静高架桥\n"
            "玻璃窗映出模糊的街道\n"
            "晚风吹散白天的喧嚣\n"
            "只剩心跳随鼓点轻摇\n\n"
            "[chorus]\n"
            "跟着这束微光往前走\n"
            "把疲惫留给身后的夜\n"
            "当城市慢慢沉入梦乡\n"
            "我们的歌声依然炽热"
        ),
        (
            "[verse]\n"
            "雨滴敲打着昏黄的街灯\n"
            "倒影在湿润路面铺开\n"
            "远处传来熟悉的旋律\n"
            "把所有孤单悄悄融化\n\n"
            "[chorus]\n"
            "别让这一刻轻易溜走\n"
            "让节奏点亮漫长黑夜\n"
            "穿过薄雾与高楼之间\n"
            "明天就在光影里苏醒"
        ),
        (
            "[verse]\n"
            "天台的风掠过星光边缘\n"
            "远方车流像流动的银河\n"
            "闭上眼听见时间的回响\n"
            "把心事轻轻唱给夜空\n\n"
            "[chorus]\n"
            "在这片永不熄灭的夜色\n"
            "我们沿着音符去飞翔\n"
            "无论前路有多么遥远\n"
            "这段旋律会一直相伴"
        ),
    ],
    "japanese": [
        (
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
        ),
        (
            "[verse]\n"
            "終電の窓に流れる灯り\n"
            "静かな駅に風が通り抜ける\n"
            "昨日の迷いをそっと置いて\n"
            "新しいリズムに身を委ねる\n\n"
            "[chorus]\n"
            "眠らない街の真ん中で\n"
            "このメロディが空へ昇る\n"
            "言葉にならない想いまで\n"
            "光になって夜を照らす"
        ),
        (
            "[verse]\n"
            "霧の向こうに浮かぶビル群\n"
            "濡れた舗道に星が映る\n"
            "かすかなビートが背中を押して\n"
            "歩幅が少しずつ軽くなる\n\n"
            "[chorus]\n"
            "夜明けの気配を探すように\n"
            "僕らの声は遠くへ届く\n"
            "どんなに長い夜だとしても\n"
            "この歌だけは消えないから"
        ),
        (
            "[verse]\n"
            "屋上の風に髪が揺れて\n"
            "遠いヘッドライトが河になる\n"
            "胸の奥で鳴り始めた音が\n"
            "静かな世界を塗り替える\n\n"
            "[chorus]\n"
            "今すぐ夜空へ飛び出そう\n"
            "きらめく音が二人を結ぶ\n"
            "巡る季節のその先まで\n"
            "この瞬間を抱きしめて"
        ),
    ],
}


def _build_lyric_messages(
    prompt: str,
    theme: str | None,
    language: str = "english",
    tokenizer=None,
    song_index: int = 0,
    avoid_lines: list[str] | None = None,
) -> list[dict[str, str]]:
    lang = _normalize_language(language)
    lang_cfg = _LANGUAGE_CONFIG[lang]
    safe_prompt = _sanitize_user_text(prompt, tokenizer=tokenizer)
    safe_theme = _sanitize_user_text(theme, tokenizer=tokenizer)
    angles = _SONG_ANGLES[lang]
    angle = angles[song_index % len(angles)]
    user_prompt = f"{lang_cfg['user_prefix']}: {safe_prompt}"
    if safe_theme:
        user_prompt += f"\n{lang_cfg['theme_prefix']}: {safe_theme}"
    if lang == "chinese":
        user_prompt += f"\n意象灵感: {angle}"
    elif lang == "japanese":
        user_prompt += f"\nイメージ: {angle}"
    else:
        user_prompt += f"\nImagery angle: {angle}"
    if avoid_lines:
        safe_avoid = [
            _sanitize_user_text(line, tokenizer=tokenizer)
            for line in avoid_lines
            if line and line.strip()
        ]
        safe_avoid = [line for line in safe_avoid if line][:4]
        if safe_avoid:
            joined = " / ".join(safe_avoid)
            if lang == "chinese":
                user_prompt += f"\n请创作与之前完全不同的新歌词，不要重复这些句子：{joined}"
            elif lang == "japanese":
                user_prompt += f"\n前の曲とは全く違う新しい歌詞にして、次のフレーズは使わないでください：{joined}"
            else:
                user_prompt += f"\nWrite completely new lyrics different from previous songs. Do not repeat: {joined}"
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


def _fallback_lyrics(theme: str | None, language: str = "english", index: int = 0) -> str:
    lang = _normalize_language(language)
    pool = _FALLBACK_POOLS[lang]
    template = pool[index % len(pool)]
    if lang == "english":
        # Keep arrangement instructions and long themes out of the sung line.
        theme_words = re.sub(r"\[[^\]]*\]", " ", _sanitize_user_text(theme)).split()
        angles = _SONG_ANGLES[lang]
        subject = " ".join(theme_words[:4]) or angles[index % len(angles)]
        return template.format(subject=subject)
    return template


def _first_lyric_line(lyrics: str) -> str:
    for line in lyrics.splitlines():
        stripped = line.strip()
        if stripped and not (stripped.startswith("[") and stripped.endswith("]")):
            return stripped
    return ""


def _normalize_lyrics_key(lyrics: str) -> str:
    """Normalize lyrics for duplicate detection, ignoring case, whitespace, and punctuation."""
    normalized = unicodedata.normalize("NFKC", lyrics).casefold()
    return "".join(ch for ch in normalized if ch.isalnum())


class LyricGenerator:
    """Share one background-loaded CPU text model between lyrics and Radio DJ."""

    def __init__(self, timeout_seconds: float = LYRIC_TIMEOUT_SECONDS):
        self._tokenizer = None
        self._model = None
        self._timeout = timeout_seconds
        self._lock = threading.Lock()
        self._loading = False
        self._ready = threading.Event()
        self._load_done = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="lyrics")
        self._in_flight = None
        self._song_index = 0
        self._fallback_index: dict[str, int] = {}
        self._recent_lyrics: dict[str, deque[str]] = {}
        self._recent_lines: dict[str, deque[str]] = {}

    def preload(self, torch):
        """Start loading the CPU lyric model in the background immediately."""
        self._trigger_load(torch)

    def _next_fallback(self, theme: str | None, lang: str) -> str:
        pool_size = len(_FALLBACK_POOLS[lang])
        with self._lock:
            recent = self._recent_lyrics.get(lang)
            start_idx = self._fallback_index.get(lang, 0)
            chosen = None
            chosen_idx = start_idx
            for offset in range(pool_size):
                idx = start_idx + offset
                candidate = _fallback_lyrics(theme, lang, index=idx)
                key = _normalize_lyrics_key(candidate)
                if not recent or key not in recent:
                    chosen = candidate
                    chosen_idx = idx
                    break
            if chosen is None:
                # All pool entries were recently used; pick one different from the most recent.
                last_key = recent[-1] if recent else None
                for offset in range(pool_size):
                    idx = start_idx + offset
                    candidate = _fallback_lyrics(theme, lang, index=idx)
                    if _normalize_lyrics_key(candidate) != last_key:
                        chosen = candidate
                        chosen_idx = idx
                        break
                if chosen is None:
                    chosen = _fallback_lyrics(theme, lang, index=start_idx)
                    chosen_idx = start_idx
            self._fallback_index[lang] = chosen_idx + 1
        self._record_lyrics(lang, chosen)
        return chosen

    def _record_lyrics(self, lang: str, lyrics: str):
        key = _normalize_lyrics_key(lyrics)
        with self._lock:
            recent = self._recent_lyrics.setdefault(lang, deque(maxlen=6))
            recent.append(key)
            first_line = _first_lyric_line(lyrics)
            if first_line:
                lines = self._recent_lines.setdefault(lang, deque(maxlen=4))
                lines.append(first_line)

    def _is_recent_duplicate(self, lang: str, lyrics: str) -> bool:
        key = _normalize_lyrics_key(lyrics)
        with self._lock:
            recent = self._recent_lyrics.get(lang)
            return bool(recent and key in recent)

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
            self._load_done.set()

    def _trigger_load(self, torch):
        with self._lock:
            if self._ready.is_set() or self._loading:
                return
            self._loading = True
            self._load_done.clear()
        threading.Thread(
            target=self._load_background,
            args=(torch,),
            name="lyrics-loader",
            daemon=True,
        ).start()

    def _generate_sync(
        self,
        torch,
        prompt: str,
        theme: str | None,
        language: str = "english",
        song_index: int = 0,
        avoid_lines: list[str] | None = None,
        deadline: float | None = None,
    ) -> str | None:
        lang = _normalize_language(language)
        messages = _build_lyric_messages(
            prompt,
            theme,
            lang,
            tokenizer=self._tokenizer,
            song_index=song_index,
            avoid_lines=avoid_lines,
        )
        raw, truncated = self._complete(
            torch,
            messages,
            LYRIC_MAX_NEW_TOKENS,
            0.9,
            self._timeout,
            top_p=0.92,
            repetition_penalty=1.12,
            deadline=deadline,
        )
        cleaned = _clean_lyrics(raw, truncated=truncated, language=lang)
        if (
            not cleaned
            or len(cleaned.splitlines()) < 4
            or not _has_verse_and_chorus(cleaned)
            or not _matches_language(cleaned, lang)
        ):
            return None
        return cleaned

    def _complete(
        self,
        torch,
        messages,
        token_limit,
        temperature,
        time_limit,
        opening="",
        top_p=0.9,
        repetition_penalty=1.0,
        deadline: float | None = None,
    ):
        torch.init_num_threads()
        text = self._tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        inputs = self._tokenizer(text + opening, return_tensors="pt")
        if deadline is not None:
            effective_time_limit = deadline - time.monotonic()
            if effective_time_limit <= 0:
                return "", False
        else:
            effective_time_limit = time_limit
        with torch.inference_mode():
            out = self._model.generate(
                **inputs,
                max_new_tokens=token_limit,
                max_time=effective_time_limit,
                do_sample=True,
                temperature=temperature,
                top_p=top_p,
                repetition_penalty=repetition_penalty,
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
        if not self._ready.is_set():
            self._trigger_load(torch)
            wait_budget = min(self._timeout * 0.4, 6.0)
            self._load_done.wait(timeout=wait_budget)
            if not self._ready.is_set():
                return self._next_fallback(theme, lang), round(
                    time.monotonic() - start, 3
                )

        deadline = start + self._timeout
        remaining_timeout = deadline - time.monotonic()
        if remaining_timeout <= 0.1:
            return self._next_fallback(theme, lang), round(
                time.monotonic() - start, 3
            )

        with self._lock:
            song_index = self._song_index
            self._song_index += 1
            avoid_lines = list(self._recent_lines.get(lang, ()))

        # Reserve a safety margin so cooperative max_time exits before the outer wait expires.
        safety_margin = min(1.0, remaining_timeout * 0.25)
        inner_deadline = deadline - safety_margin
        try:
            future = self._submit(
                torch,
                self._generate_sync,
                prompt,
                theme,
                lang,
                song_index,
                avoid_lines,
                inner_deadline,
            )
            cleaned = future.result(timeout=max(0.05, deadline - time.monotonic()))
        except FutureTimeout:
            print(
                f"Lyric generation exceeded {self._timeout:.1f}s, using fallback",
                file=sys.stderr,
                flush=True,
            )
            cleaned = None
        except Exception as exc:  # noqa: BLE001 - lyrics have a fallback for any text inference failure.
            print(f"Lyric generation fallback: {exc}", file=sys.stderr, flush=True)
            cleaned = None

        if cleaned is None or self._is_recent_duplicate(lang, cleaned):
            return self._next_fallback(theme, lang), round(
                time.monotonic() - start, 3
            )
        self._record_lyrics(lang, cleaned)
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
    shift = 3.0
    if vocals:
        style = _vocal_style(prompt)
        lyrics, lyric_seconds = lyric_gen.generate(torch, style, lyric_theme, lang)
        lyrics = "\n".join(_ACE_STEP_LYRIC_TAGS.get(line, line) for line in lyrics.splitlines())
        vocal_language = lang_cfg["vocal_language"]
        # The native turbo worker uses shift 1. The diffusers default of 3 made
        # some short clips come back as accompaniment even with structured lyrics.
        shift = 1.0
        full_prompt = (
            f"Vocal-forward song {lang_cfg['prompt_cue']}, "
            "clear expressive lead vocals entering early, well-enunciated singing"
        )
        if style:
            full_prompt += f", {style}"
        full_prompt += "."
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
            shift=shift,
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
        lyric_gen.preload(torch)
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
