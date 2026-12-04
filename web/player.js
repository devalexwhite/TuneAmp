"use strict";

const byId = (id) => document.getElementById(id);
const form = byId("tune-form");
const genre = byId("genre");
const vocalsToggle = byId("vocals-toggle");
const vocalsControl = vocalsToggle.closest(".vocals-control");
const vocalsHint = byId("vocals-hint");
const themeField = byId("theme-field");
const lyricTheme = byId("lyric-theme");
const langInputs = [...document.querySelectorAll('#lyric-language input[type="radio"]')];
const pills = [...document.querySelectorAll(".pills button")];
const audio = byId("audio");
const play = byId("play");
const level = byId("level");
const canvas = byId("spectrum");
const graph = canvas.getContext("2d");
const focusToggle = byId("focus-toggle");
const focusRestore = byId("focus-restore");

let status;
let revision = 0;
let tuning = false;
let vocalsEnabled = false;
let lyricLanguage = "english";
let reachable = true;

const LANGUAGE_LABELS = {
    english: "English",
    chinese: "Chinese",
    japanese: "Japanese",
};
const LANGUAGE_BCP47 = {
    english: "en",
    chinese: "zh-Hans",
    japanese: "ja",
};
let wantsAudio = false;
let streamId = null;
let streamAttempt = 0;
let playback = "idle";
let audioContext;
let analyser;
let gain;
let spectrum;
let animation = 0;

function render() {
    const station = status?.station;
    const worker = status?.worker;
    const phase = station?.phase ?? "idle";
    const isPlaying = wantsAudio && !!station;

    byId("engine-light").dataset.ready = reachable && worker?.phase === "ready";
    byId("engine-label").textContent = !reachable ? "Server unavailable" : ({
        standby: "Engine on standby", starting: "Warming up engine…",
        ready: "GPU ready", restarting: "Restarting engine",
    }[worker?.phase] ?? "Engine on standby");
    byId("model-label").textContent = worker?.model ?? "ACE-Step 1.5 Turbo";
    byId("gpu-label").textContent = worker?.gpu ? `${worker.gpu} · ${worker.precision}` : "CUDA · BF16";

    byId("station-name").textContent = station?.genre ?? "No station tuned";
    const stationMode = byId("station-mode");
    stationMode.hidden = !station?.vocals;
    if (station?.vocals) {
        const langLabel = LANGUAGE_LABELS[station.lyric_language] ?? "English";
        stationMode.textContent = `Vocals · ${langLabel}`;
    }
    byId("station-state").dataset.phase = phase;
    byId("state-label").textContent = ({
        idle: "Standby", standby: "Standby", buffering: "Buffering", live: "On air", failed: "Offline",
    })[phase];

    const lyricsBox = byId("lyrics-box");
    const lyricsText = byId("lyrics-text");
    if (station?.vocals && station?.current_lyrics) {
        const lang = station.lyric_language ?? "english";
        lyricsText.dataset.lang = lang;
        lyricsText.lang = LANGUAGE_BCP47[lang] ?? "en";
        if (lyricsText.textContent !== station.current_lyrics) {
            lyricsText.textContent = station.current_lyrics;
            lyricsText.scrollTop = 0;
        }
        lyricsBox.hidden = false;
    } else {
        if (lyricsText.textContent !== "") lyricsText.textContent = "";
        delete lyricsText.dataset.lang;
        lyricsText.removeAttribute("lang");
        lyricsBox.hidden = true;
    }

    let label = "Waiting for a station";
    if (station) {
        if (phase === "failed") label = "Retune to restart the station";
        else if (!reachable) label = "Trying to reconnect";
        else if (playback === "playing") label = "Listening live";
        else if (!wantsAudio && playback === "paused") label = "Paused";
        else if (wantsAudio && worker?.phase === "restarting") label = "Restarting generation";
        else if (wantsAudio && worker?.phase !== "ready") label = "Warming up engine…";
        else if (wantsAudio && phase !== "live") label = "Tuning…";
        else if (wantsAudio) label = "Connecting to stream";
        else label = "Press Play to listen";
    }
    byId("playback-label").textContent = label;
    play.disabled = tuning || !station || phase === "failed";
    play.dataset.playing = isPlaying;
    play.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
    for (const input of langInputs) {
        input.disabled = tuning;
    }
    for (const pill of pills) {
        pill.disabled = tuning;
        pill.setAttribute("aria-pressed", pill.textContent === station?.genre);
    }
    form.querySelector('button[type="submit"]').disabled = tuning;
}

function connectCityAudio() {
    if (analyser && window.TuneAmpCity?.setAudioSource) {
        window.TuneAmpCity.setAudioSource(analyser, () => playback === "playing");
    }
}

function setupAudio() {
    const AudioContext = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContext) return;
    if (!audioContext) {
        audioContext = new AudioContext();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.78;
        spectrum = new Uint8Array(analyser.frequencyBinCount);
        gain = audioContext.createGain();
        audioContext.createMediaElementSource(audio).connect(analyser);
        analyser.connect(gain).connect(audioContext.destination);
        setVolume();
    }
    connectCityAudio();
    // A browser may require this to happen during the input event.
    audioContext.resume().catch(() => {});
}

function setVolume() {
    const volume = Number(level.value) / 100;
    if (gain) gain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.03);
    else audio.volume = volume;
}

function disconnect(next = "idle") {
    playback = next;
    if (streamId !== null) {
        streamId = null;
        streamAttempt++;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
    }
    cancelAnimationFrame(animation);
    animation = 0;
    drawSpectrum();
}

function synchronize() {
    const station = status?.station;
    if (streamId !== null && (streamId !== station?.id || station.phase === "failed")) {
        disconnect();
    }
    if (station?.phase === "failed") wantsAudio = false;
    if (!tuning && wantsAudio && streamId === null && station) {
        const attempt = ++streamAttempt;
        streamId = station.id;
        playback = "connecting";
        audio.src = `/api/stream/${station.id}`;
        audio.play().catch(() => {
            if (streamAttempt !== attempt) return;
            wantsAudio = false;
            disconnect();
            render();
        });
    }
    render();
}

async function poll() {
    const checkedRevision = revision;
    try {
        const response = await fetch("/api/status", { signal: AbortSignal.timeout(4000) });
        if (!response.ok) throw new Error("Status unavailable");
        const updated = await response.json();
        if (checkedRevision === revision && !tuning) {
            reachable = true;
            status = updated;
            synchronize();
        }
    } catch {
        if (checkedRevision === revision && !tuning) {
            reachable = false;
            render();
        }
    } finally {
        setTimeout(poll, 1000);
    }
}

async function tune() {
    const prompt = genre.value.trim();
    if (!prompt || tuning) return;
    setupAudio();
    wantsAudio = true;
    tuning = true;
    revision++;
    disconnect();
    const error = byId("tune-error");
    error.hidden = true;
    render();

    try {
        const theme = vocalsEnabled ? lyricTheme.value.trim() : "";
        const response = await fetch("/api/station", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                genre: prompt,
                vocals: vocalsEnabled,
                lyric_theme: theme || null,
                lyric_language: lyricLanguage,
            }),
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
            throw new Error(response.status === 400 ? await response.text() : "Unable to tune. Try again.");
        }
        status = await response.json();
        reachable = true;
    } catch (failure) {
        wantsAudio = false;
        error.textContent = failure.name === "TimeoutError" || failure instanceof TypeError
            ? "Unable to reach TuneAmp. Try again."
            : failure.message;
        error.hidden = false;
    } finally {
        tuning = false;
        synchronize();
    }
}

function drawSpectrum() {
    if (!graph) return;
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
    }
    graph.setTransform(ratio, 0, 0, ratio, 0, 0);
    graph.clearRect(0, 0, width, height);
    const live = playback === "playing" && analyser;
    if (live) analyser.getByteFrequencyData(spectrum);
    const bars = Math.max(16, Math.floor(width / 8));
    const step = width / bars;
    const colors = graph.createLinearGradient(0, height, 0, 0);
    colors.addColorStop(0, "#468b81");
    colors.addColorStop(0.58, "#8bd6c3");
    colors.addColorStop(1, "#ffb775");
    graph.fillStyle = live ? colors : "#355754";
    for (let index = 0; index < bars; index++) {
        const start = Math.floor(1.2 * 480 ** (index / bars));
        const end = Math.max(start + 1, Math.floor(1.2 * 480 ** ((index + 1) / bars)));
        let peak = 0;
        for (let bin = start; live && bin < end; bin++) {
            peak = Math.max(peak, spectrum[bin]);
        }
        const top = live ? Math.max(2, peak / 255 * (height - 6)) : 2;
        graph.fillRect(index * step, height - top, Math.max(1, step - 3), top);
    }
}

function animate() {
    drawSpectrum();
    animation = playback === "playing" ? requestAnimationFrame(animate) : 0;
}

form.addEventListener("submit", (event) => {
    event.preventDefault();
    tune();
});
vocalsToggle.addEventListener("click", () => {
    vocalsEnabled = !vocalsEnabled;
    vocalsToggle.setAttribute("aria-checked", String(vocalsEnabled));
    vocalsControl.dataset.vocals = String(vocalsEnabled);
    vocalsHint.textContent = vocalsEnabled ? "Vocals · 48s tracks" : "Instrumental";
    themeField.hidden = !vocalsEnabled;
    if (vocalsEnabled) lyricTheme.focus();
});
for (const input of langInputs) {
    input.addEventListener("change", () => {
        if (input.checked) lyricLanguage = input.value;
    });
}
for (const pill of pills) {
    pill.addEventListener("click", () => {
        genre.value = pill.textContent;
        tune();
    });
}
play.addEventListener("click", () => {
    wantsAudio = !wantsAudio;
    if (wantsAudio) setupAudio();
    else disconnect("paused");
    synchronize();
});
level.addEventListener("input", setVolume);
audio.addEventListener("playing", () => {
    if (streamId === null) return;
    playback = "playing";
    connectCityAudio();
    if (!animation) animate();
    render();
});
audio.addEventListener("waiting", () => {
    if (streamId === null) return;
    playback = "connecting";
    render();
});
for (const event of ["ended", "error"]) {
    audio.addEventListener(event, () => {
        if (streamId === null) return;
        wantsAudio = false;
        disconnect();
        render();
    });
}
const concealedRegions = [document.querySelector(".masthead"), document.querySelector("main")].filter(Boolean);
let lastFocusedBeforeFocusMode = null;

function setFocusMode(active) {
    const currentlyActive = document.body.classList.contains("focus-mode");
    if (active === currentlyActive) return;

    if (active) {
        const activeEl = document.activeElement;
        lastFocusedBeforeFocusMode =
            activeEl && activeEl !== document.body && activeEl !== focusRestore ? activeEl : focusToggle;
    }

    document.body.classList.toggle("focus-mode", active);
    for (const region of concealedRegions) {
        region.inert = active;
        if (active) region.setAttribute("aria-hidden", "true");
        else region.removeAttribute("aria-hidden");
    }
    if (focusToggle) focusToggle.setAttribute("aria-pressed", String(active));
    if (focusRestore) focusRestore.hidden = !active;

    if (active) {
        if (focusRestore) focusRestore.focus();
    } else {
        const target =
            lastFocusedBeforeFocusMode && lastFocusedBeforeFocusMode.isConnected
                ? lastFocusedBeforeFocusMode
                : focusToggle;
        lastFocusedBeforeFocusMode = null;
        if (target && typeof target.focus === "function") target.focus();
        if (document.activeElement !== target && focusToggle && typeof focusToggle.focus === "function") {
            focusToggle.focus();
        }
    }
}

if (focusToggle) {
    focusToggle.addEventListener("click", () => {
        setFocusMode(!document.body.classList.contains("focus-mode"));
    });
}
if (focusRestore) {
    focusRestore.addEventListener("click", () => {
        setFocusMode(false);
    });
}
document.addEventListener("keydown", (event) => {
    const active = document.body.classList.contains("focus-mode");
    if (event.key === "Escape" && active) {
        event.preventDefault();
        setFocusMode(false);
        return;
    }
    if (
        (event.key === "h" || event.key === "H") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
    ) {
        const tag = event.target?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable) {
            return;
        }
        event.preventDefault();
        setFocusMode(!active);
    }
});

new ResizeObserver(drawSpectrum).observe(canvas);
setVolume();
poll();
