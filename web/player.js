"use strict";

const byId = (id) => document.getElementById(id);
const form = byId("tune-form");
const genre = byId("genre");
const vocalsToggle = byId("vocals-toggle");
const vocalsControl = vocalsToggle.closest(".vocals-control");
const vocalsHint = byId("vocals-hint");
const djToggle = byId("dj-toggle");
const djFrequencyControl = byId("dj-frequency-control");
const djFrequency = byId("dj-frequency");
const djFrequencyCadence = byId("dj-frequency-cadence");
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
let syncedStationId = null;
const DEFAULT_DJ_FREQUENCY = 3;
const DJ_SONG_RANGES = ["30–40", "20–30", "10–20", "6–10", "3–5"];
const djDraft = { enabled: false, frequency: DEFAULT_DJ_FREQUENCY };
let djUpdate = null;
let djFrequencyPreview = null;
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
let streamToken = null;
let streamAttempt = 0;
let playback = "idle";
let audioContext;
let analyser;
let gain;
let spectrum;
let animation = 0;
let cityAudioTarget;
const audioBands = { bass: 0, mid: 0, treble: 0 };
const spectrumBandValues = [0, 0, 0];
const serverLevels = { low: 0, mid: 0, high: 0 };
const serverLevelQueue = [];
const MAX_LEVEL_QUEUE = 160;
let levelsAnchorStreamMs = null;
let serverLevelsAt = 0;
let levelsSource = null;
let levelsStationId = null;
let lastAnalyserSignalAt = 0;
let playbackStartedAt = 0;
let internalPause = false;
let forceServerFallback = false;
let activeAudioSource = "idle";
const ANALYSER_SILENCE_FALLBACK_MS = 300;
const SERVER_LEVELS_STALE_MS = 2500;
const bandEdgesHz = [30, 240, 1950, 9600];
const bandBoost = [1.12, 1.34, 2.10];
const bandEdges = new Uint16Array(bandEdgesHz.length);
let spectrumWidth = 0;
let spectrumHeight = 0;
let spectrumGradient;
let spectrumBars = 0;
const barStarts = [];
const barEnds = [];

function djSettings() {
    const station = status?.station;
    return {
        enabled: djUpdate?.enabled ?? station?.radio_dj ?? djDraft.enabled,
        frequency: djUpdate?.frequency ?? (station ? station.dj_frequency ?? DEFAULT_DJ_FREQUENCY : djDraft.frequency),
    };
}

function renderDjFrequency(frequency) {
    const range = DJ_SONG_RANGES[frequency - 1];
    const cadence = `Every ${range} songs`;
    if (Number(djFrequency.value) !== frequency) djFrequency.value = frequency;
    djFrequency.setAttribute("aria-valuetext", cadence);
    djFrequencyCadence.textContent = cadence;
}

function applyVocalsUi() {
    vocalsToggle.setAttribute("aria-checked", String(vocalsEnabled));
    vocalsControl.dataset.vocals = String(vocalsEnabled);
    vocalsHint.textContent = vocalsEnabled ? "Vocals · 48s tracks" : "Instrumental";
    themeField.hidden = !vocalsEnabled;
    for (const input of langInputs) {
        input.checked = input.value === lyricLanguage;
    }
}

function syncVocalsFromStation(station) {
    if (!station || station.id === syncedStationId) return;
    syncedStationId = station.id;
    vocalsEnabled = Boolean(station.vocals);
    if (station.lyric_language && LANGUAGE_LABELS[station.lyric_language]) {
        lyricLanguage = station.lyric_language;
    }
    if (!genre.value.trim() && station.genre) {
        genre.value = station.genre;
    }
    applyVocalsUi();
}

function render() {
    const station = status?.station;
    const worker = status?.worker;
    const phase = station?.phase ?? "idle";
    const isPlaying = wantsAudio && !!station;
    const transcript = station?.dj_transcript ?? "";
    const editing = tuning || djUpdate !== null;
    const dj = djSettings();
    vocalsToggle.disabled = editing;
    djToggle.disabled = editing;
    djToggle.setAttribute("aria-checked", String(dj.enabled));
    djFrequencyControl.hidden = !dj.enabled;
    djFrequency.disabled = tuning || djUpdate?.enabled !== undefined;
    if (djFrequencyControl.hidden || djFrequency.disabled) djFrequencyPreview = null;
    renderDjFrequency(djFrequencyPreview ?? dj.frequency);
    byId("dj-caption").hidden = !transcript;
    if (byId("dj-transcript").textContent !== transcript) {
        byId("dj-transcript").textContent = transcript;
    }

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
    byId("station-state").dataset.phase = transcript ? "dj" : phase;
    byId("state-label").textContent = transcript ? "DJ on air" : ({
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
        pill.disabled = editing;
        pill.setAttribute("aria-pressed", pill.textContent === station?.genre);
    }
    form.querySelector('button[type="submit"]').disabled = editing;
}

function connectCityAudio() {
    const city = window.TuneAmpCity;
    if (city && city !== cityAudioTarget) {
        city.setAudioSource(audioBands);
        cityAudioTarget = city;
    }
}

function resumeAudioContext() {
    if (audioContext && audioContext.state !== "running") {
        // Request resume within Tune or Play's input event, before the async stream lookup.
        audioContext.resume().catch(() => {});
    }
}

function setupAudio() {
    const AudioContext = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContext) return;
    if (!audioContext) {
        audioContext = new AudioContext();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.67;
        spectrum = new Uint8Array(analyser.frequencyBinCount);
        gain = audioContext.createGain();
        // Keep one source attached to the same-origin media element across retunes and pauses.
        audioContext.createMediaElementSource(audio).connect(analyser);
        analyser.connect(gain).connect(audioContext.destination);
        audio.volume = 1;
        const hzPerBin = audioContext.sampleRate / analyser.fftSize;
        for (let i = 0; i < bandEdges.length; i++) {
            bandEdges[i] = Math.min(spectrum.length, Math.ceil(bandEdgesHz[i] / hzPerBin));
        }
        updateSpectrumLayout();
        setVolume();
    }
    connectCityAudio();
    resumeAudioContext();
}

function setVolume() {
    const volume = Number(level.value) / 100;
    if (gain) gain.gain.setTargetAtTime(volume, audioContext.currentTime, 0.03);
    else audio.volume = volume;
}

function closeLevelsStream() {
    if (levelsSource) {
        levelsSource.close();
        levelsSource = null;
    }
    levelsStationId = null;
    serverLevelQueue.length = 0;
    levelsAnchorStreamMs = null;
    serverLevels.low = 0;
    serverLevels.mid = 0;
    serverLevels.high = 0;
    serverLevelsAt = 0;
}

function openLevelsStream(stationId, token) {
    if (typeof EventSource === "undefined" || stationId == null) return;
    if (levelsSource && levelsStationId === stationId) return;
    closeLevelsStream();
    levelsStationId = stationId;
    const query = token ? `?c=${encodeURIComponent(token)}` : "";
    const source = new EventSource(`/api/levels/${stationId}${query}`);
    source.onmessage = (event) => {
        if (source !== levelsSource) return;
        try {
            const data = JSON.parse(event.data);
            if (data.origin_ms != null && Number.isFinite(Number(data.origin_ms))) {
                levelsAnchorStreamMs = Number(data.origin_ms);
            }
            const frame = {
                streamMs: Number.isFinite(Number(data.stream_ms)) ? Number(data.stream_ms) : null,
                low: Math.max(0, Math.min(1, Number(data.low) || 0)),
                mid: Math.max(0, Math.min(1, Number(data.mid) || 0)),
                high: Math.max(0, Math.min(1, Number(data.high) || 0)),
            };
            serverLevels.low = frame.low;
            serverLevels.mid = frame.mid;
            serverLevels.high = frame.high;
            serverLevelsAt = performance.now();
            if (frame.streamMs !== null) {
                if (levelsAnchorStreamMs === null) {
                    levelsAnchorStreamMs = frame.streamMs;
                }
                serverLevelQueue.push(frame);
                if (serverLevelQueue.length > MAX_LEVEL_QUEUE) {
                    serverLevelQueue.shift();
                }
            }
        } catch {
            // Ignore malformed telemetry frames.
        }
    };
    levelsSource = source;
}

function sampleAlignedServerLevels() {
    if (serverLevelQueue.length === 0 || levelsAnchorStreamMs === null) {
        return serverLevels;
    }
    const targetMs = levelsAnchorStreamMs + (Number.isFinite(audio.currentTime) ? audio.currentTime * 1000 : 0);
    // Drop frames that are well behind the current playback position, keeping at least one.
    while (serverLevelQueue.length > 1 && serverLevelQueue[1].streamMs <= targetMs) {
        serverLevelQueue.shift();
    }
    const head = serverLevelQueue[0];
    const tail = serverLevelQueue[serverLevelQueue.length - 1];
    // If playback drifted far outside the buffered window, re-anchor gracefully.
    if (targetMs < head.streamMs - 1500 || targetMs > tail.streamMs + 1500) {
        levelsAnchorStreamMs = tail.streamMs - (Number.isFinite(audio.currentTime) ? audio.currentTime * 1000 : 0);
        return tail;
    }
    return head;
}

function disconnect(next = "idle") {
    playback = next;
    lastAnalyserSignalAt = 0;
    playbackStartedAt = 0;
    closeLevelsStream();
    if (streamId !== null) {
        streamId = null;
        streamToken = null;
        streamAttempt++;
        internalPause = true;
        try {
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
        } finally {
            internalPause = false;
        }
    }
    stopSpectrum();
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
        streamToken = `${Date.now().toString(36)}-${attempt}`;
        playback = "connecting";
        lastAnalyserSignalAt = 0;
        openLevelsStream(station.id, streamToken);
        audio.src = `/api/stream/${station.id}?c=${encodeURIComponent(streamToken)}`;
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
        if (checkedRevision === revision && !tuning && !djUpdate) {
            reachable = true;
            if (updated.station?.id !== status?.station?.id) djFrequencyPreview = null;
            status = updated;
            syncVocalsFromStation(updated.station);
            synchronize();
        }
    } catch {
        if (checkedRevision === revision && !tuning && !djUpdate) {
            reachable = false;
            render();
        }
    } finally {
        setTimeout(poll, 1000);
    }
}

async function tune() {
    const prompt = genre.value.trim();
    if (!prompt || tuning || djUpdate) return;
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
        const dj = djSettings();
        const response = await fetch("/api/station", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                genre: prompt,
                vocals: vocalsEnabled,
                lyric_theme: theme || null,
                lyric_language: lyricLanguage,
                radio_dj: dj.enabled,
                dj_frequency: dj.frequency,
            }),
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
            throw new Error(response.status === 400 ? await response.text() : "Unable to tune. Try again.");
        }
        status = await response.json();
        syncedStationId = status?.station?.id ?? null;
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

async function changeDj(setting) {
    const station = status?.station;
    if (!station) {
        Object.assign(djDraft, setting);
        render();
        return;
    }
    if (djUpdate) {
        djUpdate = { ...djUpdate, ...setting };
        render();
        return;
    }
    djUpdate = setting;
    revision++;
    const error = byId("tune-error");
    error.hidden = true;
    render();
    try {
        let submitted;
        do {
            submitted = djUpdate;
            const response = await fetch(`/api/station/${station.id}/dj`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(submitted),
                signal: AbortSignal.timeout(4000),
            });
            if (!response.ok) throw new Error("Radio DJ update failed");
            status = await response.json();
        } while (submitted !== djUpdate);
    } catch {
        error.textContent = "Unable to change Radio DJ. Try again.";
        error.hidden = false;
    } finally {
        revision++;
        djUpdate = null;
        synchronize();
    }
}

function updateSpectrumLayout() {
    if (!graph) return;
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
    }
    graph.setTransform(ratio, 0, 0, ratio, 0, 0);
    spectrumWidth = width;
    spectrumHeight = height;
    spectrumBars = Math.max(6, Math.floor(width / 24));
    spectrumGradient = graph.createLinearGradient(0, height, 0, 0);
    spectrumGradient.addColorStop(0, "#468b81");
    spectrumGradient.addColorStop(0.58, "#8bd6c3");
    spectrumGradient.addColorStop(1, "#ffb775");
    if (spectrum) {
        const hzPerBin = audioContext.sampleRate / analyser.fftSize;
        for (let band = 0; band < bandBoost.length; band++) {
            const low = bandEdgesHz[band];
            const frequencyRatio = bandEdgesHz[band + 1] / low;
            for (let i = 0; i < spectrumBars; i++) {
                const index = band * spectrumBars + i;
                const first = Math.floor(low * frequencyRatio ** (i / spectrumBars) / hzPerBin);
                const last = Math.floor(low * frequencyRatio ** ((i + 1) / spectrumBars) / hzPerBin);
                barStarts[index] = Math.max(1, first);
                barEnds[index] = Math.min(spectrum.length, Math.max(barStarts[index] + 1, last));
            }
        }
    }
    drawSpectrum(activeAudioSource);
}

function readBand(band) {
    let sum = 0;
    const first = bandEdges[band];
    const end = bandEdges[band + 1];
    for (let i = first; i < end; i++) sum += spectrum[i] * spectrum[i];
    return Math.min(1, Math.sqrt(sum / Math.max(end - first, 1)) / 255 * bandBoost[band]);
}

function drawSpectrum(mode) {
    if (!graph || spectrumWidth === 0) return;
    const live = mode === "analyser" || mode === "server";
    graph.clearRect(0, 0, spectrumWidth, spectrumHeight);
    graph.fillStyle = live ? spectrumGradient : "#355754";
    const totalBars = spectrumBars * bandBoost.length;
    const step = spectrumWidth / totalBars;
    spectrumBandValues[0] = audioBands.bass;
    spectrumBandValues[1] = audioBands.mid;
    spectrumBandValues[2] = audioBands.treble;
    const now = performance.now() * 0.004;
    for (let i = 0; i < totalBars; i++) {
        let strength = 0;
        if (mode === "analyser" && spectrum) {
            let peak = 0;
            for (let bin = barStarts[i]; bin < barEnds[i]; bin++) peak = Math.max(peak, spectrum[bin]);
            strength = Math.min(1, peak / 255 * bandBoost[Math.floor(i / spectrumBars)]);
        } else if (mode === "server") {
            const bandIndex = Math.floor(i / spectrumBars);
            const posInBand = (i % spectrumBars) / Math.max(1, spectrumBars - 1);
            const base = spectrumBandValues[bandIndex];
            const prev = spectrumBandValues[Math.max(0, bandIndex - 1)];
            const next = spectrumBandValues[Math.min(2, bandIndex + 1)];
            const blend = posInBand < 0.5
                ? prev * (0.5 - posInBand) * 0.45 + base * (1 - (0.5 - posInBand) * 0.45)
                : next * (posInBand - 0.5) * 0.45 + base * (1 - (posInBand - 0.5) * 0.45);
            const contour = 0.78 + 0.22 * Math.sin(i * 1.15 + now + bandIndex * 1.7);
            strength = Math.min(1, blend * contour);
        }
        const height = Math.max(2, strength * (spectrumHeight - 6));
        graph.fillRect(i * step, spectrumHeight - height, Math.max(1, step - 3), height);
    }
}

function stopSpectrum() {
    cancelAnimationFrame(animation);
    animation = 0;
    lastAnalyserSignalAt = 0;
    activeAudioSource = "idle";
    audioBands.bass = audioBands.mid = audioBands.treble = 0;
    drawSpectrum("idle");
}

function animateSpectrum() {
    connectCityAudio();
    const now = performance.now();
    const analyserReady = !forceServerFallback && audioContext?.state === "running" && !!analyser && !!spectrum;
    let analyserHasSignal = false;
    if (analyserReady) {
        analyser.getByteFrequencyData(spectrum);
        for (let i = 0; i < spectrum.length; i++) {
            if (spectrum[i] > 0) {
                analyserHasSignal = true;
                lastAnalyserSignalAt = now;
                break;
            }
        }
    }
    const serverFresh = serverLevelsAt > 0 && (now - serverLevelsAt) < SERVER_LEVELS_STALE_MS;
    const silenceRef = lastAnalyserSignalAt > 0 ? lastAnalyserSignalAt : playbackStartedAt;
    const analyserInHoldOff = analyserReady && (analyserHasSignal || (now - silenceRef) < ANALYSER_SILENCE_FALLBACK_MS);

    if (analyserInHoldOff) {
        activeAudioSource = "analyser";
        audioBands.bass = readBand(0);
        audioBands.mid = readBand(1);
        audioBands.treble = readBand(2);
    } else if (serverFresh) {
        activeAudioSource = "server";
        const aligned = sampleAlignedServerLevels();
        const smooth = 0.28;
        audioBands.bass += (aligned.low - audioBands.bass) * smooth;
        audioBands.mid += (aligned.mid - audioBands.mid) * smooth;
        audioBands.treble += (aligned.high - audioBands.treble) * smooth;
    } else {
        activeAudioSource = "idle";
        audioBands.bass = audioBands.mid = audioBands.treble = 0;
    }
    drawSpectrum(activeAudioSource);
    animation = requestAnimationFrame(animateSpectrum);
}

function startSpectrum() {
    if (!animation && !document.hidden && playback === "playing") {
        animation = requestAnimationFrame(animateSpectrum);
    }
}

form.addEventListener("submit", (event) => {
    event.preventDefault();
    tune();
});
vocalsToggle.addEventListener("click", () => {
    if (tuning || djUpdate) return;
    vocalsEnabled = !vocalsEnabled;
    applyVocalsUi();
    if (status?.station) {
        if (!genre.value.trim() && status.station.genre) {
            genre.value = status.station.genre;
        }
        tune();
    } else if (vocalsEnabled) {
        lyricTheme.focus();
    }
});
djToggle.addEventListener("click", () => {
    if (!tuning && !djUpdate) changeDj({ enabled: !djSettings().enabled });
});
djFrequency.addEventListener("input", () => {
    djFrequencyPreview = Number(djFrequency.value);
    renderDjFrequency(djFrequencyPreview);
});
djFrequency.addEventListener("change", () => {
    const frequency = Number(djFrequency.value);
    djFrequencyPreview = null;
    if (frequency !== djSettings().frequency) changeDj({ frequency });
    else render();
});
djFrequency.addEventListener("pointercancel", () => {
    djFrequencyPreview = null;
    render();
});
for (const input of langInputs) {
    input.addEventListener("change", () => {
        if (!input.checked) return;
        lyricLanguage = input.value;
        if (status?.station?.vocals && vocalsEnabled && status.station.lyric_language !== lyricLanguage && !tuning && !djUpdate) {
            if (!genre.value.trim() && status.station.genre) {
                genre.value = status.station.genre;
            }
            tune();
        }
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
for (const gestureEvent of ["pointerdown", "keydown"]) {
    document.addEventListener(gestureEvent, resumeAudioContext, { passive: true });
}
audio.addEventListener("play", resumeAudioContext);
audio.addEventListener("playing", () => {
    if (streamId === null) return;
    playback = "playing";
    lastAnalyserSignalAt = 0;
    playbackStartedAt = performance.now();
    connectCityAudio();
    resumeAudioContext();
    openLevelsStream(streamId, streamToken);
    startSpectrum();
    render();
});
audio.addEventListener("pause", () => {
    if (internalPause || streamId === null) return;
    wantsAudio = false;
    disconnect("paused");
    render();
});
audio.addEventListener("waiting", () => {
    if (streamId === null) return;
    playback = "connecting";
    stopSpectrum();
    render();
});
document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopSpectrum();
    else startSpectrum();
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

window.TuneAmpPlayer = {
    getAudioState() {
        return {
            playback,
            source: activeAudioSource,
            audioContextState: audioContext?.state ?? "none",
            bands: { ...audioBands },
            serverLevels: { ...serverLevels },
            serverLevelsFresh: serverLevelsAt > 0 && (performance.now() - serverLevelsAt) < SERVER_LEVELS_STALE_MS,
            forceServerFallback,
        };
    },
    setForceServerFallback(enabled) {
        forceServerFallback = Boolean(enabled);
        if (forceServerFallback) lastAnalyserSignalAt = 0;
    },
};

new ResizeObserver(updateSpectrumLayout).observe(canvas);
window.addEventListener("resize", updateSpectrumLayout);
setVolume();
poll();
