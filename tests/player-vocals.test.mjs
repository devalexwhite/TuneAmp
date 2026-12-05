import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const player = readFileSync(new URL("../web/player.js", import.meta.url), "utf8");

function element(properties = {}) {
    const attributes = new Map();
    const handlers = new Map();
    return {
        dataset: {}, textContent: "", value: "",
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: (name) => attributes.get(name),
        removeAttribute: (name) => attributes.delete(name),
        addEventListener: (event, handler) => handlers.set(event, handler),
        dispatch: (event) => handlers.get(event)({ preventDefault() {} }),
        focus() {}, pause() {}, load() {}, async play() {},
        ...properties,
    };
}

function loadPlayer(initialStation) {
    let station = initialStation;
    const requests = [];
    let nextPoll;
    const controls = new Map([
        ["spectrum", element({ getContext: () => null })],
        ["vocals-toggle", element({ closest: () => element() })],
        ["tune-form", element({ querySelector: () => element() })],
    ]);
    const byId = (id) => {
        if (!controls.has(id)) controls.set(id, element());
        return controls.get(id);
    };
    const pill = element({ textContent: "Dark Ambient" });
    const languages = ["english", "chinese", "japanese"].map((value) => element({ value }));
    runInNewContext(player, {
        document: {
            getElementById: byId, querySelector: () => null, addEventListener() {},
            querySelectorAll: (selector) => selector === ".pills button" ? [pill] : languages,
        },
        window: { addEventListener() {} },
        ResizeObserver: class { observe() {} },
        cancelAnimationFrame() {},
        AbortSignal,
        setTimeout: (callback) => { nextPoll = callback; },
        async fetch(path, options) {
            if (path !== "/api/status") {
                const payload = JSON.parse(options.body);
                requests.push([path, payload]);
                station = path === "/api/station"
                    ? { ...payload, id: (station?.id ?? 0) + 1 }
                    : { ...station, radio_dj: payload.enabled };
            }
            return { ok: true, async json() { return { station }; } };
        },
    });
    return { byId, languages, pill, requests, poll: () => nextPoll() };
}

const vocalStation = {
    id: 1, genre: "Midnight Jazz Noir", vocals: true,
    lyric_language: "japanese", lyric_theme: "rain", radio_dj: true, dj_frequency: 4,
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a fresh page carries the shared vocal settings into a preset tune after a DJ toggle", async () => {
    const { byId, languages, pill, requests } = loadPlayer(vocalStation);
    pill.dispatch("click");
    assert.deepEqual(requests, []);
    await settle();
    assert.equal(byId("vocals-toggle").getAttribute("aria-checked"), "true");
    assert.equal(languages.find(({ checked }) => checked).value, "japanese");
    byId("dj-toggle").dispatch("click");
    await settle();
    pill.dispatch("click");
    await settle();
    assert.deepEqual(requests, [
        ["/api/station/1/dj", { enabled: false }],
        ["/api/station", {
            genre: "Dark Ambient", vocals: true, lyric_language: "japanese",
            lyric_theme: "rain", radio_dj: false, dj_frequency: 4,
        }],
    ]);
});

test("polling preserves vocal edits and a manual tune can still select instrumental mode", async () => {
    const { byId, languages, pill, requests, poll } = loadPlayer(vocalStation);
    await settle();
    const chinese = languages.find(({ value }) => value === "chinese");
    chinese.checked = true;
    chinese.dispatch("change");
    byId("lyric-theme").value = "moonlight";
    byId("lyric-theme").dispatch("input");
    await poll();
    pill.dispatch("click");
    await settle();
    assert.deepEqual(requests[0][1], {
        genre: "Dark Ambient", vocals: true, lyric_language: "chinese",
        lyric_theme: "moonlight", radio_dj: true, dj_frequency: 4,
    });

    byId("vocals-toggle").dispatch("click");
    assert.equal(byId("vocals-hint").textContent, "Instrumental on next tune");
    await poll();
    byId("genre").value = "quiet piano";
    byId("tune-form").dispatch("submit");
    await settle();
    assert.deepEqual(requests[1][1], {
        genre: "quiet piano", vocals: false, lyric_language: "chinese",
        lyric_theme: null, radio_dj: true, dj_frequency: 4,
    });
});
