import * as THREE from "/vendor/three.module.min.js";
import {
    CELL_SIZE, CROSSWALK_CENTER, CROSSWALK_HALF, HALF_ROAD, ROAD_W, STOP_LINE,
    TRAFFIC_LENGTH, TRAFFIC_WIDTH, createTraffic, modulo, signalTime, vehicleSignal,
} from "./city-traffic.mjs";

const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
const HORIZON_COLOR = "#253e50";
const BAY_WIDTH = 18;
const SIDEWALK_HEIGHT = 0.22;

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function hash2i(ix, iz, salt = 0) {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(salt | 0, 1442695041);
    h = (h ^ (h >>> 13)) | 0;
    h = Math.imul(h, 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Fast tileable 2D value noise for organic asphalt puddles & grime
function createTileableNoise(gridSize, seed) {
    const rand = mulberry32(seed);
    const table = new Float32Array(gridSize * gridSize);
    for (let i = 0; i < table.length; i++) table[i] = rand();

    return function sample(u, v) {
        const x = ((u % 1) + 1) % 1 * gridSize;
        const y = ((v % 1) + 1) % 1 * gridSize;
        const x0 = Math.floor(x) % gridSize;
        const y0 = Math.floor(y) % gridSize;
        const x1 = (x0 + 1) % gridSize;
        const y1 = (y0 + 1) % gridSize;
        const fx = x - Math.floor(x);
        const fy = y - Math.floor(y);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);

        const n00 = table[y0 * gridSize + x0];
        const n10 = table[y0 * gridSize + x1];
        const n01 = table[y1 * gridSize + x0];
        const n11 = table[y1 * gridSize + x1];
        const nx0 = n00 + (n10 - n00) * sx;
        const nx1 = n01 + (n11 - n01) * sx;
        return nx0 + (nx1 - nx0) * sy;
    };
}

function createBuildingTextures(seed, warmBias = 0.55) {
    const rand = mulberry32(seed);
    const size = 512;

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = size;
    diffCanvas.height = size;
    const dCtx = diffCanvas.getContext("2d");

    const emisCanvas = document.createElement("canvas");
    emisCanvas.width = size;
    emisCanvas.height = size;
    const eCtx = emisCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext("2d");

    dCtx.fillStyle = "#0a1115";
    dCtx.fillRect(0, 0, size, size);
    eCtx.fillStyle = "#000000";
    eCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = "#b0b0b0";
    rCtx.fillRect(0, 0, size, size);

    for (let x = 0; x < size; x += 32) {
        dCtx.fillStyle = "rgba(24, 38, 46, 0.45)";
        dCtx.fillRect(x, 0, 2, size);
        dCtx.fillStyle = "rgba(2, 5, 7, 0.7)";
        dCtx.fillRect(x + 2, 0, 2, size);
    }
    for (let y = 0; y < size; y += 32) {
        dCtx.fillStyle = "rgba(4, 8, 10, 0.55)";
        dCtx.fillRect(0, y, size, 2);
    }

    for (let i = 0; i < 160; i++) {
        const gx = rand() * size;
        const gy = rand() * size;
        const gw = 2 + rand() * 8;
        const gh = 30 + rand() * 140;
        const alpha = 0.08 + rand() * 0.2;
        dCtx.fillStyle = `rgba(3, 6, 8, ${alpha.toFixed(3)})`;
        dCtx.fillRect(gx, gy, gw, gh);
        rCtx.fillStyle = `rgba(45, 45, 45, ${(alpha * 1.5).toFixed(3)})`;
        rCtx.fillRect(gx, gy, gw * 0.7, gh);
    }

    const cols = 16;
    const rows = 32;
    const cellW = size / cols;
    const cellH = size / rows;

    for (let r = 0; r < rows; r++) {
        if (rand() < 0.16) continue;
        const floorLitChance = 0.2 + rand() * 0.42;
        const floorWarm = rand() < warmBias;

        for (let c = 0; c < cols; c++) {
            const x = c * cellW + 4;
            const y = r * cellH + 3;
            const w = cellW - 8;
            const h = cellH - 6;

            rCtx.fillStyle = "#262626";
            rCtx.fillRect(x, y, w, h);

            if (rand() > floorLitChance) continue;

            const roll = rand();
            let color;
            if (floorWarm ? roll < 0.72 : roll < 0.34) {
                const palette = ["#ffb86c", "#ff9e44", "#ffd29d", "#e88438"];
                color = palette[Math.floor(rand() * palette.length)];
            } else if (roll < 0.9) {
                const palette = ["#6ee7d8", "#42c8c8", "#9ef0e4", "#2e9ea6"];
                color = palette[Math.floor(rand() * palette.length)];
            } else {
                color = "#e6f2ef";
            }

            const alpha = 0.38 + rand() * 0.62;
            dCtx.globalAlpha = alpha;
            dCtx.fillStyle = color;
            dCtx.fillRect(x, y, w, h);
            eCtx.globalAlpha = alpha;
            eCtx.fillStyle = color;
            eCtx.fillRect(x, y, w, h);
        }
    }
    dCtx.globalAlpha = 1;
    eCtx.globalAlpha = 1;

    const map = new THREE.CanvasTexture(diffCanvas);
    const emissiveMap = new THREE.CanvasTexture(emisCanvas);
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    for (const tex of [map, emissiveMap, roughnessMap]) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(2, 4);
        tex.anisotropy = 4;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    return { map, emissiveMap, roughnessMap };
}

// Shared realistic wet asphalt base (fine mineral aggregate + organic fBm wetness puddles)
function paintRealisticAsphaltBase(dCtx, rCtx, bCtx, w, h, seed) {
    const rand = mulberry32(seed);
    const nLow = createTileableNoise(6, seed + 11);
    const nMid = createTileableNoise(14, seed + 29);
    const nHigh = createTileableNoise(32, seed + 53);

    const dImg = dCtx.createImageData(w, h);
    const rImg = rCtx.createImageData(w, h);
    const bImg = bCtx.createImageData(w, h);
    const dData = dImg.data;
    const rData = rImg.data;
    const bData = bImg.data;

    for (let y = 0; y < h; y++) {
        const v = y / h;
        for (let x = 0; x < w; x++) {
            const u = x / w;
            const idx = (y * w + x) * 4;

            // Multi-octave fBm for irregular puddle wetness & grime
            const fbm = nLow(u, v) * 0.56 + nMid(u, v) * 0.30 + nHigh(u, v) * 0.14;
            // Fine mineral asphalt aggregate grain
            const grain = (rand() - 0.5) * 26;
            const speck = rand() < 0.04 ? 22 : 0;

            // Smoothly threshold fBm into realistic wet puddles (darker albedo, mirror-smooth roughness, flat bump)
            const puddleMask = Math.max(0, Math.min(1, (fbm - 0.54) / 0.14));

            // Base dark charcoal-slate wet asphalt
            const baseR = 24 + fbm * 12 + grain * 0.5 + speck;
            const baseG = 28 + fbm * 13 + grain * 0.5 + speck;
            const baseB = 33 + fbm * 15 + grain * 0.55 + speck;

            // Wet puddles darken the asphalt slightly
            const darken = 1.0 - puddleMask * 0.36;
            dData[idx] = Math.max(6, Math.min(255, baseR * darken));
            dData[idx + 1] = Math.max(8, Math.min(255, baseG * darken));
            dData[idx + 2] = Math.max(10, Math.min(255, baseB * darken));
            dData[idx + 3] = 255;

            // Roughness: damp asphalt (~155-205) transitioning to glossy puddles (~18-42)
            const rough = (182 - fbm * 42 + grain * 0.6) * (1 - puddleMask) + (24 + grain * 0.15) * puddleMask;
            const rByte = Math.max(12, Math.min(240, rough));
            rData[idx] = rByte;
            rData[idx + 1] = rByte;
            rData[idx + 2] = rByte;
            rData[idx + 3] = 255;

            // Bump: rough mineral grain flattened inside standing puddles
            const bump = (128 + grain * 2.2 + speck * 1.4) * (1 - puddleMask * 0.85) + 128 * (puddleMask * 0.85);
            const bByte = Math.max(0, Math.min(255, bump));
            bData[idx] = bByte;
            bData[idx + 1] = bByte;
            bData[idx + 2] = bByte;
            bData[idx + 3] = 255;
        }
    }

    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);
}

function drawManholeCover(dCtx, rCtx, bCtx, cx, cy, radius) {
    dCtx.save();
    dCtx.fillStyle = "#1a2026";
    dCtx.beginPath();
    dCtx.arc(cx, cy, radius, 0, Math.PI * 2);
    dCtx.fill();
    dCtx.strokeStyle = "#0a0e12";
    dCtx.lineWidth = 3;
    dCtx.stroke();
    dCtx.strokeStyle = "rgba(95, 112, 125, 0.35)";
    dCtx.lineWidth = 1.5;
    dCtx.beginPath();
    dCtx.arc(cx, cy, radius * 0.72, 0, Math.PI * 2);
    dCtx.stroke();
    dCtx.beginPath();
    dCtx.arc(cx, cy, radius * 0.42, 0, Math.PI * 2);
    dCtx.stroke();
    dCtx.restore();

    rCtx.save();
    rCtx.fillStyle = "#525252";
    rCtx.beginPath();
    rCtx.arc(cx, cy, radius, 0, Math.PI * 2);
    rCtx.fill();
    rCtx.restore();

    bCtx.save();
    bCtx.strokeStyle = "#ffffff";
    bCtx.lineWidth = 2;
    bCtx.beginPath();
    bCtx.arc(cx, cy, radius * 0.85, 0, Math.PI * 2);
    bCtx.stroke();
    bCtx.restore();
}

function createStraightRoadTextures() {
    const w = 512;
    const h = 512;
    const rand = mulberry32(9001);

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w;
    diffCanvas.height = h;
    const dCtx = diffCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rCtx = roughCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bCtx = bumpCanvas.getContext("2d");

    paintRealisticAsphaltBase(dCtx, rCtx, bCtx, w, h, 9001);

    // Subtle worn tire tracks along the 4 lanes
    const laneCenters = [w * 0.16, w * 0.36, w * 0.64, w * 0.84];
    for (const lx of laneCenters) {
        const g = dCtx.createLinearGradient(lx - 26, 0, lx + 26, 0);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.5, "rgba(6, 9, 12, 0.28)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        dCtx.fillStyle = g;
        dCtx.fillRect(lx - 26, 0, 52, h);

        // Tire tracks are slightly glossier when wet
        const rg = rCtx.createLinearGradient(lx - 22, 0, lx + 22, 0);
        rg.addColorStop(0, "rgba(70,70,70,0)");
        rg.addColorStop(0.5, "rgba(62,62,62,0.32)");
        rg.addColorStop(1, "rgba(70,70,70,0)");
        rCtx.fillStyle = rg;
        rCtx.fillRect(lx - 22, 0, 44, h);
    }

    // Curb gutters & storm grates on left and right edges
    dCtx.fillStyle = "#101519";
    dCtx.fillRect(0, 0, 18, h);
    dCtx.fillRect(w - 18, 0, 18, h);
    dCtx.fillStyle = "#2b333a";
    dCtx.fillRect(0, 0, 5, h);
    dCtx.fillRect(w - 5, 0, 5, h);

    // Storm grates along the gutter
    for (let gy = 48; gy < h; gy += 256) {
        for (const gx of [7, w - 17]) {
            dCtx.fillStyle = "#080b0e";
            dCtx.fillRect(gx, gy, 10, 34);
            dCtx.fillStyle = "#2b343c";
            for (let sy = gy + 3; sy < gy + 32; sy += 5) {
                dCtx.fillRect(gx + 1, sy, 8, 2);
            }
        }
    }

    // Most paint has worn away. Leave thinning dashes and ghosted maintenance marks.
    for (let y = 8; y < h; y += 123) {
        dCtx.fillStyle = "rgba(176,155,107,0.23)";
        dCtx.fillRect(w * 0.5 - 1, y, 3, 38);
        dCtx.fillStyle = "rgba(151,170,178,0.18)";
        dCtx.fillRect(w * 0.76, y + 19, 3, 31);
        dCtx.fillRect(w * 0.24, y + 19, 3, 31);
    }

    // Subtle asphalt wear chips over paint lines so they look aged & realistic
    for (let i = 0; i < 160; i++) {
        const px = w * 0.5 - 10 + rand() * 20;
        const py = rand() * h;
        dCtx.fillStyle = "rgba(18, 22, 26, 0.55)";
        dCtx.fillRect(px, py, 2 + rand() * 4, 2 + rand() * 6);
    }

    // Manhole cover in right lane
    drawManholeCover(dCtx, rCtx, bCtx, w * 0.64, h * 0.32, 13);

    const map = new THREE.CanvasTexture(diffCanvas);
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    for (const tex of [map, roughnessMap, bumpMap]) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(1, 4);
        tex.anisotropy = 8;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    return { map, roughnessMap, bumpMap };
}

function createIntersectionTextures() {
    const w = 512;
    const h = 512;

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w;
    diffCanvas.height = h;
    const dCtx = diffCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rCtx = roughCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = w;
    bumpCanvas.height = h;
    const bCtx = bumpCanvas.getContext("2d");

    paintRealisticAsphaltBase(dCtx, rCtx, bCtx, w, h, 9137);

    // Center manhole cover
    drawManholeCover(dCtx, rCtx, bCtx, w * 0.5, h * 0.5, 16);

    const map = new THREE.CanvasTexture(diffCanvas);
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    for (const tex of [map, roughnessMap, bumpMap]) {
        tex.anisotropy = 8;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    return { map, roughnessMap, bumpMap };
}

function createSidewalkTextures() {
    const size = 256;
    const rand = mulberry32(4141);
    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = size;
    diffCanvas.height = size;
    const dCtx = diffCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext("2d");

    dCtx.fillStyle = "#1d252b";
    dCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = "#888888";
    rCtx.fillRect(0, 0, size, size);

    // Concrete paving slab grid
    const step = 32;
    for (let y = 0; y < size; y += step) {
        for (let x = 0; x < size; x += step) {
            const v = 24 + Math.floor(rand() * 14);
            dCtx.fillStyle = `rgb(${v}, ${v + 5}, ${v + 9})`;
            dCtx.fillRect(x + 1, y + 1, step - 2, step - 2);
            const rv = 70 + Math.floor(rand() * 75);
            rCtx.fillStyle = `rgb(${rv}, ${rv}, ${rv})`;
            rCtx.fillRect(x + 1, y + 1, step - 2, step - 2);
        }
    }

    // Dark expansion joints
    dCtx.strokeStyle = "#0c1115";
    dCtx.lineWidth = 2;
    for (let p = 0; p <= size; p += step) {
        dCtx.beginPath();
        dCtx.moveTo(p, 0);
        dCtx.lineTo(p, size);
        dCtx.stroke();
        dCtx.beginPath();
        dCtx.moveTo(0, p);
        dCtx.lineTo(size, p);
        dCtx.stroke();
    }

    const map = new THREE.CanvasTexture(diffCanvas);
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    for (const tex of [map, roughnessMap]) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(8, 8);
        tex.anisotropy = 4;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    return { map, roughnessMap };
}

function createUmbrellaCanopyTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    // ConeGeometry UV maps U around circumference [0..1] and V from bottom [0] to tip [1]
    // Top of canvas (y=0) is the tip (V=1); bottom of canvas (y=size) is the rim (V=0)
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0.0, "#ffffff");
    grad.addColorStop(0.28, "#d4f7ff");
    grad.addColorStop(0.75, "#7ac8d8");
    grad.addColorStop(1.0, "#3a6e7c");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // 10 radial umbrella ribs & panel seams
    const ribs = 10;
    const ribStep = size / ribs;
    for (let i = 0; i < ribs; i++) {
        const rx = i * ribStep;
        // Dark structural rib
        ctx.fillStyle = "rgba(12, 24, 30, 0.72)";
        ctx.fillRect(rx, 0, 3, size);
        // Soft specular highlight beside each rib
        ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
        ctx.fillRect(rx + 3, 0, 4, size);
    }

    // Concentric fabric tension ring & subtle neon-lit rim trim
    ctx.fillStyle = "rgba(10, 20, 26, 0.55)";
    ctx.fillRect(0, size - 12, size, 8);
    ctx.fillStyle = "rgba(215, 250, 255, 0.85)";
    ctx.fillRect(0, size - 4, size, 4);
    ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
    ctx.fillRect(0, size - 16, size, 3);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createRippleTexture() {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const c = size * 0.5;
    ctx.clearRect(0, 0, size, size);

    // Outer primary concentric ring
    const rings = [
        { r: 0.44, w: 3.2, a: 0.85 },
        { r: 0.30, w: 2.2, a: 0.55 },
        { r: 0.16, w: 1.5, a: 0.35 },
    ];
    for (const ring of rings) {
        ctx.beginPath();
        ctx.arc(c, c, c * ring.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(190, 240, 255, ${ring.a})`;
        ctx.lineWidth = ring.w;
        ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSplashTexture() {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);

    // Upward splash crown streaks radiating from bottom center
    const cx = size * 0.5;
    const by = size * 0.92;
    const rays = [-0.85, -0.52, -0.22, 0.0, 0.24, 0.54, 0.86];
    for (let i = 0; i < rays.length; i++) {
        const a = rays[i];
        const len = size * (0.48 + (i % 2) * 0.24);
        const ex = cx + Math.sin(a) * len * 0.72;
        const ey = by - Math.cos(a) * len;
        const grad = ctx.createLinearGradient(cx, by, ex, ey);
        grad.addColorStop(0.0, "rgba(210, 245, 255, 0.9)");
        grad.addColorStop(0.55, "rgba(170, 232, 255, 0.6)");
        grad.addColorStop(1.0, "rgba(140, 220, 255, 0.0)");
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx, by);
        ctx.lineTo(ex, ey);
        ctx.stroke();
    }
    // Bright impact core
    const core = ctx.createRadialGradient(cx, by - 4, 1, cx, by - 4, 14);
    core.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    core.addColorStop(0.5, "rgba(170, 235, 255, 0.45)");
    core.addColorStop(1, "rgba(140, 220, 255, 0.0)");
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createBlimpBillboardTexture(title, subtitle, primary, secondary) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");

    const grad = ctx.createLinearGradient(0, 0, 512, 256);
    grad.addColorStop(0, "#071820");
    grad.addColorStop(0.5, "#0d2830");
    grad.addColorStop(1, "#1c1310");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    ctx.save();
    ctx.beginPath();
    ctx.arc(415, 128, 66, 0, Math.PI * 2);
    ctx.fillStyle = secondary;
    ctx.globalAlpha = 0.24;
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = primary;
    ctx.lineWidth = 6;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 16;
    ctx.strokeRect(10, 10, 492, 236);

    ctx.fillStyle = primary;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 18;
    ctx.font = "bold 54px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(title, 34, 102);

    ctx.fillStyle = secondary;
    ctx.shadowColor = secondary;
    ctx.shadowBlur = 12;
    ctx.font = "600 22px monospace";
    ctx.fillText(subtitle, 36, 166);

    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(4, 10, 14, 0.28)";
    for (let y = 0; y < 256; y += 6) {
        ctx.fillRect(0, y, 512, 2);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSearchlightTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");

    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, "rgba(210, 255, 248, 0.55)");
    grad.addColorStop(0.25, "rgba(130, 230, 220, 0.26)");
    grad.addColorStop(0.7, "rgba(80, 190, 195, 0.08)");
    grad.addColorStop(1.0, "rgba(40, 120, 130, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 256);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSoftGlowTexture(innerColor, outerColor) {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0.0, innerColor);
    grad.addColorStop(0.45, outerColor);
    grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSkyDomeTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    const vGrad = ctx.createLinearGradient(0, 0, 0, 512);
    vGrad.addColorStop(0.0, "#04080b");
    vGrad.addColorStop(0.24, "#0b1b24");
    // Fully fogged geometry and the sky share the same color at the horizon.
    vGrad.addColorStop(0.35, HORIZON_COLOR);
    vGrad.addColorStop(0.57, HORIZON_COLOR);
    vGrad.addColorStop(0.67, "#142026");
    vGrad.addColorStop(1.0, "#05090c");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSurfaceTextures(seed, fabric) {
    const size = 128;
    const rand = mulberry32(seed);
    const clouds = createTileableNoise(8, seed);
    const streaks = createTileableNoise(16, seed + 1);
    const layers = [];
    for (let i = 0; i < 3; i++) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        layers.push({ canvas, ctx, pixels: ctx.createImageData(size, size) });
    }

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = x / size;
            const v = y / size;
            const dirt = clouds(u, v) * 0.65 + streaks(u * 2, v * 0.25) * 0.35;
            const grain = rand() - 0.5;
            const seamX = (x + (fabric ? 0 : 13 * Math.floor(y / 32))) % (fabric ? 42 : 50);
            const seamY = y % (fabric ? 64 : 32);
            const seam = Math.min(seamX, seamY) < (fabric ? 1 : 2);
            const lip = !seam && Math.min(seamX, seamY) === (fabric ? 1 : 2);
            const rivet = !fabric && (seamX - 5) ** 2 + (seamY - 6) ** 2 <= 2;
            const weave = fabric ? ((x + 2 * y) % 5 - 2) * 3 : 0;
            const paint = 223 - dirt * 105 + grain * 34 + weave - 68 * seam + 33 * (lip || rivet);
            const roughness = (fabric ? 123 : 48) + dirt * 102 + grain * 28 + 32 * seam;
            const height = 142 + grain * 30 + weave * 2 - 64 * seam + 39 * (lip || rivet);
            const offset = (y * size + x) * 4;
            for (let i = 0; i < layers.length; i++) {
                const value = i === 0 ? paint : i === 1 ? roughness : height;
                const data = layers[i].pixels.data;
                data[offset] = data[offset + 1] = data[offset + 2] = value;
                data[offset + 3] = 255;
            }
        }
    }

    const [map, roughnessMap, bumpMap] = layers.map(({ canvas, ctx, pixels }) => {
        ctx.putImageData(pixels, 0, 0);
        return new THREE.CanvasTexture(canvas);
    });
    map.colorSpace = THREE.SRGBColorSpace;
    return { map, roughnessMap, bumpMap };
}

function createVehicleReflections() {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    const sky = ctx.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0, "#27333e");
    sky.addColorStop(0.38, "#4c6079");
    sky.addColorStop(0.47, "#6c829d");
    sky.addColorStop(0.54, "#151f25");
    sky.addColorStop(1, "#0f141a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 128);

    ctx.fillStyle = "#59bdcd";
    ctx.fillRect(19, 30, 35, 3);
    ctx.fillRect(172, 18, 6, 37);
    ctx.fillStyle = "#ffd4a2";
    ctx.fillRect(79, 43, 32, 4);
    ctx.fillRect(222, 33, 8, 26);
    ctx.fillStyle = "#b2e8ff";
    ctx.fillRect(149, 36, 29, 2);
    ctx.fillRect(222, 36, 17, 3);
    ctx.fillStyle = "#edf4ff";
    ctx.fillRect(32, 49, 23, 2);
    for (let y = 22; y < 32; y += 2) {
        ctx.fillStyle = y % 4 === 0 ? "#e7dfc9" : "#526377";
        ctx.fillRect(88, y, 53, 1);
    }
    ctx.fillStyle = "#bac9d2";
    ctx.fillRect(126, 22, 30, 11);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.mapping = THREE.EquirectangularReflectionMapping;
    return texture;
}

// Bake parts sharing a material into one geometry, with one instance per model.
function joinModelParts(parts) {
    let vertexCount = 0;
    let indexCount = 0;
    for (const part of parts) {
        const count = part.attributes.position.count;
        vertexCount += count;
        indexCount += part.index ? part.index.count : count;
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = new Uint16Array(indexCount);
    let vertex = 0;
    let index = 0;
    for (const part of parts) {
        const { position, normal, uv } = part.attributes;
        positions.set(position.array, vertex * 3);
        normals.set(normal.array, vertex * 3);
        uvs.set(uv.array, vertex * 2);
        const count = part.index ? part.index.count : position.count;
        for (let i = 0; i < count; i++) indices[index++] = vertex + (part.index ? part.index.array[i] : i);
        vertex += position.count;
        part.dispose();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    return geometry;
}

// Loft bevelled cross-sections from the tail to the nose (+Z).
function createHull(sections, roundEdges = false) {
    const positions = [];
    const uvs = [];
    const profile = [
        [-0.79, 0], [0.79, 0], [1, 0.23], [0.94, 0.73],
        [0.67, 1], [-0.67, 1], [-0.94, 0.73], [-1, 0.23],
    ];
    const start = sections[0][0];
    const length = sections[sections.length - 1][0] - start;
    function vertex(section, side, endCap = false) {
        const [z, halfWidth, bottom, top] = section;
        const [x, y] = profile[side % profile.length];
        positions.push(x * halfWidth, bottom + (top - bottom) * y, z);
        if (endCap) uvs.push(x * 0.5 + 0.5, y);
        else uvs.push((z - start) / length, side / profile.length);
    }
    for (let i = 1; i < sections.length; i++) {
        for (let side = 0; side < profile.length; side++) {
            vertex(sections[i - 1], side);
            vertex(sections[i - 1], side + 1);
            vertex(sections[i], side + 1);
            vertex(sections[i - 1], side);
            vertex(sections[i], side + 1);
            vertex(sections[i], side);
        }
    }
    const shellVertices = positions.length / 3;
    for (let side = 1; side < profile.length - 1; side++) {
        vertex(sections[0], 0, true);
        vertex(sections[0], side + 1, true);
        vertex(sections[0], side, true);
        vertex(sections[sections.length - 1], 0, true);
        vertex(sections[sections.length - 1], side, true);
        vertex(sections[sections.length - 1], side + 1, true);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    if (roundEdges) {
        // Weld the lighting normals along the pod shells while keeping the end plates sharp.
        const normal = geometry.attributes.normal;
        const shared = new Map();
        for (let i = 0; i < shellVertices; i++) {
            const key = positions.slice(i * 3, i * 3 + 3).join(",");
            if (!shared.has(key)) shared.set(key, []);
            shared.get(key).push(i);
        }
        const average = new THREE.Vector3();
        for (const vertices of shared.values()) {
            average.set(0, 0, 0);
            for (const i of vertices) {
                average.x += normal.getX(i);
                average.y += normal.getY(i);
                average.z += normal.getZ(i);
            }
            average.normalize();
            for (const i of vertices) normal.setXYZ(i, average.x, average.y, average.z);
        }
    }
    return geometry;
}

function modelBox(w, h, d, x, y, z) {
    return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

function createSpinnerMarkings() {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    const rand = mulberry32(719);
    ctx.fillStyle = "#a9bec7";
    ctx.font = "900 40px 'Liberation Sans Narrow', sans-serif";
    ctx.fillText("POLICE", 12, 43);
    ctx.font = "bold 18px monospace";
    ctx.fillText("SPINNER  /  995", 13, 65);
    ctx.fillRect(12, 73, 170, 2);
    ctx.font = "bold 25px monospace";
    ctx.fillText("09", 196, 64);
    for (let i = 0; i < 300; i++) ctx.clearRect(rand() * 256, rand() * 96, 2.5, 2.0);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({ map, alphaTest: 0.35, roughness: 0.56, emissive: 0x233846,
        emissiveIntensity: 0.27 });
}

function createVehicleModel(spinner) {
    const hull = spinner
        ? createHull([[-3.15, 0.86, -0.24, 0.62], [-2.05, 1.23, -0.48, 0.82], [0.2, 1.24, -0.43, 0.89],
            [2.22, 0.95, -0.31, 0.56], [3.05, 0.63, -0.14, 0.28]])
        : createHull([[-3.08, 1.24, 0.32, 1.02], [-2.47, 1.39, 0.29, 1.2], [0.95, 1.35, 0.28, 1.19],
            [2.52, 1.22, 0.31, 0.96], [3.03, 1.06, 0.41, 0.77]]);
    const canopy = spinner
        ? createHull([[-1.79, 0.92, 0.59, 0.88], [-0.91, 0.91, 0.72, 1.45],
            [0.62, 0.85, 0.73, 1.36], [1.7, 0.76, 0.52, 0.65]])
        : createHull([[-2.04, 1.03, 1.03, 1.18], [-1.23, 0.96, 1.08, 1.91],
            [0.33, 0.9, 1.08, 1.89], [1.65, 1.04, 0.94, 1.1]]);
    const armor = [hull];
    const hardware = [];
    const heads = [];
    const tails = [];
    const intakes = [];
    const markings = [];
    const headZ = spinner ? 2.89 : 3.035;
    const headY = spinner ? 0.14 : 0.62;
    const rearZ = spinner ? -3.16 : -3.09;
    const tailY = spinner ? 0.25 : 0.79;

    for (const side of [-1, 1]) {
        const lampX = side * (spinner ? 0.49 : 0.77);
        hardware.push(modelBox(0.6, 0.28, 0.34, lampX, headY, headZ - 0.11));
        heads.push(modelBox(0.35, 0.13, 0.12, lampX, headY + 0.025, headZ + 0.065));
        heads.push(modelBox(0.11, 0.1, 0.12, lampX - side * 0.22, headY - 0.016, headZ + 0.059));
        tails.push(modelBox(spinner ? 0.66 : 0.97, 0.12, 0.08, side * 0.54, tailY, rearZ));
        if (spinner) {
            armor.push(createHull([[-2.61, 0.38, -0.49, 0.30], [-1.65, 0.59, -0.58, 0.44],
                [0.94, 0.55, -0.55, 0.30], [1.88, 0.26, -0.35, 0.17]]).translate(side * 1.43, 0, 0));
            hardware.push(new THREE.CylinderGeometry(0.35, 0.42, 0.25, 10).translate(side * 1.48, -0.53, -1.46));
            heads.push(new THREE.CylinderGeometry(0.22, 0.25, 0.10, 10).translate(side * 1.48, -0.685, -1.46));
            tails.push(modelBox(0.24, 0.09, 0.17, side * 1.54, -0.12, -2.55));
            intakes.push(modelBox(0.17, 0.25, 1.19, side * 1.97, -0.04, -0.31));
        } else {
            const podX = side * 1.46;
            armor.push(createHull([[0.16, 0.26, -0.17, 0.46], [0.83, 0.56, -0.41, 0.85],
                [2.12, 0.62, -0.50, 0.94], [2.99, 0.50, -0.39, 0.83],
                [3.34, 0.40, -0.26, 0.69]], true).translate(podX, 0, 0));
            armor.push(createHull([[-2.92, 0.32, -0.22, 0.65], [-2.42, 0.62, -0.49, 0.92],
                [-1.02, 0.61, -0.49, 0.93], [-0.66, 0.34, -0.32, 0.70]], true).translate(side * 1.33, 0, 0));
            hardware.push(new THREE.CylinderGeometry(0.43, 0.48, 0.16, 16)
                .rotateX(Math.PI * 0.5).translate(podX, 0.19, 3.34));
            intakes.push(new THREE.TorusGeometry(0.36, 0.045, 6, 19).translate(podX, 0.19, 3.438));
            heads.push(new THREE.TorusGeometry(0.306, 0.044, 6, 14, Math.PI * 0.80)
                .rotateZ(side * Math.PI * 0.54).translate(podX, 0.19, 3.448));
            heads.push(modelBox(0.087, 0.40, 0.045, podX - side * 0.092, 0.19, 3.45));
            intakes.push(new THREE.CylinderGeometry(0.33, 0.33, 0.18, 12)
                .rotateZ(Math.PI * 0.5).translate(side * 1.86, 0.14, -1.95));
            hardware.push(modelBox(0.07, 0.22, 1.74, side * 1.36, 0.43, -0.36));
            intakes.push(modelBox(0.10, 0.035, 1.84, side * 1.43, 0.57, -0.33));
            for (let j = 0; j < 5; j++) intakes.push(modelBox(0.12, 0.10, 0.08, side * 1.41, 0.43, -0.92 + j * 0.20));
            hardware.push(modelBox(0.13, 0.12, 1.14, side * 0.98, 1.12, 0.04));
            tails.push(modelBox(0.17, 0.095, 0.31, side * 0.59, 2.04, -0.42));
            markings.push(new THREE.PlaneGeometry(1.58, 0.40)
                .rotateY(side * Math.PI * 0.5).translate(side * 1.36, 0.82, -0.27));
            armor.push(modelBox(0.112, 0.035, 1.11, side * 0.64, 1.24, 1.04).rotateX(0.03));
            intakes.push(modelBox(0.32, 0.028, 0.44, side * 0.56, 1.221, 0.88));
            for (let i = 0; i < 4; i++) hardware.push(modelBox(0.36, 0.03, 0.025, side * 0.56, 1.238, 0.72 + i * 0.11));
        }
    }
    hardware.push(modelBox(spinner ? 1.0 : 1.55, 0.21, 0.21, 0, headY - 0.12, headZ - 0.08));
    hardware.push(modelBox(1.62, 0.22, 0.25, 0, tailY - 0.32, rearZ + 0.09));
    const glass = [canopy];
    if (spinner) glass.push(modelBox(0.36, 0.12, 0.65, 0, -0.455, 0.66));
    else {
        hardware.push(modelBox(1.31, 0.145, 0.36, 0, 1.99, -0.43));
        heads.push(modelBox(0.92, 0.063, 0.25, 0, 2.05, -0.39));
        armor.push(modelBox(0.14, 0.14, 1.78, 0, 1.87, -0.34));
    }
    return {
        armor: joinModelParts(armor),
        hardware: joinModelParts(hardware),
        intakes: joinModelParts(intakes),
        glass: joinModelParts(glass),
        heads: joinModelParts(heads),
        tails: joinModelParts(tails),
        markings: markings.length ? joinModelParts(markings) : null,
    };
}

function createPedestrianModel() {
    // Articulated human figure with Blade Runner trench-coat silhouette.
    // All limb segments are authored with their origin at the parent joint.
    // Standing reference: sole y=0, ankle y=0.10, knee y=0.51, hip y=0.93,
    // pelvis/torso origin y=0.96, shoulders y=1.50, neck base y=1.58, head top y=1.92.

    // 1. Torso / Pelvis / Trench Coat (origin at pelvis y=0)
    const coat = new THREE.LatheGeometry([
        new THREE.Vector2(0.32, -0.34),
        new THREE.Vector2(0.30, -0.18),
        new THREE.Vector2(0.24, 0.02),
        new THREE.Vector2(0.21, 0.16),
        new THREE.Vector2(0.25, 0.36),
        new THREE.Vector2(0.29, 0.52),
        new THREE.Vector2(0.24, 0.60),
        new THREE.Vector2(0.13, 0.63),
    ], 12).scale(1.0, 1.0, 0.68);
    const collar = new THREE.CylinderGeometry(0.145, 0.175, 0.13, 10, 1, true).translate(0, 0.65, -0.01);
    const lapelL = modelBox(0.08, 0.24, 0.04, -0.09, 0.48, 0.17);
    const lapelR = modelBox(0.08, 0.24, 0.04, 0.09, 0.48, 0.17);
    const belt = new THREE.CylinderGeometry(0.225, 0.23, 0.055, 12).scale(1.0, 1.0, 0.70).translate(0, 0.12, 0);
    const shoulderPadL = new THREE.SphereGeometry(0.105, 8, 6).scale(1.1, 0.75, 0.85).translate(-0.24, 0.53, 0);
    const shoulderPadR = new THREE.SphereGeometry(0.105, 8, 6).scale(1.1, 0.75, 0.85).translate(0.24, 0.53, 0);
    const torso = joinModelParts([coat, collar, lapelL, lapelR, belt, shoulderPadL, shoulderPadR]);

    // 2. Head & Neck (origin at base of neck y=0)
    const neck = new THREE.CylinderGeometry(0.068, 0.078, 0.12, 8).translate(0, 0.05, 0);
    const cranium = new THREE.SphereGeometry(1, 10, 8).scale(0.115, 0.145, 0.125).translate(0, 0.21, 0.012);
    const jaw = new THREE.SphereGeometry(1, 8, 6).scale(0.088, 0.085, 0.098).translate(0, 0.135, 0.025);
    const head = joinModelParts([neck, cranium, jaw]);

    // 3. Upper Arm (origin at shoulder joint y=0, extends to elbow y=-0.30)
    const upperArm = joinModelParts([
        new THREE.SphereGeometry(0.078, 8, 6),
        new THREE.CylinderGeometry(0.072, 0.060, 0.30, 8).translate(0, -0.15, 0),
        new THREE.SphereGeometry(0.058, 7, 5).translate(0, -0.30, 0),
    ]);

    // 4. Forearm & Hand (origin at elbow joint y=0, extends to hand y=-0.31)
    const forearm = joinModelParts([
        new THREE.CylinderGeometry(0.058, 0.046, 0.26, 8).translate(0, -0.13, 0),
        new THREE.CylinderGeometry(0.052, 0.052, 0.04, 8).translate(0, -0.25, 0),
        new THREE.SphereGeometry(0.050, 7, 5).scale(0.85, 1.15, 0.75).translate(0, -0.30, 0.01),
    ]);

    // 5. Thigh (origin at hip joint y=0, extends to knee y=-0.42)
    const thigh = joinModelParts([
        new THREE.SphereGeometry(0.095, 8, 6),
        new THREE.CylinderGeometry(0.092, 0.072, 0.42, 8).translate(0, -0.21, 0),
        new THREE.SphereGeometry(0.070, 7, 5).translate(0, -0.42, 0),
    ]);

    // 6. Calf / Shin (origin at knee joint y=0, extends to ankle y=-0.41)
    const calf = joinModelParts([
        new THREE.CylinderGeometry(0.068, 0.052, 0.41, 8).translate(0, -0.205, 0),
    ]);

    // 7. Foot / Boot (origin at ankle joint y=0, sole at y=-0.10, toe +z)
    const foot = joinModelParts([
        new THREE.CylinderGeometry(0.054, 0.058, 0.09, 7).translate(0, -0.045, 0),
        modelBox(0.105, 0.085, 0.24, 0, -0.06, 0.065),
        new THREE.SphereGeometry(0.054, 7, 5).scale(1.0, 0.72, 1.1).translate(0, -0.065, 0.175),
    ]);

    return { torso, head, upperArm, forearm, thigh, calf, foot };
}

function createUmbrellaModel() {
    // Handle + shaft (origin at hand grip y=0, extends to canopy hub y=1.12)
    const shaft = joinModelParts([
        // Ergonomic grip + curved J-hook base
        new THREE.CylinderGeometry(0.026, 0.028, 0.14, 7).translate(0, -0.02, 0),
        new THREE.TorusGeometry(0.055, 0.022, 6, 10, Math.PI).rotateY(Math.PI * 0.5).translate(0, -0.09, -0.055),
        // Sleek illuminated shaft + ferrule tip
        new THREE.CylinderGeometry(0.018, 0.020, 1.24, 7).translate(0, 0.62, 0),
        new THREE.ConeGeometry(0.022, 0.11, 6).translate(0, 1.28, 0),
    ]);

    // Curved ribbed domed canopy (origin at canopy hub y=0, radius 0.96, dome height 0.34)
    // LatheGeometry V goes 0 (bottom rim) -> 1 (top tip), matching createUmbrellaCanopyTexture()
    const canopy = new THREE.LatheGeometry([
        new THREE.Vector2(0.96, -0.26),
        new THREE.Vector2(0.90, -0.15),
        new THREE.Vector2(0.76, -0.03),
        new THREE.Vector2(0.54, 0.07),
        new THREE.Vector2(0.28, 0.13),
        new THREE.Vector2(0.02, 0.16),
    ], 12);

    return { shaft, canopy };
}

function reactBuildingWindows(material, bands, rainTime = { value: 0 }) {
    material.customProgramCacheKey = () => "tuneamp-building-windows-v3";
    material.onBeforeCompile = (shader) => {
        shader.uniforms.windowBands = bands;
        shader.uniforms.rainTime = rainTime;
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying float windowBuilding;")
            .replace("#include <project_vertex>", `
                #include <project_vertex>
                vec4 center = vec4(0.0, 0.0, 0.0, 1.0);
                #ifdef USE_INSTANCING
                    center = instanceMatrix * center;
                #endif
                center = modelMatrix * center;
                windowBuilding = fract(sin(dot(center.xz, vec2(0.0143, 0.0391))) * 437.585);
            `);
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", `
                #include <common>
                uniform vec3 windowBands;
                uniform float rainTime;
                varying float windowBuilding;
            `)
            .replace("#include <emissivemap_fragment>", `
                #include <emissivemap_fragment>
                float tier = floor(vEmissiveMapUv.y * 16.0);
                float phase = tier * 0.42 + windowBuilding * 6.28318;
                vec3 weights = pow(0.5 + 0.5 * cos(phase + vec3(0.0, 2.0944, 4.1888)), vec3(2.0));
                vec3 pulse = windowBands * weights;
                float energy = dot(pulse, vec3(1.0));
                vec3 amber = vec3(1.65, 0.72, 0.16);
                vec3 cyan  = vec3(0.10, 1.15, 1.45);
                vec3 neon  = vec3(1.48, 0.34, 1.18);
                vec3 tint = pulse.x * amber + pulse.y * cyan + pulse.z * neon;
                float lit = dot(totalEmissiveRadiance, vec3(0.30, 0.50, 0.20));
                totalEmissiveRadiance = totalEmissiveRadiance * (1.0 + energy * 1.15) + lit * tint * 1.85;
                // Animated wet rain streaks running down building facades
                float colId = floor(vEmissiveMapUv.x * 28.0);
                float colSeed = fract(sin(colId * 127.1 + windowBuilding * 311.7) * 43758.5453);
                float streakY = fract(vEmissiveMapUv.y * 2.4 + rainTime * (0.45 + colSeed * 0.55) + colSeed);
                float streakMask = smoothstep(0.0, 0.08, streakY) * (1.0 - smoothstep(0.08, 0.38, streakY));
                float colEdge = smoothstep(0.18, 0.5, fract(vEmissiveMapUv.x * 28.0)) * (1.0 - smoothstep(0.5, 0.82, fract(vEmissiveMapUv.x * 28.0)));
                float wetStreak = streakMask * colEdge * step(0.42, colSeed);
                totalEmissiveRadiance += vec3(0.10, 0.20, 0.26) * wetStreak * (0.35 + lit * 0.65);
            `);
    };
}

function createStreetMist(cellSize) {
    const size = 128;
    const shapeNoise = createTileableNoise(8, 720);
    const detailNoise = createTileableNoise(20, 430);
    const pixels = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = x / size;
            const v = y / size;
            pixels[y * size + x] = 255 * (shapeNoise(u, v) * 0.69 + detailNoise(u, v) * 0.31);
        }
    }
    const noiseMap = new THREE.DataTexture(pixels, size, size, THREE.RedFormat);
    noiseMap.wrapS = noiseMap.wrapT = THREE.RepeatWrapping;
    noiseMap.magFilter = THREE.LinearFilter;
    noiseMap.minFilter = THREE.LinearMipmapLinearFilter;
    noiseMap.generateMipmaps = true;
    noiseMap.needsUpdate = true;

    const layers = [];
    for (const height of [0.82, 1.62, 2.65]) {
        layers.push(new THREE.PlaneGeometry(320, 580).rotateX(-Math.PI * 0.5).translate(0, height, -224));
    }
    const material = new THREE.ShaderMaterial({
        uniforms: {
            ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
            time: { value: 0 },
            cellSize: { value: cellSize },
            noiseMap: { value: noiseMap },
        },
        fog: true,
        transparent: true,
        depthWrite: false,
        vertexShader: `
            varying vec3 worldPosition;
            #include <fog_pars_vertex>
            void main() {
                worldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
                vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
                gl_Position = projectionMatrix * mvPosition;
                #include <fog_vertex>
            }
        `,
        fragmentShader: `
            uniform float time;
            uniform float cellSize;
            uniform sampler2D noiseMap;
            varying vec3 worldPosition;
            #include <fog_pars_fragment>
            void main() {
                vec2 p = worldPosition.xz;
                vec2 curb = abs(mod(p + cellSize * 0.5, cellSize) - cellSize * 0.5);
                float street = min(curb.x, curb.y);
                float decayed = 1.0 - smoothstep(18.0, 27.0, street);
                vec2 wind = p * vec2(0.0135, 0.003875) + vec2(time * 0.00575, time * 0.003125);
                wind.x += worldPosition.y * 0.05125;
                float ribbon = smoothstep(0.23, 0.80, texture2D(noiseMap, wind).r);
                float grazing = smoothstep(16.0, 95.0, vFogDepth);
                float falloff = exp(-worldPosition.y * 0.62);
                float distanceFade = 1.0 - smoothstep(205.0, 445.0, vFogDepth);
                float sideFade = 1.0 - smoothstep(104.0, 159.0, abs(p.x));
                float along = curb.x < curb.y ? p.y : p.x;
                float vendorDistance = (mod(along, cellSize) - cellSize * 0.5) / 31.0;
                float vendor = exp(-vendorDistance * vendorDistance);
                float glow = vendor * smoothstep(7.0, 20.0, street);
                vec3 color = mix(vec3(0.043, 0.124, 0.146), vec3(0.33, 0.147, 0.058), glow);
                float opacity = decayed * ribbon * falloff * (0.075 + grazing * 0.22) * distanceFade * sideFade;
                gl_FragColor = vec4(color, opacity);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
                #include <fog_fragment>
            }
        `,
    });
    const mist = new THREE.Mesh(joinModelParts(layers), material);
    mist.frustumCulled = false;
    return mist;
}

function createCityPasses(renderer, camera, scene, roads, reflectionExtras) {
    const hdr = renderer.extensions.has("EXT_color_buffer_float");
    const type = hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const makeTarget = (depthBuffer) => new THREE.WebGLRenderTarget(1, 1, { type, depthBuffer });
    const sceneTarget = makeTarget(true);
    sceneTarget.depthTexture = new THREE.DepthTexture(1, 1);
    const mirrorTarget = makeTarget(true);
    const highlights = makeTarget(false);
    const blur = makeTarget(false);
    const wideBlur = makeTarget(false);
    const mirrorCamera = new THREE.PerspectiveCamera();
    const mirrorMatrix = new THREE.Matrix4();
    const clipPlane = new THREE.Plane();
    const clip = new THREE.Vector4();
    const corner = new THREE.Vector4();
    const aim = new THREE.Vector3();
    const drawingSize = new THREE.Vector2();
    const quadCamera = new THREE.Camera();
    const quadScene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    quad.frustumCulled = false;
    quadScene.add(quad);
    const vertexShader = `
        varying vec2 screenUv;
        void main() {
            screenUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
        }
    `;
    function screenPass(uniforms, fragmentShader) {
        return new THREE.ShaderMaterial({
            uniforms, vertexShader, fragmentShader, depthTest: false, depthWrite: false,
        });
    }
    const brightPass = screenPass({
        source: { value: sceneTarget.texture },
        pixel: { value: new THREE.Vector2() },
        threshold: { value: hdr ? 0.79 : 0.48 },
    }, `
        uniform sampler2D source;
        uniform vec2 pixel;
        uniform float threshold;
        varying vec2 screenUv;
        void main() {
            vec3 color = texture2D(source, screenUv + pixel * vec2(-0.5, 0.5)).rgb;
            color += texture2D(source, screenUv + pixel * vec2(0.5, 0.5)).rgb;
            color += texture2D(source, screenUv + pixel * vec2(0.5, -0.5)).rgb;
            color += texture2D(source, screenUv - pixel * 0.5).rgb;
            color *= 0.25;
            float peak = max(color.r, max(color.g, color.b));
            gl_FragColor = vec4(color * smoothstep(threshold * 0.55, threshold * 1.55, peak), 1.0);
        }
    `);
    const blurPass = screenPass({
        source: { value: null },
        stepUv: { value: new THREE.Vector2() },
    }, `
        uniform sampler2D source;
        uniform vec2 stepUv;
        varying vec2 screenUv;
        void main() {
            vec3 color = texture2D(source, screenUv).rgb * 0.227027;
            color += texture2D(source, screenUv + stepUv * 1.384615).rgb * 0.316216;
            color += texture2D(source, screenUv - stepUv * 1.384615).rgb * 0.316216;
            color += texture2D(source, screenUv + stepUv * 3.230769).rgb * 0.070270;
            color += texture2D(source, screenUv - stepUv * 3.230769).rgb * 0.070270;
            gl_FragColor = vec4(color, 1.0);
        }
    `);
    const composite = screenPass({
        source: { value: sceneTarget.texture },
        sceneDepth: { value: sceneTarget.depthTexture },
        halo: { value: highlights.texture },
        scatter: { value: wideBlur.texture },
        inverseProjection: { value: camera.projectionMatrixInverse },
        cameraWorld: { value: camera.matrixWorld },
        clipRange: { value: new THREE.Vector2(camera.near, camera.far) },
        hazeEnergy: { value: 0 },
    }, `
        uniform sampler2D source;
        uniform sampler2D sceneDepth;
        uniform sampler2D halo;
        uniform sampler2D scatter;
        uniform mat4 inverseProjection;
        uniform mat4 cameraWorld;
        uniform vec2 clipRange;
        uniform float hazeEnergy;
        varying vec2 screenUv;

        float grain(vec2 pixel) {
            return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
        }
        void main() {
            vec3 color = texture2D(source, screenUv).rgb;
            color += texture2D(halo, screenUv).rgb * 0.30;
            color += texture2D(scatter, screenUv).rgb * 0.47;
            // Scatter street and skyline light through the distance actually traversed by this ray.
            float z = texture2D(sceneDepth, screenUv).x;
            float distance = clipRange.x * clipRange.y / mix(clipRange.y, clipRange.x, z);
            vec3 ray = (cameraWorld * vec4((inverseProjection * vec4(screenUv * 2.0 - 1.0, 0.0, 1.0)).xyz, 0.0)).xyz;
            vec2 sky = ray.xy / -ray.z;
            vec2 banks = (sky - vec2(-0.014, 0.058)) * vec2(3.35, 6.60);
            float street = exp(-dot(banks, banks)) * smoothstep(18.0, 130.0, distance);
            vec2 crown = (sky - vec2(-0.025, 0.28)) * vec2(5.4, 4.4);
            float towers = exp(-dot(crown, crown)) * smoothstep(42.0, 172.0, distance);
            vec2 shaft = (sky - vec2(0.11, -0.01)) * vec2(5.8, 15.0);
            float spilled = exp(-dot(shaft, shaft)) * smoothstep(11.0, 48.0, distance);
            color += vec3(0.030, 0.146, 0.172) * street * (0.75 + hazeEnergy * 0.20);
            color += vec3(0.045, 0.065, 0.11) * towers;
            color += vec3(0.041, 0.038, 0.023) * spilled;
            vec2 edge = abs(screenUv * 2.0 - 1.0);
            color *= 1.0 - 0.30 * dot(edge * edge, vec2(0.62, 0.38));
            gl_FragColor = vec4(color, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            gl_FragColor.rgb += (grain(gl_FragCoord.xy) - 0.5) * 0.013;
        }
    `);

    function drawPass(target, material) {
        quad.material = material;
        renderer.setRenderTarget(target);
        renderer.render(quadScene, quadCamera);
    }

    function blurInto(source, target, x, y) {
        blurPass.uniforms.source.value = source.texture;
        blurPass.uniforms.stepUv.value.set(x / source.width, y / source.height);
        drawPass(target, blurPass);
    }

    function drawMirror() {
        // Reflect the eye and its basis across the asphalt and make y=0 the near clip plane.
        camera.getWorldDirection(aim);
        aim.y = -aim.y;
        mirrorCamera.position.copy(camera.position);
        mirrorCamera.position.y = -camera.position.y;
        aim.add(mirrorCamera.position);
        mirrorCamera.up.set(0, -1, 0);
        mirrorCamera.lookAt(aim);
        mirrorCamera.updateMatrixWorld();
        mirrorCamera.projectionMatrix.copy(camera.projectionMatrix);
        mirrorMatrix.multiplyMatrices(mirrorCamera.projectionMatrix, mirrorCamera.matrixWorldInverse);
        const projection = mirrorCamera.projectionMatrix.elements;
        clipPlane.normal.set(0, 1, 0);
        clipPlane.constant = -0.028;
        clipPlane.applyMatrix4(mirrorCamera.matrixWorldInverse);
        clip.set(clipPlane.normal.x, clipPlane.normal.y, clipPlane.normal.z, clipPlane.constant);
        corner.set(Math.sign(clip.x) / projection[0], Math.sign(clip.y) / projection[5],
            -1, (1 + projection[10]) / projection[14]);
        clip.multiplyScalar(2 / clip.dot(corner));
        projection[2] = clip.x;
        projection[6] = clip.y;
        projection[10] = clip.z + 1;
        projection[14] = clip.w;
        mirrorCamera.projectionMatrixInverse.copy(mirrorCamera.projectionMatrix).invert();

        for (let i = 0; i < roads.length; i++) roads[i].visible = false;
        for (let i = 0; i < reflectionExtras.length; i++) reflectionExtras[i].visible = false;
        renderer.setRenderTarget(mirrorTarget);
        renderer.render(scene, mirrorCamera);
        for (let i = 0; i < roads.length; i++) roads[i].visible = true;
        for (let i = 0; i < reflectionExtras.length; i++) reflectionExtras[i].visible = true;
    }

    return {
        mirror: { value: mirrorTarget.texture },
        mirrorMatrix: { value: mirrorMatrix },
        resize() {
            renderer.getDrawingBufferSize(drawingSize);
            const w = drawingSize.x;
            const h = drawingSize.y;
            sceneTarget.setSize(w, h);
            mirrorTarget.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
            highlights.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
            blur.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
            wideBlur.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2));
            brightPass.uniforms.pixel.value.set(1 / w, 1 / h);
        },
        render(hazeEnergy) {
            composite.uniforms.hazeEnergy.value = hazeEnergy;
            drawMirror();
            renderer.setRenderTarget(sceneTarget);
            renderer.render(scene, camera);
            drawPass(highlights, brightPass);
            blurInto(highlights, blur, 1.05, 0);
            blurInto(blur, highlights, 0, 1.05);
            blurInto(highlights, blur, 4.0, 0);
            blurInto(blur, wideBlur, 0, 4.0);
            drawPass(null, composite);
        },
        dispose() {
            sceneTarget.dispose();
            mirrorTarget.dispose();
            highlights.dispose();
            blur.dispose();
            wideBlur.dispose();
            brightPass.dispose();
            blurPass.dispose();
            composite.dispose();
            quad.geometry.dispose();
        },
    };
}

function createJunctionSignals(addBatch, capacity, steel, time, traffic) {
    const signalZ = 10.1;
    const poleX = -10.12;
    const armHeight = 8.1;
    const frame = [
        modelBox(0.78, 0.26, 0.78, poleX, 0.35, signalZ),
        modelBox(0.33, armHeight, 0.34, poleX, 4.34, signalZ),
        modelBox(12.55, 0.33, 0.35, -4.05, armHeight, signalZ),
        modelBox(12.5, 0.12, 0.13, -4.09, armHeight + 0.37, signalZ),
        modelBox(3.5, 0.16, 0.22, 0, 0, 0).rotateZ(0.64).translate(-8.65, 7.08, signalZ),
        modelBox(0.48, 0.70, 0.46, poleX, 1.17, signalZ),
    ];
    for (let x = -9; x <= 2; x += 2.6) {
        frame.push(modelBox(0.09, 0.36, 0.13, x, armHeight + 0.20, signalZ));
    }
    const lenses = [[], [], []];
    for (const x of [-2.57, 1.10]) {
        frame.push(modelBox(0.17, 0.54, 0.20, x, armHeight - 0.24, signalZ));
        frame.push(modelBox(0.91, 2.10, 0.42, x, 6.68, signalZ));
        for (let aspect = 0; aspect < lenses.length; aspect++) {
            const y = 7.32 - aspect * 0.64;
            frame.push(new THREE.CylinderGeometry(0.38, 0.36, 0.35, 10, 1, true)
                .rotateX(Math.PI * 0.5).translate(x, y, signalZ + 0.32));
            lenses[aspect].push(new THREE.SphereGeometry(0.300, 10, 6)
                .scale(1, 1, 0.26).translate(x, y, signalZ + 0.477));
        }
    }

    const railOuter = CROSSWALK_CENTER + CROSSWALK_HALF;
    const railInner = CROSSWALK_CENTER - CROSSWALK_HALF;
    const lights = [];
    const displays = [];
    for (let side = -1; side <= 1; side += 2) {
        const x = side * 9.43;
        const z = railOuter + 0.33;
        frame.push(modelBox(0.43, 0.17, 0.49, x, 0.30, z));
        frame.push(modelBox(0.16, 2.23, 0.16, x, 1.39, z));
        frame.push(modelBox(0.49, 0.45, 0.26, x, 2.45, z));
        lights.push(modelBox(0.36, 0.08, 0.02, x, 2.45, z + 0.14));
        lights.push(modelBox(0.10, 0.052, 3.27, side * 8.92, 0.20, CROSSWALK_CENTER));
        displays.push(new THREE.PlaneGeometry(2.65, 0.68)
            .rotateY(side * -0.21).translate(side * 7.72, 1.47, railOuter + 0.09));
    }
    // Segmented inlaid rails frame the paint without replacing its wet asphalt.
    for (let x = -8; x <= 8; x += 2) {
        lights.push(modelBox(1.66, 0.052, 0.067, x, 0.066, railOuter - 0.05));
        lights.push(modelBox(1.05, 0.047, 0.052, x, 0.066, railInner + 0.05));
    }

    const displayCanvas = document.createElement("canvas");
    displayCanvas.width = 256;
    displayCanvas.height = 128;
    const ctx = displayCanvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 37px monospace";
    ctx.fillText("WALK", 128, 32);
    ctx.fillText("WAIT", 128, 96);
    const glyphs = new THREE.CanvasTexture(displayCanvas);
    glyphs.minFilter = THREE.LinearFilter;

    function projectionMaterial(sign) {
        return new THREE.ShaderMaterial({
            uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), glyphs: { value: glyphs }, time },
            fog: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
            vertexShader: `
                varying vec2 field;
                varying vec3 ink;
                #include <fog_pars_vertex>
                void main() {
                    field = uv;
                    ink = instanceColor;
                    vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
                    gl_Position = projectionMatrix * mvPosition;
                    #include <fog_vertex>
                }
            `,
            fragmentShader: `
                uniform sampler2D glyphs;
                uniform float time;
                varying vec2 field;
                varying vec3 ink;
                #include <fog_pars_fragment>
                void main() {
                    float walk = step(ink.r, ink.g);
                    float scan = 0.61 + 0.39 * cos(field.y * 73.0 - time * 4.1);
                    scan = mix(scan, 0.69, smoothstep(0.017, 0.095, fwidth(field.y)));
                    float fade = smoothstep(0.0, 0.09, field.x) * (1.0 - smoothstep(0.91, 1.0, field.x));
                    ${sign ? `
                        vec2 face = vec2(gl_FrontFacing ? field.x : 1.0 - field.x, (field.y + walk) * 0.5);
                        float lettering = texture2D(glyphs, face).a;
                        float edge = 1.0 - smoothstep(0.019, 0.049, min(field.y, 1.0 - field.y));
                        float alpha = fade * (lettering * (0.55 + 0.37 * scan) + edge * 0.34 + scan * 0.105);
                    ` : `
                        float edge = 1.0 - smoothstep(0.025, 0.16, field.y);
                        float sweep = 0.72 + 0.28 * sin(field.x * 42.0 - time * 2.7);
                        float alpha = fade * sweep * (edge * 0.20 + scan * 0.18) * mix(1.0, 0.29, walk);
                    `}
                    gl_FragColor = vec4(ink, alpha);
                    #include <fog_fragment>
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }
            `,
        });
    }

    const emissive = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const chassis = addBatch(joinModelParts(frame), steel, capacity);
    const aspects = lenses.map(parts => addBatch(joinModelParts(parts), emissive, capacity, true));
    const rails = addBatch(joinModelParts(lights), emissive, capacity, true);
    const signs = addBatch(joinModelParts(displays), projectionMaterial(true), capacity, true);
    const barrier = addBatch(new THREE.PlaneGeometry(17.65, 0.77).translate(0, 0.54, railOuter - 0.06),
        projectionMaterial(false), capacity, true);
    const batches = [chassis, ...aspects, rails, signs, barrier];
    const lit = [new THREE.Color(3.75, 0.065, 0.115), new THREE.Color(3.3, 1.18, 0.09),
        new THREE.Color(0.08, 2.55, 0.84)];
    const dim = lit.map(color => color.clone().multiplyScalar(0.014));
    const walkColor = new THREE.Color(0.068, 1.34, 1.10);
    const waitColor = new THREE.Color(1.62, 0.15, 0.185);
    const originsX = new Int32Array(capacity);
    const originsZ = new Int32Array(capacity);
    const states = new Int8Array(capacity);
    const transform = new THREE.Object3D();
    let count = 0;

    return {
        reset() { count = 0; },
        add(gx, gz) {
            transform.position.set(gx * CELL_SIZE, 0, gz * CELL_SIZE);
            for (let side = 0; side < 4; side++) {
                transform.rotation.y = side * Math.PI * 0.5;
                transform.updateMatrix();
                for (let i = 0; i < batches.length; i++) batches[i].setMatrixAt(count, transform.matrix);
                originsX[count] = gx;
                originsZ[count] = gz;
                states[count++] = -1;
            }
        },
        finish() {
            for (let i = 0; i < batches.length; i++) {
                batches[i].count = count;
                batches[i].instanceMatrix.needsUpdate = true;
            }
        },
        update(elapsed) {
            let changed = false;
            for (let i = 0; i < count; i++) {
                const gx = originsX[i];
                const gz = originsZ[i];
                const axis = i & 1;
                const aspect = vehicleSignal(signalTime(elapsed, gx, gz, axis));
                const walk = traffic.canWalk(elapsed, gx, gz, axis);
                const state = aspect + 3 * Number(walk);
                if (states[i] === state) continue;
                states[i] = state;
                changed = true;
                for (let j = 0; j < aspects.length; j++) aspects[j].setColorAt(i, aspect === j ? lit[j] : dim[j]);
                const ink = walk ? walkColor : waitColor;
                rails.setColorAt(i, ink);
                signs.setColorAt(i, ink);
                barrier.setColorAt(i, ink);
            }
            if (changed) {
                for (let i = 1; i < batches.length; i++) batches[i].instanceColor.needsUpdate = true;
            }
        },
    };
}

function createWetRoad(textures, mirror, mirrorMatrix, time, paving = false) {
    const material = new THREE.ShaderMaterial({
        uniforms: {
            ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
            asphalt: { value: textures.map },
            wetness: { value: textures.roughnessMap },
            aggregate: { value: textures.bumpMap },
            mirror,
            mirrorMatrix,
            time,
            repeat: { value: textures.map.repeat },
            paving: { value: paving ? 1 : 0 },
        },
        fog: true,
        vertexShader: `
            uniform mat4 mirrorMatrix;
            varying vec3 roadPosition;
            varying vec4 mirrorPosition;
            varying vec2 roadUv;
            #include <fog_pars_vertex>
            void main() {
                vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
                vec4 mvPosition = viewMatrix * world;
                gl_Position = projectionMatrix * mvPosition;
                roadPosition = world.xyz;
                mirrorPosition = mirrorMatrix * world;
                roadUv = uv;
                #include <fog_vertex>
            }
        `,
        fragmentShader: `
            uniform sampler2D asphalt;
            uniform sampler2D wetness;
            uniform sampler2D aggregate;
            uniform sampler2D mirror;
            uniform float time;
            uniform float paving;
            uniform vec2 repeat;
            varying vec3 roadPosition;
            varying vec4 mirrorPosition;
            varying vec2 roadUv;
            #include <fog_pars_fragment>

            vec2 marking(vec2 local) {
                vec2 aa = min(max(fwidth(local) * 0.65, vec2(0.018)), vec2(0.42));
                vec2 cell = abs(local);
                vec2 stripes = 1.0 - smoothstep(vec2(0.37) - aa, vec2(0.37) + aa, abs(mod(local + 0.71, 1.42) - 0.71));
                vec2 ends = 1.0 - smoothstep(vec2(${HALF_ROAD - 0.35}) - aa, vec2(${HALF_ROAD - 0.35}) + aa, cell);
                vec2 crossing = 1.0 - smoothstep(vec2(${CROSSWALK_HALF - 0.20}) - aa, vec2(${CROSSWALK_HALF - 0.20}) + aa,
                    abs(cell - ${CROSSWALK_CENTER}));
                vec2 stop = 1.0 - smoothstep(vec2(0.14) - aa, vec2(0.14) + aa, abs(cell - ${STOP_LINE}));
                float lane = step(0.0, local.x * local.y);
                vec2 stopLane = ends * smoothstep(vec2(0.22), vec2(0.42), cell);
                return vec2(dot(stripes * ends, crossing.yx), dot(stopLane * vec2(1.0 - lane, lane), stop.yx));
            }
            float hash(vec2 p) {
                vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                p3 += dot(p3, p3.yzx + 33.33);
                return fract((p3.x + p3.y) * p3.z);
            }
            void main() {
                vec2 tile = roadUv * repeat;
                vec3 stone = texture2D(asphalt, tile).rgb;
                float rough = texture2D(wetness, tile).r;
                vec2 p = roadPosition.xz;
                vec2 grainUv = p * vec2(0.63, 0.43);
                float grit = texture2D(aggregate, grainUv).r;
                float grain = texture2D(aggregate, p * vec2(0.19, 0.55)).r - 0.5;
                float broken = smoothstep(0.27, 0.73, texture2D(wetness, p * vec2(0.085, 0.17)).r);
                float skin = texture2D(wetness, p * vec2(0.40, 0.23) + 0.39).r;
                float puddle = 1.0 - smoothstep(0.19, 0.67, rough * 0.72 + skin * 0.38);
                float micro = clamp(abs(grit - 0.52) * 2.0, 0.0, 1.0);
                float disturbance = mix(0.039, 0.008, puddle);
                vec2 uv = mirrorPosition.xy / mirrorPosition.w * 0.5 + 0.5;
                uv += vec2(grain * 0.79, (grit - 0.5) * 0.42) * disturbance;
                uv += vec2(sin(p.y * 17.0 - time * 4.0), cos(p.x * 10.0 + time * 3.0)) * 0.00061;
                float rim = smoothstep(0.0, 0.035, min(uv.x, 1.0 - uv.x))
                    * smoothstep(0.0, 0.023, min(uv.y, 1.0 - uv.y));
                vec3 reflected = texture2D(mirror, clamp(uv, 0.002, 0.998)).rgb;
                reflected += texture2D(mirror, clamp(uv + vec2(0.0018, -0.003) * rough, 0.002, 0.998)).rgb;
                float angle = normalize(cameraPosition - roadPosition).y;
                float fresnel = 0.21 + 0.51 * pow(1.0 - angle, 3.0);
                float fragmentGloss = clamp(0.24 + puddle * 0.68 - broken * 0.16 - micro * 0.35, 0.04, 1.0);
                vec3 diffuse = stone * (0.63 + grit * 0.57 + paving * 0.38);
                vec2 local = mod(p + ${CELL_SIZE * 0.5}.0, ${CELL_SIZE}.0) - ${CELL_SIZE * 0.5}.0;
                vec2 marks = marking(local);
                float paint = max(marks.x, marks.y * 0.83) * mix(0.58, 0.84, smoothstep(0.32, 0.61, grit)) * (1.0 - paving);
                diffuse = mix(diffuse, vec3(0.205, 0.218, 0.205) * (0.64 + grit * 0.47), paint);
                fragmentGloss *= 1.0 - paint * 0.22;
                float sheet = dot(reflected, vec3(0.20, 0.34, 0.11)) * 0.061;
                diffuse += sheet * micro * vec3(0.81, 0.92, 1.0);
                float chip = step(0.986, hash(floor(p * 13.0))) * smoothstep(0.0, 0.22, angle);
                diffuse *= 1.0 - chip * 0.74;
                float spill = smoothstep(4.5, 10.5, abs(p.x));
                diffuse += paving * spill * vec3(0.007, 0.010, 0.012);
                gl_FragColor = vec4(diffuse + reflected * fresnel * fragmentGloss * rim * (1.0 - paving * 0.32), 1.0);
                #include <fog_fragment>
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `,
    });
    return material;
}

const SHOP_SIGNS = [
    { title: "OFF-WORLD", sub: "DEPARTURES  /  出発案内", ink: "#281b12", lamp: "#ffdc9f", shape: "marquee" },
    { title: "CASH", sub: "両替  •  24H", ink: "#241913", lamp: "#ffe5ba", shape: "marquee" },
    { title: "電気街", sub: "01", ink: "#d7fff0", lamp: "#21ffb6", shape: "tube" },
    { title: "ラーメン", sub: "麺", ink: "#fff7de", lamp: "#ff563f", shape: "lantern" },
    { title: "銀河電機", sub: "08", ink: "#d5fbff", lamp: "#37adff", shape: "tube" },
    { title: "茶館", sub: "TEA", ink: "#fff4df", lamp: "#ffd174", shape: "tube" },
    { title: "RETRO TEA", sub: "茶  /  24 HOURS", ink: "#eefaff", lamp: "#ff617a", shape: "capsule" },
    { title: "OPEN", sub: "営業中", ink: "#caffeb", lamp: "#43fcb5", shape: "capsule" },
    { title: "ATARI", sub: "アタリ  •  0207", ink: "#e2fbff", lamp: "#45deff", shape: "arcade" },
    { title: "NIGHT MARKET", sub: "夜市  //  24H", ink: "#ffecd2", lamp: "#ff684d", shape: "capsule" },
    { title: "ホテル", sub: "泊", ink: "#ffe5de", lamp: "#ff495b", shape: "tube" },
    { title: "地下鉄", sub: "METRO", ink: "#d0fff2", lamp: "#63ffe2", shape: "tube" },
    { title: "SYNTH", sub: "電波通り", ink: "#f1edff", lamp: "#9c96ff", shape: "capsule" },
    { title: "食堂", sub: "NOODLES", ink: "#381b14", lamp: "#ffc275", shape: "marquee" },
    { title: "新世界", sub: "09", ink: "#fff0db", lamp: "#ffac79", shape: "lantern" },
    { title: "TUNEAMP", sub: "FM  //  周波数", ink: "#d1fff9", lamp: "#48e6eb", shape: "arcade" },
];

function createSignAtlas() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1024;
    const ctx = canvas.getContext("2d");
    const rand = mulberry32(662);
    for (let i = 0; i < SHOP_SIGNS.length; i++) {
        const { title, sub, ink, lamp, shape } = SHOP_SIGNS[i];
        const vertical = shape === "tube" || shape === "lantern";
        const marquee = shape === "marquee";
        const accent = shape === "arcade";
        ctx.save();
        ctx.translate(i % 4 * 256, Math.floor(i / 4) * 256);
        const left = vertical ? 33 : 12;
        const top = vertical ? 12 : 46;
        const width = 256 - left * 2;
        const height = 256 - top * 2;
        ctx.beginPath();
        ctx.roundRect(left, top, width, height, marquee ? 7 : shape === "capsule" || vertical ? 45 : 12);
        const face = ctx.createLinearGradient(0, top, 0, top + height);
        face.addColorStop(0, marquee ? "#ded1b2" : "#111b23");
        face.addColorStop(1, marquee ? "#8d6744" : "#071417");
        ctx.fillStyle = face;
        ctx.fill();
        ctx.save();
        ctx.clip();
        for (let j = 0; j < 180; j++) {
            ctx.fillStyle = marquee ? "rgba(72,35,14,0.09)" : "rgba(102,164,177,0.11)";
            ctx.fillRect(rand() * 256, rand() * 256, 1 + rand() * 2, 1 + rand() * 19);
        }
        if (marquee || accent) {
            ctx.fillStyle = marquee ? "rgba(51,29,16,0.14)" : "rgba(36,173,199,0.16)";
            for (let j = 0; j < 256; j += 6) ctx.fillRect(9, j, 238, 1);
        }
        ctx.restore();
        ctx.strokeStyle = marquee ? "#523a27" : lamp;
        ctx.lineWidth = marquee ? 8 : 9;
        ctx.shadowColor = lamp;
        ctx.shadowBlur = marquee ? 0 : 18;
        ctx.stroke();
        if (!marquee) {
            ctx.lineWidth = 2.4;
            ctx.strokeStyle = ink;
            ctx.stroke();
        }
        ctx.fillStyle = ink;
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        if (vertical) {
            const spacing = 165 / title.length;
            ctx.font = "900 48px 'Noto Sans CJK JP', sans-serif";
            for (let j = 0; j < title.length; j++) {
                const cy = 24 + (j + 0.5) * spacing;
                if (shape === "lantern") {
                    ctx.fillStyle = lamp;
                    ctx.beginPath();
                    ctx.ellipse(128, cy, 62, spacing * 0.46, 0, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = ink;
                }
                ctx.fillText(title[j], 128, cy, 130);
            }
        } else {
            ctx.font = accent ? "900 66px 'Arial Black', sans-serif"
                : marquee ? "900 65px 'Liberation Sans Narrow', sans-serif" : "bold italic 54px sans-serif";
            if (i === 0) {
                ctx.lineWidth = 5;
                ctx.strokeStyle = ink;
                ctx.beginPath();
                ctx.ellipse(44, 117, 19, 35, -0.24, 0, Math.PI * 2);
                ctx.stroke();
                ctx.beginPath();
                ctx.ellipse(44, 117, 24, 12, -0.66, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.fillText(title, i === 0 ? 147 : 128, 112, i === 0 ? 174 : 216);
        }
        ctx.shadowBlur = 2;
        ctx.font = "bold 22px 'Noto Sans CJK JP', monospace";
        ctx.fillText(sub, 128, vertical ? 205 : 164, 205);
        ctx.restore();
    }
    const atlas = new THREE.CanvasTexture(canvas);
    atlas.colorSpace = THREE.SRGBColorSpace;
    atlas.anisotropy = 4;
    return atlas;
}

function mapSignFace(sign, id) {
    const uv = sign.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, (id % 4 + 0.012 + uv.getX(i) * 0.976) * 0.25,
            (3 - Math.floor(id / 4) + 0.012 + uv.getY(i) * 0.976) * 0.25);
    }
    return sign;
}

function signFace(id, w, h) {
    return mapSignFace(new THREE.PlaneGeometry(w, h), id);
}

// Extrude a quarter-circle canopy from the fascia into the arcade soffit.
function canopyShell(width, y, z, thickness = 0) {
    const segments = 24;
    const positions = [];
    const uv = [];
    const indices = [];
    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const theta = t * Math.PI * 0.52;
        const height = y - Math.sin(theta) * (1.60 + thickness);
        const depth = z + Math.cos(theta) * (2.20 + thickness);
        positions.push(-width * 0.5, height, depth, width * 0.5, height, depth);
        uv.push(0, t, 1, t);
        const a = i * 2;
        if (i < segments) indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

function createFacadeGrime() {
    const size = 256;
    const rand = mulberry32(6967);
    const cloud = createTileableNoise(8, 119);
    const runoff = createTileableNoise(34, 692);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = x / size;
            const v = y / size;
            const mottling = cloud(u, v) * 39 + runoff(u, v * 0.15) * 70;
            const chip = rand() < 0.037 ? 35 : 0;
            const value = 107 + mottling + rand() * 28 + chip;
            const i = (y * size + x) * 4;
            image.data[i] = value + 4;
            image.data[i + 1] = value;
            image.data[i + 2] = value - 7;
            image.data[i + 3] = 255;
        }
    }
    ctx.putImageData(image, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
}

function createFacadeBatches(addBatch, capacity, bands) {
    const variants = [
        { canopy: 0xffdbaa, marquee: 0, high: 4, low: 7, far: 10, height: 30, slant: 0.23 },
        { canopy: 0x4df5d6, marquee: 1, high: 2, low: 8, far: 5, height: 33, slant: 0.34 },
        { canopy: 0xffe9c2, marquee: 13, high: 3, low: 9, far: 11, height: 27, slant: 0.15 },
        { canopy: 0x72c8ff, marquee: 8, high: 11, low: 7, far: 14, height: 36, slant: 0.27 },
        { canopy: 0xffd0a5, marquee: 1, high: 10, low: 6, far: 4, height: 28, slant: 0.38 },
        { canopy: 0x69ffca, marquee: 15, high: 5, low: 12, far: 2, height: 25, slant: 0.25 },
    ];
    const grime = createFacadeGrime();
    const signMat = new THREE.MeshBasicMaterial({ map: createSignAtlas(), alphaTest: 0.52,
        color: new THREE.Color(2.50, 2.15, 1.95) });
    const concrete = new THREE.MeshStandardMaterial({ map: grime, color: 0x9e9a89,
        roughness: 0.82, metalness: 0.01 });
    const steel = new THREE.MeshStandardMaterial({ map: grime, color: 0x37464b,
        roughness: 0.52, metalness: 0.35 });
    const neon = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const pinMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.75, 0.22, 0.025) });
    const shopLight = new THREE.Color();

    function lightArcade(material, steelwork) {
        material.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader
                .replace("#include <common>", `
                    #include <common>
                    varying vec3 bayPosition;
                    varying vec3 shopColor;
                `)
                .replace("#include <begin_vertex>", `
                    #include <begin_vertex>
                    bayPosition = position;
                    shopColor = instanceColor;
                `);
            // Use instance colors as the local overhead light, with a neutral albedo.
            shader.fragmentShader = shader.fragmentShader
                .replace("#include <common>", `
                    #include <common>
                    varying vec3 bayPosition;
                    varying vec3 shopColor;
                `)
                .replace("#include <color_fragment>", "")
                .replace("#include <opaque_fragment>", `
                    float foot = 1.0 - smoothstep(0.0, 1.7, bayPosition.y);
                    float lamp = exp(-abs(bayPosition.y - 5.15) * 0.39)
                        * (0.45 + 0.55 * smoothstep(-1.0, 1.7, bayPosition.z));
                    float overhead = exp(-abs(bayPosition.y - 13.4) * 0.133) * 0.20;
                    float upward = 0.34 + 0.66 * max(0.0, abs(normal.x));
                    float warmSpot = 0.30 + 0.70 * smoothstep(-0.20, 0.7, cos(bayPosition.x * 0.85));
                    outgoingLight *= 1.0 - foot * 0.51;
                    outgoingLight += diffuseColor.rgb * shopColor * (lamp * upward * warmSpot * ${steelwork ? "0.78" : "1.30"} + overhead) * (1.0 - foot * 0.48);
                    #include <opaque_fragment>
                `);
        };
        material.customProgramCacheKey = () => steelwork ? "lit-steel" : "lit-concrete";
    }
    lightArcade(concrete, false);
    lightArcade(steel, true);
    neon.onBeforeCompile = (shader) => {
        shader.uniforms.windowBands = bands;
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", "#include <common>\nvarying vec2 stripUv;")
            .replace("#include <uv_vertex>", "#include <uv_vertex>\nstripUv = uv;");
        shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform vec3 windowBands;\nvarying vec2 stripUv;")
            .replace("#include <opaque_fragment>", `
                float wave = abs(fract(stripUv.y * 23.0) - 0.5);
                float filament = 1.0 - smoothstep(0.18, 0.32 + min(0.17, fwidth(stripUv.y) * 9.0), wave);
                float casing = smoothstep(0.01, 0.04, min(stripUv.x, 1.0 - stripUv.x));
                float voltage = dot(windowBands, vec3(0.22, 0.09, 0.06));
                outgoingLight *= (0.055 + filament * 2.15) * casing * (1.0 + voltage);
                #include <opaque_fragment>
            `);
    };

    function buildBay(design, style) {
        const concreteParts = [];
        const steelParts = [];
        const lights = [];
        const signs = [];
        const pins = [];
        const rand = mulberry32(473 + style * 143);
        const h = design.height;
        const box = (parts, w, height, d, x, y, z) => parts.push(modelBox(w, height, d, x, y, z));
        box(concreteParts, 17.92, h, 8.0, 0, h * 0.5, -5.3);
        box(steelParts, 17.9, 4.65, 0.44, 0, 2.57, -1.06);
        box(concreteParts, 18, 0.56, 3.4, 0, 6.65, 0.04);
        box(concreteParts, 18, 0.82, 2.45, 0, h - 0.93, -0.3);
        box(steelParts, 17.95, 0.48, 2.88, 0, 7.19, 0.26);
        box(steelParts, 17.95, 0.16, 0.42, 0, 7.52, 1.67);
        const canopyY = 6.46;
        for (const x of [-5.70, 5.70]) lights.push(canopyShell(5.78, canopyY, 0.5).translate(x, 0, 0));
        for (const x of [-8.74, -2.78, 2.78, 8.74]) {
            steelParts.push(canopyShell(0.34, canopyY + 0.09, 0.5, 0.15).translate(x, 0, 0));
            box(steelParts, 0.29, 0.48, 2.75, x, 6.54, 1.25);
        }
        const fascia = canopyShell(5.70, canopyY + 0.025, 0.52, 0.025);
        const fasciaUv = fascia.attributes.uv;
        for (let i = 0; i < fasciaUv.count; i++) {
            fasciaUv.setXY(i, 0.062 + fasciaUv.getX(i) * 0.876, 0.23 + (1 - fasciaUv.getY(i)) * 0.54);
        }
        signs.push(mapSignFace(fascia, design.marquee));
        for (const x of [-8.42, -2.76, 2.76, 8.42]) {
            box(concreteParts, 0.57, 4.82, 0.68, x, 2.40, 1.05);
            box(concreteParts, 0.93, 0.48, 1.03, x, 0.29, 1.05);
            box(concreteParts, 0.83, 0.36, 0.96, x, 4.57, 1.08);
            for (let rib = -2; rib <= 2; rib++) box(concreteParts, 0.062, 3.96, 0.13, x + rib * 0.116, 2.48, 1.41);
            // Concentric bent ribs give the arcade a heavy, recessed arch over each entrance.
            for (let j = 0; j < 3; j++) {
                if (x === -2.76) continue;
                const archX = x === 2.76 ? 0 : Math.sign(x) * 5.61;
                concreteParts.push(new THREE.TorusGeometry(2.35 - j * 0.20, 0.079, 4, 12, Math.PI)
                    .scale(1, 0.56, 1).translate(archX, 3.51, 0.26 - j * 0.12));
            }
        }
        for (const x of [-5.62, 0, 5.62]) {
            box(steelParts, 4.83, 3.07, 0.18, x, 1.93, -0.76);
            box(concreteParts, 4.74, 0.16, 0.65, x, 0.18, -0.55);
            box(concreteParts, 4.70, 0.22, 0.77, x, 3.55, -0.57);
            for (const mullion of [-1.68, 0, 1.68]) box(steelParts, 0.11, 3.19, 0.22, x + mullion, 1.91, -0.50);
            box(pins, 0.11, 0.13, 0.09, x + 1.46, 2.0, -0.58);
            box(concreteParts, 0.20, 3.02, 0.20, x + 2.29, 1.84, -0.39);
            box(concreteParts, 0.20, 3.02, 0.20, x - 2.29, 1.84, -0.39);
            if (x !== 0 || style === 0) {
                const shop = style === 0 && x === 0 ? 13 : style % 2 ? 1 : 7;
                signs.push(signFace(shop, 3.6, 1.22).translate(x, 3.27, -0.60));
            }
        }
        for (let y = 9.4; y < h - 2; y += 4.25) {
            box(steelParts, 17.92, 0.24, 1.08, 0, y, -0.17);
            box(concreteParts, 17.83, 0.17, 0.46, 0, y + 0.27, -0.75);
            for (let x = -7; x < 8; x += 2.34) {
                const depth = 0.25 + rand() * 0.28;
                box(steelParts, 1.91, 1.70 + rand() * 0.40, depth, x, y + 1.28, -1.08);
                box(steelParts, 0.12, 2.35, 0.22, x - 0.96, y + 1.12, -0.68);
                if (rand() < 0.37) {
                    for (let j = 0; j < 4; j++) box(concreteParts, 1.62, 0.055, 0.10, x, y + 1.25 + j * 0.14, -0.69);
                } else if (rand() < 0.45) {
                    box(concreteParts, 0.53, 1.45, 0.57, x + 0.45, y + 1.38, -0.82);
                    box(steelParts, 0.74, 0.67, 0.73, x - 0.31, y + 1.0, -0.60);
                    for (let j = 0; j < 3; j++) box(concreteParts, 0.57, 0.065, 0.10, x - 0.31, y + 0.8 + j * 0.16, -0.20);
                }
                if (rand() < 0.21) box(pins, 0.42, 0.07, 0.065, x, y + 0.35, -0.77);
            }
        }
        for (const x of [-7.68, -7.24, 7.56, 7.94]) {
            const r = 0.13 + rand() * 0.2;
            const base = 6.85;
            const top = h - 1.8 - rand() * 3.9;
            steelParts.push(new THREE.CylinderGeometry(r, r, top - base, 7)
                .translate(x, (base + top) * 0.5, 0.13));
            for (let y = base + 1.3; y < top; y += 3.6) {
                steelParts.push(new THREE.CylinderGeometry(r + 0.038, r + 0.038, 0.16, 7).translate(x, y, 0.13));
            }
            steelParts.push(new THREE.TorusGeometry(0.56, r, 6, 8, Math.PI * 0.5)
                .translate(x - 0.56, top, 0.13));
        }
        for (const y of [8.02, 8.54, 16.3]) {
            steelParts.push(new THREE.CylinderGeometry(0.12, 0.12, 17.92, 6)
                .rotateZ(Math.PI * 0.5).translate(0, y, 0.46));
        }
        for (const x of [-6.54, 1.76]) {
            steelParts.push(new THREE.CylinderGeometry(0.23, 0.23, 4.3, 6)
                .rotateZ(Math.PI * 0.5).translate(x + 1.4, 13.66, 0.36));
            steelParts.push(new THREE.TorusGeometry(0.58, 0.23, 6, 8, Math.PI * 0.5)
                .rotateZ(Math.PI).translate(x - 0.75, 14.24, 0.36));
            steelParts.push(new THREE.CylinderGeometry(0.23, 0.23, 3.70, 6)
                .translate(x - 1.33, 16.10, 0.36));
        }
        for (const x of [-8.1, 8.1]) {
            box(steelParts, 0.26, 0.58, 1.53, x, 11.09, 0.82);
            box(steelParts, 0.17, 3.58, 0.28, x, 11.7, 1.58);
        }
        box(steelParts, 16.8, 0.17, 1.63, 0, 11.21, 0.53);
        box(steelParts, 16.8, 0.10, 0.10, 0, 12.24, 1.34);
        for (let x = -8; x <= 8; x += 1.6) box(steelParts, 0.065, 1.04, 0.08, x, 11.72, 1.34);

        function hangSign(id, w, height, x, y, reach, angle) {
            const signSide = signFace(id, w, height).rotateY(angle).translate(x, y, reach);
            const reverse = signFace(id, w, height).rotateY(Math.PI + angle).translate(x - 0.06, y, reach - 0.08);
            signs.push(signSide, reverse);
            box(steelParts, 0.13, 0.17, reach + 1.1, x, y - height * 0.28, (reach - 0.7) * 0.5);
            box(steelParts, 0.13, 0.17, reach + 1.1, x, y + height * 0.25, (reach - 0.7) * 0.5);
        }
        hangSign(design.high, 2.68, 7.35, -3.86, 14.1 + style * 0.35, 3.16, -0.94 - design.slant);
        hangSign(design.low, 5.96, 3.20, 4.78, 9.60 + style % 2 * 2.2, 3.55, -0.34 - design.slant);
        hangSign(design.far, 2.42, 6.1, 5.85, 21.1 + style % 3 * 1.34, 2.06, -1.10);
        signs.push(signFace(style % 2 ? 5 : 7, 1.46, 1.76).translate(-4.54, 2.39, -0.61));
        return [concreteParts, steelParts, lights, signs, pins];
    }

    const materials = [concrete, steel, neon, signMat, pinMat];
    const batches = variants.map((design, index) => {
        const partSets = buildBay(design, index);
        return partSets.map((parts, i) => addBatch(joinModelParts(parts), materials[i], capacity, i < 3));
    });
    const counts = new Uint16Array(variants.length);

    const cableParts = [];
    for (let i = 0; i < 5; i++) {
        const curve = new THREE.QuadraticBezierCurve3(
            new THREE.Vector3(-13.1, 14.6 + i * 0.37, i * 0.56),
            new THREE.Vector3(-0.8, 8.5 - i * 0.48, -4.8 + i * 0.48),
            new THREE.Vector3(13.2, 13.1 + i * 0.41, -1.5 + i * 0.78),
        );
        cableParts.push(new THREE.TubeGeometry(curve, 24, i === 3 ? 0.043 : 0.026, 4));
    }
    const cables = addBatch(joinModelParts(cableParts),
        new THREE.MeshStandardMaterial({ color: 0x192324, roughness: 0.76 }), capacity);
    let cableCount = 0;

    return {
        reset() {
            counts.fill(0);
            cableCount = 0;
        },
        add(style, side, matrix) {
            const bay = batches[style];
            const index = counts[style]++;
            shopLight.setHex(variants[style].canopy);
            for (let i = 0; i < bay.length; i++) {
                bay[i].setMatrixAt(index, matrix);
                if (i === 2 && side < 0) shopLight.multiplyScalar(0.30);
                if (i < 3) bay[i].setColorAt(index, shopLight);
            }
        },
        addCables(matrix) {
            cables.setMatrixAt(cableCount++, matrix);
        },
        finish() {
            for (let j = 0; j < batches.length; j++) {
                for (let i = 0; i < materials.length; i++) {
                    const mesh = batches[j][i];
                    mesh.count = counts[j];
                    mesh.instanceMatrix.needsUpdate = true;
                    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
                }
            }
            cables.count = cableCount;
            cables.instanceMatrix.needsUpdate = true;
        },
        update(bass, mid, treble) {
            const energy = bass * 0.14 + mid * 0.19 + treble * 0.08;
            signMat.color.setRGB(2.50 + energy, 2.15 + energy, 1.95 + energy);
        },
    };
}

function createSteamMaterial(time) {
    const size = 128;
    const pixels = new Uint8Array(size * size);
    const rolls = createTileableNoise(13, 1513);
    const wisps = createTileableNoise(34, 553);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = x / size;
            const v = y / size;
            pixels[y * size + x] = 255 * (rolls(u, v) * 0.67 + wisps(u, v) * 0.33);
        }
    }
    const noise = new THREE.DataTexture(pixels, size, size, THREE.RedFormat);
    noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
    noise.magFilter = THREE.LinearFilter;
    noise.minFilter = THREE.LinearMipmapLinearFilter;
    noise.generateMipmaps = noise.needsUpdate = true;
    return new THREE.ShaderMaterial({
        uniforms: { time, densityMap: { value: noise }, ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog) },
        fog: true,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        vertexShader: `
            varying vec2 plume;
            varying vec3 backlight;
            varying vec2 seed;
            #include <fog_pars_vertex>
            void main() {
                plume = uv;
                backlight = instanceColor;
                seed = instanceMatrix[3].xz * 0.162;
                vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
                gl_Position = projectionMatrix * mvPosition;
                #include <fog_vertex>
            }
        `,
        fragmentShader: `
            uniform float time;
            uniform sampler2D densityMap;
            varying vec2 plume;
            varying vec3 backlight;
            varying vec2 seed;
            #include <fog_pars_fragment>
            void main() {
                float height = plume.y;
                float sway = sin(height * 8.2 + time * 1.28 + seed.y) * 0.06 * height;
                float curl = sin(height * 17.0 - time * 1.36 + seed.x) * 0.066 * height;
                vec2 flow = vec2(plume.x + sway + curl, height);
                float noise = texture2D(densityMap, flow * vec2(0.57, 0.31) + seed - vec2(time * 0.021, time * 0.095)).r;
                float small = texture2D(densityMap, flow * vec2(1.22, 0.46) - seed + vec2(time * 0.043, -time * 0.171)).r;
                float radius = 0.065 + height * 0.39;
                float profile = 1.0 - smoothstep(radius * 0.22, radius, abs(flow.x - 0.50 - height * 0.10));
                float rolls = smoothstep(0.31, 0.71, noise * 0.65 + small * 0.35);
                float density = profile * rolls * smoothstep(0.015, 0.19, height)
                    * (1.0 - smoothstep(0.55, 1.0, height)) * (1.0 - smoothstep(70.0, 210.0, vFogDepth));
                vec3 color = backlight * (0.44 + 0.39 * small + 0.36 * (1.0 - height));
                gl_FragColor = vec4(color, density * 0.58);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `,
    });
}

function createCurbProps(addBatch, capacity) {
    const post = [];
    const glow = [];
    const debris = [];
    const markings = [];
    const rand = mulberry32(495);
    post.push(new THREE.CylinderGeometry(0.25, 0.32, 0.22, 8).translate(0, 0.11, 0));
    post.push(modelBox(0.24, 1.42, 0.24, 0, 0.84, 0));
    post.push(modelBox(0.46, 0.50, 0.32, 0, 1.64, 0));
    post.push(modelBox(0.53, 0.09, 0.42, 0, 1.92, 0.018));
    glow.push(new THREE.CylinderGeometry(0.112, 0.112, 0.06, 12).rotateX(Math.PI * 0.5).translate(0, 1.69, 0.178));
    glow.push(modelBox(0.26, 0.043, 0.041, 0, 1.43, 0.172));
    const barrier = createHull([[-0.35, 1.10, 0.0, 0.44], [-0.19, 1.07, 0.0, 0.84],
        [0.11, 1.07, 0.0, 0.84], [0.38, 1.10, 0.0, 0.42]]).translate(1.85, 0, -0.32);
    post.push(barrier);
    for (let j = 0; j < 4; j++) {
        markings.push(modelBox(0.13, 0.35, 0.022, 0, 0, 0)
            .rotateZ(-0.46).translate(1.22 + j * 0.38, 0.22, 0.07));
    }
    const grate = modelBox(0.44, 0.028, 0.8, 0, -0.173, 1.77);
    post.push(grate);
    for (let j = 0; j < 7; j++) {
        debris.push(modelBox(0.28, 0.024, 0.025, 0, -0.15, 1.48 + j * 0.091));
    }
    for (let j = 0; j < 11; j++) {
        debris.push(modelBox(0.08 + rand() * 0.22, 0.018 + rand() * 0.06, 0.06 + rand() * 0.24,
            (rand() - 0.5) * 5.8, 0.021, (rand() - 0.5) * 1.28));
    }
    return [
        addBatch(joinModelParts(post), new THREE.MeshStandardMaterial({ color: 0x272d2f, roughness: 0.64 }), capacity),
        addBatch(joinModelParts(glow), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.3, 0.30, 0.044) }), capacity),
        addBatch(joinModelParts(markings), new THREE.MeshStandardMaterial({ color: 0xc18120,
            emissive: 0x9a5109, emissiveIntensity: 0.14, roughness: 0.86 }), capacity),
        addBatch(joinModelParts(debris), new THREE.MeshStandardMaterial({ color: 0x1a2021, roughness: 0.90 }), capacity),
    ];
}

function initCity() {
    const canvas = document.getElementById("city-canvas");
    if (!canvas) return;
    if (REDUCED_MOTION.matches) {
        REDUCED_MOTION.addEventListener("change", initCity, { once: true });
        return;
    }

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: false,
            powerPreference: "high-performance",
            alpha: false,
        });
    } catch {
        return;
    }

    if (!renderer.getContext()) return;

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.13;

    const FOG_DENSITY = 0.0084;
    const FOG_AUDIO_RANGE = 0.00065;
    const FOG_EXTINCTION = Math.sqrt(-Math.log(0.001)) / (FOG_DENSITY - FOG_AUDIO_RANGE);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(HORIZON_COLOR);
    scene.fog = new THREE.FogExp2(HORIZON_COLOR, FOG_DENSITY);

    const camera = new THREE.PerspectiveCamera(
        55,
        window.innerWidth / Math.max(window.innerHeight, 1),
        0.28,
        640,
    );

    // Lighting
    const ambient = new THREE.AmbientLight(0x526574, 0.68);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0x7094a8, 0x493824, 0.75);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xaed9e2, 1.08);
    keyLight.position.set(-70, 160, 40);
    scene.add(keyLight);

    const streetBounce = new THREE.DirectionalLight(0xffd9a4, 0.43);
    streetBounce.position.set(40, 26, -110);
    scene.add(streetBounce);

    // 360-degree smoggy horizon sky dome (follows camera XZ)
    const skyDome = new THREE.Mesh(
        new THREE.SphereGeometry(600, 24, 16),
        new THREE.MeshBasicMaterial({
            map: createSkyDomeTexture(),
            side: THREE.BackSide,
            fog: false,
            depthWrite: false,
            toneMapped: false,
        }),
    );
    scene.add(skyDome);

    // --- Infinite 2D Grid Parameters ---
    const BLOCK_SPAN = CELL_SIZE - ROAD_W; // Includes sidewalks on both sides.
    const GRID_SIDE_RADIUS = 2;
    // The north edge is at least 648 units ahead, beyond both the weakest fog and the far plane.
    const GRID_FORWARD = 5;
    const GRID_BEHIND = 1;
    const CELL_COUNT = (GRID_SIDE_RADIUS * 2 + 1) * (GRID_FORWARD + GRID_BEHIND + 1);
    const streetMist = createStreetMist(CELL_SIZE);
    scene.add(streetMist);

    const rand = mulberry32(2049);
    const tmpColor = new THREE.Color();

    function addDynamicBatch(geometry, material, count, colored = false) {
        const mesh = new THREE.InstancedMesh(geometry, material, count);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        if (colored) {
            mesh.setColorAt(0, tmpColor.setHex(0xffffff));
            mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        }
        scene.add(mesh);
        return mesh;
    }

    // --- 1. Realistic Wet Asphalt Streets, 4-Way Intersections & Sidewalks ---
    const roads = [];
    const reflectionExtras = [];
    const passes = createCityPasses(renderer, camera, scene, roads, reflectionExtras);
    const weatherTime = { value: 0 };
    const asphalt = createStraightRoadTextures();
    const straightRoadMat = createWetRoad(asphalt, passes.mirror, passes.mirrorMatrix, weatherTime);
    const interMat = createWetRoad(createIntersectionTextures(), passes.mirror, passes.mirrorMatrix, weatherTime);
    const sidewalkTex = createSidewalkTextures();
    const sidewalkMat = new THREE.MeshStandardMaterial({
        color: 0xc8d4dc,
        map: sidewalkTex.map,
        roughness: 0.92,
        roughnessMap: sidewalkTex.roughnessMap,
        metalness: 0.22,
    });

    const roadSegGeo = new THREE.PlaneGeometry(ROAD_W, BLOCK_SPAN);
    roadSegGeo.rotateX(-Math.PI / 2);
    const interGeo = new THREE.PlaneGeometry(ROAD_W, ROAD_W);
    interGeo.rotateX(-Math.PI / 2);
    const blockPlinthGeo = new THREE.BoxGeometry(BLOCK_SPAN, SIDEWALK_HEIGHT, BLOCK_SPAN);

    const roadNS = new THREE.InstancedMesh(roadSegGeo, straightRoadMat, CELL_COUNT);
    const roadEW = new THREE.InstancedMesh(roadSegGeo, straightRoadMat, CELL_COUNT);
    const intersections = new THREE.InstancedMesh(interGeo, interMat, CELL_COUNT);
    const sidewalkBlocks = new THREE.InstancedMesh(blockPlinthGeo, sidewalkMat, CELL_COUNT);
    scene.add(roadNS, roadEW, intersections, sidewalkBlocks);
    roads.push(roadNS, roadEW, intersections);
    const pavingTex = createSidewalkTextures();
    for (const tex of [pavingTex.map, pavingTex.roughnessMap]) tex.repeat.set(1, 4);
    const pavingMat = createWetRoad({ ...pavingTex, bumpMap: asphalt.bumpMap },
        passes.mirror, passes.mirrorMatrix, weatherTime, true);
    const pavement = addDynamicBatch(new THREE.PlaneGeometry(4.55, BLOCK_SPAN).rotateX(-Math.PI * 0.5),
        pavingMat, (GRID_FORWARD + GRID_BEHIND + 1) * 2);
    roads.push(pavement);

    const darkMetalMat = new THREE.MeshStandardMaterial({
        color: 0x131d23,
        roughness: 0.42,
        metalness: 0.72,
    });
    const bldgTexWarm = createBuildingTextures(101, 0.61);
    const bldgTexCool = createBuildingTextures(202, 0.20);

    const bldgMatWarm = new THREE.MeshStandardMaterial({
        color: 0x223036,
        map: bldgTexWarm.map,
        emissive: 0xffffff,
        emissiveMap: bldgTexWarm.emissiveMap,
        emissiveIntensity: 0.92,
        roughness: 0.9,
        roughnessMap: bldgTexWarm.roughnessMap,
        metalness: 0.38,
    });
    const bldgMatCool = new THREE.MeshStandardMaterial({
        color: 0x1c2a32,
        map: bldgTexCool.map,
        emissive: 0xffffff,
        emissiveMap: bldgTexCool.emissiveMap,
        emissiveIntensity: 0.88,
        roughness: 0.88,
        roughnessMap: bldgTexCool.roughnessMap,
        metalness: 0.42,
    });

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const warmPerCell = 3;
    const coolPerCell = 3;
    const warmBuildings = new THREE.InstancedMesh(boxGeo, bldgMatWarm, CELL_COUNT * warmPerCell);
    const coolBuildings = new THREE.InstancedMesh(boxGeo, bldgMatCool, CELL_COUNT * coolPerCell);
    scene.add(warmBuildings, coolBuildings);

    const pyramidGeo = new THREE.CylinderGeometry(0.38, 1.0, 1, 4);
    pyramidGeo.rotateY(Math.PI / 4);
    const pyramidMat = new THREE.MeshStandardMaterial({
        color: 0x1a262c,
        map: bldgTexWarm.map,
        emissive: 0xffd0a0,
        emissiveMap: bldgTexWarm.emissiveMap,
        emissiveIntensity: 0.85,
        roughness: 0.72,
        roughnessMap: bldgTexWarm.roughnessMap,
        metalness: 0.45,
    });
    const pyramids = new THREE.InstancedMesh(pyramidGeo, pyramidMat, CELL_COUNT);
    scene.add(pyramids);
    const windowBands = { value: new THREE.Vector3() };
    reactBuildingWindows(bldgMatWarm, windowBands, weatherTime);
    reactBuildingWindows(bldgMatCool, windowBands, weatherTime);
    reactBuildingWindows(pyramidMat, windowBands, weatherTime);

    const highRises = addDynamicBatch(joinModelParts([
        modelBox(18, 81, 22, 0, 40.5, 0),
        modelBox(13.5, 26, 17, -2.3, 93.5, 0.70),
        modelBox(6.0, 14, 8.1, -3.76, 113.5, 0.25),
    ]), bldgMatCool, (GRID_FORWARD + GRID_BEHIND + 1) * 2);
    const deckParts = [
        modelBox(29.3, 0.44, 4.3, 0, 30.55, 0),
        modelBox(29.3, 0.29, 0.35, 0, 33, 2.07),
        modelBox(29.3, 0.29, 0.35, 0, 33, -2.07),
    ];
    const deckLamps = [];
    for (let x = -13; x < 14; x += 3.25) {
        deckParts.push(modelBox(0.28, 2.53, 0.28, x, 31.79, 2.07));
        deckParts.push(modelBox(0.28, 2.53, 0.28, x, 31.79, -2.07));
        deckParts.push(modelBox(0.17, 3.55, 0.18, 0, 0, 0).rotateZ(-Math.PI * 0.30)
            .translate(x + 1.53, 31.74, 2.04));
        deckParts.push(modelBox(0.18, 0.29, 4.6, x, 30.24, 0));
        deckLamps.push(modelBox(0.72, 0.062, 0.12, x, 30.05, 1.1));
    }
    const aerialDeck = addDynamicBatch(joinModelParts(deckParts),
        new THREE.MeshStandardMaterial({ color: 0x30434c, roughness: 0.80 }), GRID_FORWARD + GRID_BEHIND + 1);
    const aerialLamps = addDynamicBatch(joinModelParts(deckLamps),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.42, 0.86, 1.12) }), GRID_FORWARD + GRID_BEHIND + 1);

    const spireGeo = new THREE.CylinderGeometry(0.2, 0.8, 1, 6);
    const spires = new THREE.InstancedMesh(spireGeo, darkMetalMat, CELL_COUNT * 2);
    scene.add(spires);

    const beaconGeo = new THREE.SphereGeometry(0.85, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const beacons = addDynamicBatch(beaconGeo, beaconMat, CELL_COUNT * 2, true);
    const beaconWorldPositions = [];
    for (let i = 0; i < CELL_COUNT * 2; i++) {
        beaconWorldPositions.push({
            x: 0,
            y: -100,
            z: 0,
            phase: 0,
            speed: 0,
            isAmber: i % 2 === 0,
        });
    }

    const baysPerSide = BLOCK_SPAN / BAY_WIDTH;
    const facadeCapacity = 2 * baysPerSide * (GRID_FORWARD + GRID_BEHIND + 1);
    const facades = createFacadeBatches(addDynamicBatch, facadeCapacity, windowBands);
    const props = createCurbProps(addDynamicBatch, facadeCapacity);
    const steam = addDynamicBatch(new THREE.PlaneGeometry(1, 1), createSteamMaterial(weatherTime), facadeCapacity * 2, true);
    const lightPools = addDynamicBatch(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI * 0.5),
        new THREE.MeshBasicMaterial({
            map: createSoftGlowTexture("rgba(255,255,255,0.64)", "rgba(255,255,255,0.12)"),
            transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false,
        }), facadeCapacity, true);
    reflectionExtras.push(lightPools, streetMist);
    const poolGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI * 0.5);
    const curbLight = new THREE.Color();
    const steamColor = new THREE.Color();
    const warmSteam = new THREE.Color(1.33, 1.00, 0.64);
    const coolSteam = new THREE.Color(0.32, 0.93, 1.13);
    const warmSpill = new THREE.Color(0xffc38d);
    const coolSpill = new THREE.Color(0x50e5db);
    const eastBays = [3, 2, 5, 1, 0, 4, 2];
    const westBays = [4, 5, 3, 2, 4, 5, 0];

    // --- Pedestrians and traffic on the avenue, neighboring roads and cross-streets ---
    const AIR_LANE_SPAN = CELL_SIZE * 4;
    const AIR_CROSS_LANE_SPAN = CELL_SIZE * 3;
    const CROSS_ROAD_COUNT = 5;
    const actorRand = mulberry32(2714);
    const traffic = createTraffic(mulberry32(2714));
    const junctionSignals = createJunctionSignals(addDynamicBatch, CELL_COUNT * 4, darkMetalMat, weatherTime, traffic);

    function populateAirLane(actors, axis, road, lateral, speed, count) {
        const yaw = axis === 0 ? (speed > 0 ? 0 : Math.PI) : Math.sign(speed) * Math.PI * 0.5;
        const span = axis === 0 ? AIR_LANE_SPAN : AIR_CROSS_LANE_SPAN;
        const spacing = span / count;
        const offset = actorRand() * spacing;
        for (let i = 0; i < count; i++) {
            actors.push({
                axis,
                road: road * CELL_SIZE,
                lateral,
                along: (i + actorRand() * 0.42) * spacing + offset - span * 0.5,
                speed,
                yaw,
                headingX: Math.sin(yaw),
                headingZ: Math.cos(yaw),
                phase: actorRand() * Math.PI * 2,
            });
        }
    }

    const pedData = traffic.pedestrians;
    const groundCarData = traffic.cars;
    const spinnerData = [];
    for (const side of [-1, 1]) {
        populateAirLane(spinnerData, 0, 0, side * 4.7, -side * 30, 5);
        populateAirLane(spinnerData, 0, 0, side * 7.5, side * 37, 4);
        for (const road of [-1, 1]) {
            populateAirLane(spinnerData, 0, road, side * 5.9, -side * 38, 4);
        }
        for (let road = 0; road > -CROSS_ROAD_COUNT; road--) {
            populateAirLane(spinnerData, 1, road, side * 6.0, side * 43, 3);
        }
    }

    const pedModel = createPedestrianModel();
    const umbrellaModel = createUmbrellaModel();
    const cloth = createSurfaceTextures(903, true);
    const coatMat = new THREE.MeshStandardMaterial({
        ...cloth, roughness: 0.86, metalness: 0.08, bumpScale: 0.045,
    });
    const pantsMat = new THREE.MeshStandardMaterial({
        ...cloth, roughness: 0.88, metalness: 0.05, bumpScale: 0.035,
    });
    const bootMat = new THREE.MeshStandardMaterial({
        color: 0x1b2024, roughness: 0.52, metalness: 0.18,
    });
    const skinMat = new THREE.MeshStandardMaterial({ roughness: 0.68 });
    const shaftMat = new THREE.MeshBasicMaterial({ color: 0xe6fbff });
    const canopyMat = new THREE.MeshBasicMaterial({
        map: createUmbrellaCanopyTexture(),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
    });
    const pedCount = pedData.length;
    const pedCoats = addDynamicBatch(pedModel.torso, coatMat, pedCount, true);
    const pedHead = addDynamicBatch(pedModel.head, skinMat, pedCount, true);
    const pedUpperArms = addDynamicBatch(pedModel.upperArm, coatMat, pedCount * 2, true);
    const pedForearms = addDynamicBatch(pedModel.forearm, coatMat, pedCount * 2, true);
    const pedThighs = addDynamicBatch(pedModel.thigh, pantsMat, pedCount * 2, true);
    const pedCalves = addDynamicBatch(pedModel.calf, pantsMat, pedCount * 2, true);
    const pedFeet = addDynamicBatch(pedModel.foot, bootMat, pedCount * 2);
    const umbrellaShafts = addDynamicBatch(umbrellaModel.shaft, shaftMat, pedCount, true);
    const umbrellaCanopies = addDynamicBatch(umbrellaModel.canopy, canopyMat, pedCount, true);
    const pedSingleBatches = [pedCoats, pedHead];
    const pedPairBatches = [pedUpperArms, pedForearms, pedThighs, pedCalves, pedFeet];
    const umbrellaColors = [0x83e2de, 0xd1e5e5, 0xffbc81, 0x81d3f4, 0xdc8f99, 0x9ef0d8];
    const coatColors = [0x5e4d44, 0x354855, 0x563938, 0x4b473f, 0x384d48, 0x2f353d, 0x62503c];
    const pantsColors = [0x262f35, 0x2e2a28, 0x222930, 0x34322e, 0x1e2529];
    const skinColors = [0xc38e77, 0x8c624e, 0xd4a98d, 0x634535, 0xb88469];
    for (const p of pedData) {
        p.stride = p.phase;
        p.walkBlend = 0;
        p.scale = 0.95 + actorRand() * 0.12;
        p.hasUmbrella = actorRand() < 0.85;
        p.umbrella = new THREE.Color(umbrellaColors[Math.floor(actorRand() * umbrellaColors.length)]);
        p.coat = new THREE.Color(coatColors[Math.floor(actorRand() * coatColors.length)]);
        p.pants = new THREE.Color(pantsColors[Math.floor(actorRand() * pantsColors.length)]);
        p.skin = new THREE.Color(skinColors[Math.floor(actorRand() * skinColors.length)]);
    }

    const metal = createSurfaceTextures(617, false);
    const reflections = createVehicleReflections();
    const paintMat = new THREE.MeshPhysicalMaterial({
        ...metal, roughness: 0.36, metalness: 0.62, bumpScale: 0.018,
        envMap: reflections, envMapIntensity: 1.65, clearcoat: 0.83, clearcoatRoughness: 0.15,
    });
    const trimMat = new THREE.MeshStandardMaterial({
        ...metal, color: 0x73828e, roughness: 0.55, metalness: 0.49, bumpScale: 0.04,
        envMap: reflections, envMapIntensity: 1.1,
    });
    const hardwareMat = new THREE.MeshStandardMaterial({ color: 0x20282a, roughness: 0.56, metalness: 0.23 });
    const glassMat = new THREE.MeshStandardMaterial({
        color: 0x1e303b, roughness: 0.16, metalness: 0.64, envMap: reflections, envMapIntensity: 2.6,
        emissive: 0x204e58, emissiveIntensity: 0.25,
    });
    const carHeadMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.58, 3.24, 4.3) });
    const spinnerHeadMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 2.28, 3.08) });
    const tailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.10, 0.14) });

    function createVehicleBatches(geometry, count, headMat, roadVehicle = false) {
        const parts = [
            addDynamicBatch(geometry.armor, paintMat, count, true),
            addDynamicBatch(geometry.hardware, hardwareMat, count),
            addDynamicBatch(geometry.intakes, trimMat, count),
            addDynamicBatch(geometry.glass, glassMat, count),
            addDynamicBatch(geometry.heads, headMat, count),
            addDynamicBatch(geometry.tails, roadVehicle ? roadTailMat : tailMat, count, roadVehicle),
        ];
        if (geometry.markings) parts.push(addDynamicBatch(geometry.markings, createSpinnerMarkings(), count));
        return parts;
    }

    const roadTailMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const carBatches = createVehicleBatches(createVehicleModel(false), groundCarData.length, carHeadMat, true);
    const spinnerBatches = createVehicleBatches(createVehicleModel(true), spinnerData.length, spinnerHeadMat);
    const paintColors = [0x486778, 0x9a6f43, 0x74474b, 0x658078, 0x6c7787, 0x34424b];
    for (const car of groundCarData) car.paint = new THREE.Color(car.parked ? 0x334e75
        : paintColors[Math.floor(actorRand() * paintColors.length)]);
    for (const spinner of spinnerData) {
        spinner.paint = new THREE.Color(paintColors[Math.floor(actorRand() * paintColors.length)]);
        spinner.altitude = 17 + actorRand() * 44;
    }

    const headPoolMat = new THREE.MeshBasicMaterial({
        map: createSoftGlowTexture("rgba(236, 248, 255, 0.54)", "rgba(142, 211, 234, 0.06)"),
        transparent: true,
        opacity: 0.66,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const tailPoolMat = new THREE.MeshBasicMaterial({
        map: createSoftGlowTexture("rgba(255, 48, 36, 0.48)", "rgba(218, 24, 30, 0.04)"),
        transparent: true,
        opacity: 0.64,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const carHeadPools = addDynamicBatch(poolGeo, headPoolMat, groundCarData.length);
    const carTailPools = addDynamicBatch(poolGeo, tailPoolMat, groundCarData.length);
    reflectionExtras.push(carHeadPools, carTailPools);

    // --- 8. Advertising Blimps with Billboards & Sweeping Searchlights ---
    const searchlightTex = createSearchlightTexture();
    const blimpConfigs = [
        {
            title: "OFF-WORLD",
            subtitle: "A NEW LIFE AWAITS",
            primary: "#6ef5e4",
            secondary: "#ffb775",
            ox: -15,
            y: 54,
            oz: -203,
            yaw: 0.18,
            speed: 4.1,
        },
        {
            title: "TYRELL // 49",
            subtitle: "MORE HUMAN THAN HUMAN",
            primary: "#ffb469",
            secondary: "#75e8db",
            ox: 85,
            y: 78,
            oz: -180,
            yaw: -0.58,
            speed: 3.8,
        },
        {
            title: "TUNEAMP FM",
            subtitle: "SECTOR 09 · SYNTH NOIR",
            primary: "#72ecff",
            secondary: "#ff728a",
            ox: -90,
            y: 72,
            oz: 70,
            yaw: 0.48,
            speed: 5.0,
        },
    ];

    const blimps = [];
    const hullGeo = new THREE.SphereGeometry(1, 20, 14);
    const hullMat = new THREE.MeshStandardMaterial({
        color: 0x0b1318,
        roughness: 0.65,
        metalness: 0.55,
    });
    const coneGeo = new THREE.ConeGeometry(16, 110, 20, 1, true);
    coneGeo.translate(0, -55, 0);

    for (let i = 0; i < blimpConfigs.length; i++) {
        const cfg = blimpConfigs[i];
        const group = new THREE.Group();
        group.position.set(cfg.ox, cfg.y, cfg.oz);
        group.rotation.y = cfg.yaw;

        const hull = new THREE.Mesh(hullGeo, hullMat);
        hull.scale.set(6.8, 5.4, 22);
        group.add(hull);

        const billboardTex = createBlimpBillboardTexture(cfg.title, cfg.subtitle, cfg.primary, cfg.secondary);
        const billboardMat = new THREE.MeshBasicMaterial({
            map: billboardTex,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.94,
        });
        const boardGeo = new THREE.PlaneGeometry(24, 11);
        const leftBoard = new THREE.Mesh(boardGeo, billboardMat);
        leftBoard.position.set(-7.1, -0.4, 0);
        leftBoard.rotation.y = -Math.PI / 2;
        leftBoard.rotation.z = 0.08;
        group.add(leftBoard);

        const rightBoard = new THREE.Mesh(boardGeo, billboardMat);
        rightBoard.position.set(7.1, -0.4, 0);
        rightBoard.rotation.y = Math.PI / 2;
        rightBoard.rotation.z = -0.08;
        group.add(rightBoard);

        const lightMat = new THREE.MeshBasicMaterial({
            map: searchlightTex,
            color: i === 1 ? 0xffd09b : 0x8ef5ea,
            transparent: true,
            opacity: 0.28,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
        });
        const coneA = new THREE.Mesh(coneGeo, lightMat);
        coneA.position.set(0, -4.5, 6);
        group.add(coneA);

        const coneB = new THREE.Mesh(coneGeo, lightMat);
        coneB.position.set(0, -4.5, -7);
        group.add(coneB);

        scene.add(group);
        blimps.push({ group, cfg, billboardMat, lightMat, coneA, coneB, phase: i * 2.1 });
    }

    // --- 9. Continuous 3D Falling Rain Streaks (Wrapped Around Camera) ---
    const rainCount = 2200;
    const rainPositions = new Float32Array(rainCount * 6);
    const rainColors = new Float32Array(rainCount * 6);
    const rainSpeeds = new Float32Array(rainCount);
    const rainLengths = new Float32Array(rainCount);
    const rainRelX = new Float32Array(rainCount);
    const rainRelY = new Float32Array(rainCount);
    const rainRelZ = new Float32Array(rainCount);

    const rainHalf = 85;
    const rainHeight = 90;
    for (let i = 0; i < rainCount; i++) {
        rainRelX[i] = (rand() - 0.5) * rainHalf * 2;
        rainRelY[i] = rand() * rainHeight;
        rainRelZ[i] = (rand() - 0.5) * rainHalf * 2;
        rainSpeeds[i] = 56 + rand() * 42;
        rainLengths[i] = 0.55 + rand() * 1.45;

        const idx = i * 6;
        const warmTint = rand() < 0.24;
        const r = warmTint ? 0.95 : 0.52;
        const g = warmTint ? 0.78 : 0.88;
        const b = warmTint ? 0.58 : 0.92;
        rainColors[idx] = r;
        rainColors[idx + 1] = g;
        rainColors[idx + 2] = b;
        rainColors[idx + 3] = r * 0.3;
        rainColors[idx + 4] = g * 0.3;
        rainColors[idx + 5] = b * 0.35;
    }

    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3).setUsage(THREE.DynamicDrawUsage));
    rainGeo.setAttribute("color", new THREE.BufferAttribute(rainColors, 3));
    const rainMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const rain = new THREE.LineSegments(rainGeo, rainMat);
    rain.frustumCulled = false;
    scene.add(rain);
    reflectionExtras.push(rain);

    // --- 9b. Surface-Reactive Rain: Ripples, Crown Splashes, Umbrella Drips & Car Road Spray ---
    const RIPPLE_POOL = 260;
    const rippleGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI * 0.5);
    const rippleMat = new THREE.MeshBasicMaterial({
        map: createRippleTexture(),
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const rainRipples = addDynamicBatch(rippleGeo, rippleMat, RIPPLE_POOL, true);
    const rippleX = new Float32Array(RIPPLE_POOL);
    const rippleY = new Float32Array(RIPPLE_POOL);
    const rippleZ = new Float32Array(RIPPLE_POOL);
    const rippleAge = new Float32Array(RIPPLE_POOL);
    const rippleLife = new Float32Array(RIPPLE_POOL);
    const rippleMaxScale = new Float32Array(RIPPLE_POOL);
    const rippleR = new Float32Array(RIPPLE_POOL);
    const rippleG = new Float32Array(RIPPLE_POOL);
    const rippleB = new Float32Array(RIPPLE_POOL);
    let rippleCursor = 0;

    const SPLASH_POOL = 320;
    const splashPlaneA = new THREE.PlaneGeometry(0.46, 0.34).translate(0, 0.17, 0);
    const splashPlaneB = new THREE.PlaneGeometry(0.46, 0.34).rotateY(Math.PI * 0.5).translate(0, 0.17, 0);
    const splashGeo = joinModelParts([splashPlaneA, splashPlaneB]);
    const splashMat = new THREE.MeshBasicMaterial({
        map: createSplashTexture(),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const rainSplashes = addDynamicBatch(splashGeo, splashMat, SPLASH_POOL, true);
    const splashX = new Float32Array(SPLASH_POOL);
    const splashY = new Float32Array(SPLASH_POOL);
    const splashZ = new Float32Array(SPLASH_POOL);
    const splashAge = new Float32Array(SPLASH_POOL);
    const splashLife = new Float32Array(SPLASH_POOL);
    const splashScale = new Float32Array(SPLASH_POOL);
    const splashYaw = new Float32Array(SPLASH_POOL);
    const splashR = new Float32Array(SPLASH_POOL);
    const splashG = new Float32Array(SPLASH_POOL);
    const splashB = new Float32Array(SPLASH_POOL);
    let splashCursor = 0;

    const DRIP_POOL = 140;
    const dripGeo = new THREE.CylinderGeometry(0.012, 0.022, 0.16, 5);
    const dripMat = new THREE.MeshBasicMaterial({
        color: 0xd8f8ff,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const umbrellaDrips = addDynamicBatch(dripGeo, dripMat, DRIP_POOL, true);
    const dripX = new Float32Array(DRIP_POOL);
    const dripY = new Float32Array(DRIP_POOL);
    const dripZ = new Float32Array(DRIP_POOL);
    const dripVx = new Float32Array(DRIP_POOL);
    const dripVy = new Float32Array(DRIP_POOL);
    const dripVz = new Float32Array(DRIP_POOL);
    const dripActive = new Uint8Array(DRIP_POOL);
    const dripR = new Float32Array(DRIP_POOL);
    const dripG = new Float32Array(DRIP_POOL);
    const dripB = new Float32Array(DRIP_POOL);
    let dripCursor = 0;

    const WAKE_POOL = 160;
    const wakeGeo = new THREE.PlaneGeometry(1.1, 0.75).translate(0, 0.35, 0);
    const wakeMat = new THREE.MeshBasicMaterial({
        map: createSoftGlowTexture("rgba(190, 232, 248, 0.52)", "rgba(110, 175, 205, 0.0)"),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const carWake = addDynamicBatch(wakeGeo, wakeMat, WAKE_POOL, true);
    const wakeX = new Float32Array(WAKE_POOL);
    const wakeY = new Float32Array(WAKE_POOL);
    const wakeZ = new Float32Array(WAKE_POOL);
    const wakeVx = new Float32Array(WAKE_POOL);
    const wakeVy = new Float32Array(WAKE_POOL);
    const wakeVz = new Float32Array(WAKE_POOL);
    const wakeAge = new Float32Array(WAKE_POOL);
    const wakeLife = new Float32Array(WAKE_POOL);
    const wakeScale = new Float32Array(WAKE_POOL);
    let wakeCursor = 0;

    // Flat spatial caches for zero-allocation raindrop deflection & surface impacts
    const rippleCarIdx = new Int16Array(RIPPLE_POOL).fill(-1);
    const splashCarIdx = new Int16Array(SPLASH_POOL).fill(-1);
    const MAX_NEAR_UMBRELLAS = 48;
    const nearUmbrellas = new Float32Array(MAX_NEAR_UMBRELLAS * 7); // x, y, z, radius, upX, upY, upZ
    let nearUmbrellaCount = 0;
    const MAX_NEAR_BARE_PEDS = 24;
    const nearBarePeds = new Float32Array(MAX_NEAR_BARE_PEDS * 4); // x, headY, z, scale
    let nearBarePedCount = 0;
    const MAX_NEAR_CARS = 24;
    const nearCars = new Float32Array(MAX_NEAR_CARS * 8); // x, z, headingX, headingZ, speed, roofY, scale, carIdx
    let nearCarCount = 0;
    // Per-ground-car world pose cache (x, y, z, headingX, headingZ, scale) so roof impacts ride with moving cars
    const carWorldPose = new Float32Array(groundCarData.length * 6);
    const rainFxColor = new THREE.Color();

    // Placed facade awning bay cache (populated in rebuildGridAround so splashes only spawn on real canopies)
    const MAX_AWNING_BAYS = facadeCapacity;
    const placedAwningSide = new Int8Array(MAX_AWNING_BAYS);
    const placedAwningZ = new Float32Array(MAX_AWNING_BAYS);
    let placedAwningCount = 0;

    function getGroundHeight(wx, wz) {
        const lx = Math.abs(wrapAround(wx, 0, CELL_SIZE * 0.5));
        const lz = Math.abs(wrapAround(wz, 0, CELL_SIZE * 0.5));
        if (lx >= HALF_ROAD && lz >= HALF_ROAD) return SIDEWALK_HEIGHT;
        if (lx < HALF_ROAD && lz < HALF_ROAD) return 0.02;
        return 0;
    }

    function spawnRipple(x, y, z, maxScale, r = 0.62, g = 0.88, b = 0.98, carIdx = -1) {
        const i = rippleCursor;
        rippleCursor = (rippleCursor + 1) % RIPPLE_POOL;
        rippleX[i] = x;
        rippleY[i] = y;
        rippleZ[i] = z;
        rippleCarIdx[i] = carIdx;
        rippleAge[i] = 0.001;
        rippleLife[i] = 0.45 + rand() * 0.35;
        rippleMaxScale[i] = maxScale;
        rippleR[i] = r;
        rippleG[i] = g;
        rippleB[i] = b;
    }

    function spawnSplash(x, y, z, scale, r = 0.72, g = 0.92, b = 1.0, carIdx = -1) {
        const i = splashCursor;
        splashCursor = (splashCursor + 1) % SPLASH_POOL;
        splashX[i] = x;
        splashY[i] = y;
        splashZ[i] = z;
        splashCarIdx[i] = carIdx;
        splashAge[i] = 0.001;
        splashLife[i] = 0.16 + rand() * 0.14;
        splashScale[i] = scale;
        splashYaw[i] = rand() * Math.PI;
        splashR[i] = r;
        splashG[i] = g;
        splashB[i] = b;
    }

    function spawnDrip(x, y, z, vx, vy, vz, r = 0.75, g = 0.95, b = 1.0) {
        const i = dripCursor;
        dripCursor = (dripCursor + 1) % DRIP_POOL;
        dripX[i] = x;
        dripY[i] = y;
        dripZ[i] = z;
        dripVx[i] = vx;
        dripVy[i] = vy;
        dripVz[i] = vz;
        dripActive[i] = 1;
        dripR[i] = r;
        dripG[i] = g;
        dripB[i] = b;
    }

    function spawnWake(x, y, z, vx, vy, vz, scale) {
        const i = wakeCursor;
        wakeCursor = (wakeCursor + 1) % WAKE_POOL;
        wakeX[i] = x;
        wakeY[i] = y;
        wakeZ[i] = z;
        wakeVx[i] = vx;
        wakeVy[i] = vy;
        wakeVz[i] = vz;
        wakeAge[i] = 0.001;
        wakeLife[i] = 0.42 + rand() * 0.28;
        wakeScale[i] = scale;
    }

    // --- Static Grid Layout Builder (Runs only when camera enters a new grid cell) ---
    const dummy = new THREE.Object3D();
    let lastGridZ = Number.NaN;

    const BLOCK_BUILDING_SLOTS = [
        { ox: -32, oz: -32, w: 34, d: 34 },
        { ox: 32, oz: -32, w: 34, d: 34 },
        { ox: -32, oz: 32, w: 34, d: 34 },
        { ox: 32, oz: 32, w: 34, d: 34 },
        { ox: 0, oz: -28, w: 26, d: 28 },
        { ox: 0, oz: 28, w: 26, d: 28 },
    ];
    // Disable stale origin-based frustum culling on all recycled InstancedMesh batches
    scene.traverse((obj) => {
        if (obj.isInstancedMesh) obj.frustumCulled = false;
    });
    skyDome.frustumCulled = false;

    function rebuildGridAround(centerGz) {
        lastGridZ = centerGz;

        let cellIdx = 0;
        let warmIdx = 0;
        let coolIdx = 0;
        let spireIdx = 0;
        let propIdx = 0;
        let steamIdx = 0;
        let poolIdx = 0;
        let pavementIdx = 0;
        placedAwningCount = 0;
        let towerIdx = 0;
        let deckIdx = 0;
        facades.reset();
        junctionSignals.reset();

        for (let dz = -GRID_FORWARD; dz <= GRID_BEHIND; dz++) {
            for (let gx = -GRID_SIDE_RADIUS; gx <= GRID_SIDE_RADIUS; gx++) {
                const gz = centerGz + dz;
                const ix = gx * CELL_SIZE;
                const iz = gz * CELL_SIZE;

                // 4-way intersection at (ix, iz)
                dummy.position.set(ix, 0.02, iz);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                intersections.setMatrixAt(cellIdx, dummy.matrix);
                junctionSignals.add(gx, gz);

                // North-South road segment extending +Z from (ix, iz)
                dummy.position.set(ix, 0.0, iz + CELL_SIZE * 0.5);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                roadNS.setMatrixAt(cellIdx, dummy.matrix);

                // East-West road segment extending +X from (ix, iz)
                dummy.position.set(ix + CELL_SIZE * 0.5, 0.0, iz);
                dummy.rotation.set(0, Math.PI / 2, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                roadEW.setMatrixAt(cellIdx, dummy.matrix);

                // City block centered at (bx, bz)
                const bx = ix + CELL_SIZE * 0.5;
                const bz = iz + CELL_SIZE * 0.5;

                // Raised concrete sidewalk plinth
                dummy.position.set(bx, SIDEWALK_HEIGHT * 0.5, bz);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                sidewalkBlocks.setMatrixAt(cellIdx, dummy.matrix);

                // Deterministic buildings inside this block (staying clear of the 10-unit sidewalk perimeter)
                // 6 buildings arranged in a 2x3 / perimeter pattern with varied heights
                for (let s = 0; s < BLOCK_BUILDING_SLOTS.length; s++) {
                    const slot = BLOCK_BUILDING_SLOTS[s];
                    const hRoll = hash2i(gx, gz, s * 17 + 3);
                    const wScale = 0.78 + hash2i(gx, gz, s * 17 + 7) * 0.28;
                    const dScale = 0.78 + hash2i(gx, gz, s * 17 + 11) * 0.28;
                    const bw = slot.w * wScale;
                    const bd = slot.d * dScale;
                    const bh = 48 + hRoll * 103;
                    const wx = bx + slot.ox + (gx === 0 ? 9 : gx === -1 ? -9 : 0);
                    const wz = bz + slot.oz;

                    dummy.position.set(wx, bh * 0.5, wz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(bw, bh, bd);
                    dummy.updateMatrix();

                    if (s % 2 === 0) {
                        warmBuildings.setMatrixAt(warmIdx++, dummy.matrix);
                    } else {
                        coolBuildings.setMatrixAt(coolIdx++, dummy.matrix);
                    }

                    // Rooftop spires + blinking aviation beacons on 2 tallest corner towers per block
                    if (s < 2) {
                        const spireH = 16 + hash2i(gx, gz, s * 31 + 5) * 24;
                        dummy.position.set(wx, bh + spireH * 0.5, wz);
                        dummy.scale.set(0.55, spireH, 0.55);
                        dummy.updateMatrix();
                        spires.setMatrixAt(spireIdx, dummy.matrix);

                        const bp = beaconWorldPositions[spireIdx];
                        bp.x = wx;
                        bp.y = bh + spireH + 0.7;
                        bp.z = wz;
                        bp.phase = hash2i(gx, gz, s + 164) * Math.PI * 2;
                        bp.speed = 1.8 + hash2i(gx, gz, s + 171) * 2.2;
                        spireIdx++;
                    }
                }

                // Optional Tyrell-inspired stepped pyramid in the center of select blocks
                const hasPyramid = hash2i(gx, gz, 99) < 0.38;
                if (hasPyramid) {
                    const ph = 130 + hash2i(gx, gz, 103) * 85;
                    const pr = 26 + hash2i(gx, gz, 107) * 14;
                    dummy.position.set(bx, ph * 0.5, bz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(pr, ph, pr);
                    dummy.updateMatrix();
                    pyramids.setMatrixAt(cellIdx, dummy.matrix);
                } else {
                    dummy.position.set(0, -500, 0);
                    dummy.scale.set(0.001, 0.001, 0.001);
                    dummy.updateMatrix();
                    pyramids.setMatrixAt(cellIdx, dummy.matrix);
                }

                cellIdx++;
            }
        }

        // Densest street architecture runs down the center of the deeper skyline grid.
        for (let dz = -GRID_FORWARD; dz <= GRID_BEHIND; dz++) {
            const row = centerGz + dz;
            const towerZ = row * CELL_SIZE + 24 + hash2i(row, 3, 51) * 17;
            if (row % 2 !== 0) {
                dummy.position.set(0, 0, towerZ + 40);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.setScalar(1);
                dummy.updateMatrix();
                aerialDeck.setMatrixAt(deckIdx, dummy.matrix);
                aerialLamps.setMatrixAt(deckIdx++, dummy.matrix);
            }
            for (let side = -1; side <= 1; side += 2) {
                dummy.position.set(side * (20.8 + hash2i(row, side, 52) * 3.8), 0, towerZ - side * 5);
                dummy.rotation.set(0, hash2i(row, side, 61) * 0.23 - 0.12, 0);
                dummy.scale.set(1, 0.76 + hash2i(row, side, 53) * 0.54, 1);
                dummy.updateMatrix();
                highRises.setMatrixAt(towerIdx++, dummy.matrix);
                dummy.position.set(side * 11.275, SIDEWALK_HEIGHT + 0.004, (row + 0.5) * CELL_SIZE);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.setScalar(1);
                dummy.updateMatrix();
                pavement.setMatrixAt(pavementIdx++, dummy.matrix);
                for (let bay = 0; bay < baysPerSide; bay++) {
                    const z = row * CELL_SIZE + HALF_ROAD + (bay + 0.5) * BAY_WIDTH;
                    if (placedAwningCount < MAX_AWNING_BAYS) {
                        placedAwningSide[placedAwningCount] = side;
                        placedAwningZ[placedAwningCount] = z;
                        placedAwningCount++;
                    }
                    const lineup = side > 0 ? eastBays : westBays;
                    const phase = ((row + 1) % 7 + 7) % 7;
                    const variant = lineup[(bay + phase) % baysPerSide];
                    const yaw = -side * Math.PI * 0.5;
                    dummy.position.set(side * 13.13, SIDEWALK_HEIGHT, z);
                    dummy.rotation.set(0, yaw, 0);
                    dummy.scale.set(1, 1, 1);
                    dummy.updateMatrix();
                    facades.add(variant, side, dummy.matrix);

                    if ((bay + (side > 0 ? 1 : 0)) % 3 !== 0) {
                        const propZ = z + 5.9 - hash2i(side, row, 48 + bay) * 1.1;
                        dummy.position.set(side * 9.36, SIDEWALK_HEIGHT, propZ);
                        dummy.rotation.set(0, -side * 0.24, 0);
                        dummy.updateMatrix();
                        for (let i = 0; i < props.length; i++) props[i].setMatrixAt(propIdx, dummy.matrix);
                        propIdx++;
                    }

                    const isCool = variant === 1 || variant === 3 || variant === 5;
                    curbLight.copy(isCool ? coolSpill : warmSpill);
                    dummy.position.set(side * 10.1, SIDEWALK_HEIGHT + 0.018, z);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(8.4, 1, 15.3);
                    dummy.updateMatrix();
                    lightPools.setMatrixAt(poolIdx, dummy.matrix);
                    lightPools.setColorAt(poolIdx++, curbLight);
                    if ((bay + (side > 0 ? 1 : 0)) % 2 !== 0 && (side < 0 || variant !== 0)) continue;

                    const plumeHeight = 6.5 + hash2i(side, row, 55 + bay) * 2.7;
                    steamColor.copy(isCool ? coolSteam : warmSteam);
                    for (let layer = 0; layer < 2; layer++) {
                        const steamX = side * (9.96 + layer * 0.58);
                        const steamZ = z + (variant === 0 ? -3.15 : 3.55) - layer * 0.87;
                        dummy.position.set(steamX, plumeHeight * 0.50 + SIDEWALK_HEIGHT, steamZ);
                        dummy.rotation.set(0, layer * 0.59 - 0.28, side * 0.12);
                        dummy.scale.set(4.9 + layer * 0.60, plumeHeight, 1);
                        dummy.updateMatrix();
                        steam.setMatrixAt(steamIdx, dummy.matrix);
                        steam.setColorAt(steamIdx++, steamColor);
                    }
                }
            }
            for (let bay = 1; bay < baysPerSide; bay += 2) {
                dummy.position.set(0, 0, row * CELL_SIZE + HALF_ROAD + bay * BAY_WIDTH + 2);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.setScalar(1);
                dummy.updateMatrix();
                facades.addCables(dummy.matrix);
            }
        }
        facades.finish();
        junctionSignals.finish();
        for (let i = 0; i < props.length; i++) finishBatch(props[i], propIdx);
        finishBatch(steam, steamIdx);
        finishBatch(lightPools, poolIdx);
        finishBatch(pavement, pavementIdx);
        finishBatch(highRises, towerIdx);
        finishBatch(aerialDeck, deckIdx);
        finishBatch(aerialLamps, deckIdx);
        intersections.instanceMatrix.needsUpdate = true;
        roadNS.instanceMatrix.needsUpdate = true;
        roadEW.instanceMatrix.needsUpdate = true;
        sidewalkBlocks.instanceMatrix.needsUpdate = true;
        warmBuildings.instanceMatrix.needsUpdate = true;
        coolBuildings.instanceMatrix.needsUpdate = true;
        pyramids.instanceMatrix.needsUpdate = true;
        spires.instanceMatrix.needsUpdate = true;
    }

    // The flight axis stays fixed as the city grid scrolls north.
    const cameraX = -4.05;
    let cameraZ = -26;
    let cameraPreset = null;
    const lookTarget = new THREE.Vector3();

    function advanceCamera(dt, speed) {
        cameraZ -= speed * dt;
        const driftY = Math.sin(elapsed * 0.71) * 0.13;
        if (cameraPreset === "pedestrians") {
            // Street-level close-up on sidewalk/crosswalk pedestrians & swaying umbrellas
            let targetX = -ROAD_W * 0.5 - 2.2;
            let targetZ = cameraZ - 14;
            if (nearUmbrellaCount > 0) {
                let bestDist = Infinity;
                for (let u = 0; u < nearUmbrellaCount; u++) {
                    const ui = u * 7;
                    const ux = nearUmbrellas[ui];
                    const uz = nearUmbrellas[ui + 2];
                    const dz = cameraZ - uz;
                    if (dz > 4 && dz < 26 && Math.abs(ux) < ROAD_W * 0.5 + 6) {
                        const d = Math.abs(dz - 10) + Math.abs(ux - cameraX) * 0.4;
                        if (d < bestDist) {
                            bestDist = d;
                            targetX = ux;
                            targetZ = uz;
                        }
                    }
                }
            }
            const sideSign = targetX < 0 ? 1 : -1;
            camera.position.set(targetX + sideSign * 3.8, 1.85, targetZ + 4.4);
            lookTarget.set(targetX, 1.55, targetZ);
            camera.lookAt(lookTarget);
            return;
        }
        if (cameraPreset === "rain_surfaces") {
            // Low-angle street/car/sidewalk/awning mid-shot showing surface-reactive rain
            camera.position.set(cameraX + 1.8, 1.65, cameraZ);
            lookTarget.set(cameraX - 2.4, 2.25, cameraZ - 18);
            camera.lookAt(lookTarget);
            return;
        }
        camera.position.set(cameraX, 3.05 + driftY, cameraZ);
        lookTarget.set(cameraX, 13.40 + driftY, cameraZ - 76);
        camera.lookAt(lookTarget);
    }

    let audioBands = null;
    let manualMetrics = null;
    const smoothAudio = { bass: 0, mid: 0, treble: 0 };

    function sampleAudio(dt) {
        const target = manualMetrics ?? audioBands;
        const smoothing = 1 - Math.exp(-dt * 4.6);
        smoothAudio.bass += ((target?.bass ?? 0) - smoothAudio.bass) * smoothing;
        smoothAudio.mid += ((target?.mid ?? 0) - smoothAudio.mid) * smoothing;
        smoothAudio.treble += ((target?.treble ?? 0) - smoothAudio.treble) * smoothing;
        windowBands.value.set(smoothAudio.bass, smoothAudio.mid, smoothAudio.treble);
    }

    // Wrap helper to keep dynamic entities within [-halfSpan, +halfSpan] of camera
    function wrapAround(val, center, halfSpan) {
        const span = halfSpan * 2;
        let d = val - center;
        if (d > halfSpan) d -= Math.ceil((d - halfSpan) / span) * span;
        else if (d < -halfSpan) d += Math.ceil((-d - halfSpan) / span) * span;
        return center + d;
    }

    const crossRoadHalfSpan = CELL_SIZE * CROSS_ROAD_COUNT * 0.5;
    let actorViewSlope = 1;
    let actorX = 0;
    let actorZ = 0;

    function advanceAirLane(actor, dt) {
        actor.along += actor.speed * dt;
        if (actor.axis === 0) {
            actor.along = wrapAround(actor.along, cameraZ + 52 - AIR_LANE_SPAN * 0.5, AIR_LANE_SPAN * 0.5);
            actorX = actor.road + actor.lateral;
            actorZ = actor.along;
        } else {
            actor.along = wrapAround(actor.along, 0, AIR_CROSS_LANE_SPAN * 0.5);
            actor.road = wrapAround(actor.road, cameraZ + 122 - crossRoadHalfSpan, crossRoadHalfSpan);
            actorX = actor.along;
            actorZ = actor.road + actor.lateral;
        }
    }

    function locateGroundActor(actor) {
        const road = actor.road * CELL_SIZE;
        const behind = cameraZ + 97;
        if (actor.axis === 0) {
            actorX = road + actor.lateral;
            actorZ = behind - modulo(behind - actor.along, TRAFFIC_LENGTH);
        } else {
            actorX = wrapAround(actor.along, 0, TRAFFIC_WIDTH * 0.5);
            actorZ = behind - modulo(behind - road, TRAFFIC_LENGTH) + actor.lateral;
        }
    }

    function actorInView(x, z) {
        const depth = cameraZ - z;
        return depth > -15 && depth < 575 && Math.abs(x - cameraX) < 28 + depth * actorViewSlope;
    }

    function placeActor(x, y, z, yaw, pitch = 0, roll = 0) {
        dummy.position.set(x, y, z);
        dummy.rotation.set(pitch, yaw, roll, "YXZ");
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
    }

    function finishBatch(batch, count) {
        batch.count = count;
        if (count > 0) {
            batch.instanceMatrix.clearUpdateRanges();
            batch.instanceMatrix.addUpdateRange(0, count * 16);
            batch.instanceMatrix.needsUpdate = true;
            if (batch.instanceColor) {
                batch.instanceColor.clearUpdateRanges();
                batch.instanceColor.addUpdateRange(0, count * 3);
                batch.instanceColor.needsUpdate = true;
            }
        }
    }

    // Preallocated math scratch objects for articulated pedestrian kinematics (zero per-frame allocs)
    const _pedEuler = new THREE.Euler(0, 0, 0, "YXZ");
    const _pedQuat = new THREE.Quaternion();
    const _torsoQuat = new THREE.Quaternion();
    const _limbQuat = new THREE.Quaternion();
    const _umbQuat = new THREE.Quaternion();
    const _pedScale = new THREE.Vector3();
    const _torsoPos = new THREE.Vector3();
    const _jointPos = new THREE.Vector3();
    const _childPos = new THREE.Vector3();
    const _footPos = new THREE.Vector3();
    const _handPos = new THREE.Vector3();
    const _canopyPos = new THREE.Vector3();
    const _umbUp = new THREE.Vector3();
    const _offset = new THREE.Vector3();
    const _mat = new THREE.Matrix4();

    function updatePedestrians(dt) {
        let count = 0;
        let umbCount = 0;
        nearUmbrellaCount = 0;
        nearBarePedCount = 0;
        const windGust = Math.sin(elapsed * 1.35) * 0.045 + Math.sin(elapsed * 2.9) * 0.02;

        for (let i = 0; i < pedData.length; i++) {
            const p = pedData[i];
            locateGroundActor(p);
            const s = p.scale;
            // Exact stride-to-travel coupling: half-stride amplitude A = 0.34*s -> step length 2*A = 0.68*s.
            // Advancing stride by PI per step keeps stance foot velocity equal and opposite to body travel (zero foot slide).
            const strideAmp = 0.34 * s;
            p.stride += p.travel * (Math.PI / (2 * strideAmp));
            // Only update walkBlend while translating so a planted stance foot never slides after stopping
            if (p.travel > 1e-5) {
                const targetBlend = Math.min(1, p.speed / p.cruise);
                p.walkBlend += (targetBlend - p.walkBlend) * Math.min(1, p.travel * 6.5);
            }
            if (!actorInView(actorX, actorZ)) continue;

            const wb = p.walkBlend;
            const stride = p.stride;
            const idleBreath = Math.sin(elapsed * 1.85 + p.phase);
            // Subtle pelvic bob synced to double-support / mid-stance (kept within leg IK reach)
            const bob = Math.abs(Math.sin(stride)) * 0.028 * wb + idleBreath * 0.006 * (1 - wb);
            const ground = getGroundHeight(actorX, actorZ);

            // 1. Pelvis / Torso / Trench Coat (pelvis at 0.90*s so hip at 0.87*s is always within 2-bone IK reach)
            const torsoPitch = 0.055 * wb + 0.012 * idleBreath * (1 - wb);
            const torsoRoll = Math.cos(stride) * 0.032 * wb + Math.sin(elapsed * 0.8 + p.phase) * 0.012 * (1 - wb);
            const torsoTwist = Math.sin(stride) * 0.08 * wb;
            _torsoPos.set(actorX, ground + (0.90 + bob) * s, actorZ);
            _pedEuler.set(torsoPitch, p.yaw + torsoTwist, torsoRoll, "YXZ");
            _torsoQuat.setFromEuler(_pedEuler);
            _pedScale.setScalar(s);
            _mat.compose(_torsoPos, _torsoQuat, _pedScale);
            pedCoats.setMatrixAt(count, _mat);
            pedCoats.setColorAt(count, p.coat);

            // 2. Head & Neck (stabilized while walking, subtle look-around when waiting)
            _offset.set(0, 0.62 * s, 0).applyQuaternion(_torsoQuat);
            _jointPos.copy(_torsoPos).add(_offset);
            const headYaw = p.yaw + Math.sin(elapsed * 0.72 + p.phase) * 0.16 * (1 - wb);
            const headPitch = -0.02 + Math.sin(stride * 2) * 0.018 * wb;
            _pedEuler.set(headPitch, headYaw, -torsoRoll * 0.4, "YXZ");
            _pedQuat.setFromEuler(_pedEuler);
            _mat.compose(_jointPos, _pedQuat, _pedScale);
            pedHead.setMatrixAt(count, _mat);
            pedHead.setColorAt(count, p.skin);

            // Cache bare (non-umbrella) pedestrians using outer top of head sphere (0.21 + 0.145 = 0.355 * s)
            if (!p.hasUmbrella && nearBarePedCount < MAX_NEAR_BARE_PEDS) {
                const dz = cameraZ - actorZ;
                if (dz > -6 && dz < 36 && Math.abs(actorX - cameraX) < 22) {
                    const bi = nearBarePedCount * 4;
                    nearBarePeds[bi] = _jointPos.x;
                    nearBarePeds[bi + 1] = _jointPos.y + 0.355 * s;
                    nearBarePeds[bi + 2] = _jointPos.z;
                    nearBarePeds[bi + 3] = s;
                    nearBarePedCount++;
                }
            }

            // 3. Articulated Legs via Exact 2-Bone Analytical IK (per-foot ground height, zero slide, zero curb clipping)
            const L1 = 0.42 * s;
            const L2 = 0.41 * s;
            const maxReach = (L1 + L2) * 0.994;

            for (let legIdx = 0; legIdx < 2; legIdx++) {
                const side = legIdx === 0 ? -1 : 1;
                const phase = stride + legIdx * Math.PI;
                const u = ((phase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);

                let footLocalZ;
                let footLift;
                let anklePitch;
                if (u < Math.PI) {
                    // Stance phase: foot planted flat on ground, moving backward at exact body speed
                    const st = u / Math.PI;
                    footLocalZ = (1 - 2 * st) * strideAmp * wb;
                    footLift = 0;
                    anklePitch = 0;
                } else {
                    // Swing phase: smooth arc off ground and forward to next heel strike
                    const sw = (u - Math.PI) / Math.PI;
                    footLocalZ = -Math.cos(sw * Math.PI) * strideAmp * wb;
                    const lift = Math.sin(sw * Math.PI);
                    footLift = lift * 0.13 * s * wb;
                    anklePitch = lift * 0.20 * wb;
                }

                // Hip joint in world space (un-twisted yaw alignment for sagittal leg plane)
                const hipX = actorX + p.headingZ * (side * 0.115 * s);
                const hipZ = actorZ - p.headingX * (side * 0.115 * s);
                const hipY = _torsoPos.y - 0.03 * s;

                // Evaluate per-foot ground elevation so boots never clip curbs
                const footWorldX = hipX + p.headingX * footLocalZ;
                const footWorldZ = hipZ + p.headingZ * footLocalZ;
                const ankleGroundY = getGroundHeight(footWorldX, footWorldZ) + 0.10 * s;
                const footWorldY = ankleGroundY + footLift;

                const dy = Math.max(0.12 * s, hipY - footWorldY);
                const dz = footLocalZ;
                const dist = Math.min(maxReach, Math.max(0.15 * s, Math.hypot(dz, dy)));
                const cosKnee = THREE.MathUtils.clamp((L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -1, 1);
                const kneeBend = Math.PI - Math.acos(cosKnee);
                const cosAlpha = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
                const hipFlex = Math.atan2(dz, dy) + Math.acos(cosAlpha);

                _jointPos.set(hipX, hipY, hipZ);
                _pedEuler.set(-hipFlex, p.yaw, 0, "YXZ");
                _limbQuat.setFromEuler(_pedEuler);
                _mat.compose(_jointPos, _limbQuat, _pedScale);
                pedThighs.setMatrixAt(count * 2 + legIdx, _mat);
                pedThighs.setColorAt(count * 2 + legIdx, p.pants);

                _offset.set(0, -L1, 0).applyQuaternion(_limbQuat);
                _childPos.copy(_jointPos).add(_offset);
                _pedEuler.set(-hipFlex + kneeBend, p.yaw, 0, "YXZ");
                _pedQuat.setFromEuler(_pedEuler);
                _mat.compose(_childPos, _pedQuat, _pedScale);
                pedCalves.setMatrixAt(count * 2 + legIdx, _mat);
                pedCalves.setColorAt(count * 2 + legIdx, p.pants);

                _offset.set(0, -L2, 0).applyQuaternion(_pedQuat);
                _footPos.copy(_childPos).add(_offset);
                if (_footPos.y < ankleGroundY) _footPos.y = ankleGroundY;
                _pedEuler.set(anklePitch, p.yaw, 0, "YXZ");
                _pedQuat.setFromEuler(_pedEuler);
                _mat.compose(_footPos, _pedQuat, _pedScale);
                pedFeet.setMatrixAt(count * 2 + legIdx, _mat);
            }

            // 4. Articulated Arms (Left & Right: Shoulder -> Upper Arm -> Elbow -> Forearm/Hand)
            for (let armIdx = 0; armIdx < 2; armIdx++) {
                const side = armIdx === 0 ? -1 : 1;
                const holdingUmbrella = armIdx === 1 && p.hasUmbrella;
                let armPitch;
                let armRoll;
                let elbowBend;

                if (holdingUmbrella) {
                    // Right arm raised naturally forward/upward to grip umbrella handle
                    armPitch = 0.44 + Math.sin(stride) * 0.055 * wb + windGust * 0.45;
                    armRoll = -0.14 + Math.cos(stride) * 0.03 * wb;
                    elbowBend = 1.02 + Math.cos(stride) * 0.05 * wb;
                } else {
                    // Natural counter-swinging arm opposite to same-side leg
                    const armPhase = stride + (armIdx === 0 ? Math.PI : 0);
                    armPitch = Math.sin(armPhase) * 0.42 * wb;
                    armRoll = side * (-0.09 - 0.03 * wb);
                    elbowBend = (0.16 + Math.max(0, Math.sin(armPhase)) * 0.34) * wb + 0.08;
                }

                _offset.set(side * 0.255 * s, 0.51 * s, 0).applyQuaternion(_torsoQuat);
                _jointPos.copy(_torsoPos).add(_offset);
                _pedEuler.set(-armPitch, p.yaw + torsoTwist, armRoll, "YXZ");
                _limbQuat.setFromEuler(_pedEuler);
                _mat.compose(_jointPos, _limbQuat, _pedScale);
                pedUpperArms.setMatrixAt(count * 2 + armIdx, _mat);
                pedUpperArms.setColorAt(count * 2 + armIdx, p.coat);

                _offset.set(0, -0.30 * s, 0).applyQuaternion(_limbQuat);
                _childPos.copy(_jointPos).add(_offset);
                _pedEuler.set(-armPitch - elbowBend, p.yaw + torsoTwist, armRoll * 0.5, "YXZ");
                _pedQuat.setFromEuler(_pedEuler);
                _mat.compose(_childPos, _pedQuat, _pedScale);
                pedForearms.setMatrixAt(count * 2 + armIdx, _mat);
                pedForearms.setColorAt(count * 2 + armIdx, p.coat);

                // 5. Swaying Umbrella anchored directly to right hand
                if (holdingUmbrella) {
                    _offset.set(0, -0.31 * s, 0).applyQuaternion(_pedQuat);
                    _handPos.copy(_childPos).add(_offset);

                    const umbPitch = 0.07 + Math.sin(stride) * 0.055 * wb + windGust * 0.85;
                    const umbRoll = -0.10 + Math.cos(stride) * 0.065 * wb + windGust * 1.15;
                    const umbYaw = p.yaw + Math.sin(stride) * 0.06 * wb + windGust * 0.5;
                    _pedEuler.set(umbPitch, umbYaw, umbRoll, "YXZ");
                    _umbQuat.setFromEuler(_pedEuler);

                    _mat.compose(_handPos, _umbQuat, _pedScale);
                    umbrellaShafts.setMatrixAt(umbCount, _mat);
                    umbrellaShafts.setColorAt(umbCount, p.umbrella);

                    _offset.set(0, 1.12 * s, 0).applyQuaternion(_umbQuat);
                    _canopyPos.copy(_handPos).add(_offset);
                    _mat.compose(_canopyPos, _umbQuat, _pedScale);
                    umbrellaCanopies.setMatrixAt(umbCount, _mat);
                    umbrellaCanopies.setColorAt(umbCount, p.umbrella);
                    umbCount++;

                    // Cache nearby umbrellas with actual tilted up-normal for curved-dome raindrop deflection
                    const dz = cameraZ - _canopyPos.z;
                    if (nearUmbrellaCount < MAX_NEAR_UMBRELLAS && dz > -8 && dz < 42 && Math.abs(_canopyPos.x - cameraX) < 24) {
                        _umbUp.set(0, 1, 0).applyQuaternion(_umbQuat);
                        const ui = nearUmbrellaCount * 7;
                        nearUmbrellas[ui] = _canopyPos.x;
                        nearUmbrellas[ui + 1] = _canopyPos.y;
                        nearUmbrellas[ui + 2] = _canopyPos.z;
                        nearUmbrellas[ui + 3] = 0.96 * s;
                        nearUmbrellas[ui + 4] = _umbUp.x;
                        nearUmbrellas[ui + 5] = _umbUp.y;
                        nearUmbrellas[ui + 6] = _umbUp.z;
                        nearUmbrellaCount++;
                    }
                }
            }
            count++;
        }
        for (let i = 0; i < pedSingleBatches.length; i++) finishBatch(pedSingleBatches[i], count);
        for (let i = 0; i < pedPairBatches.length; i++) finishBatch(pedPairBatches[i], count * 2);
        finishBatch(umbrellaShafts, umbCount);
        finishBatch(umbrellaCanopies, umbCount);
    }

    function updateVehicles(dt, actors, batches, airborne) {
        let count = 0;
        if (!airborne) nearCarCount = 0;
        for (let i = 0; i < actors.length; i++) {
            const vehicle = actors[i];
            if (airborne) advanceAirLane(vehicle, dt);
            else locateGroundActor(vehicle);
            if (!actorInView(actorX, actorZ)) continue;

            const weave = airborne ? Math.sin(elapsed * 0.56 + vehicle.phase) : 0;
            const sway = weave * 4.2;
            const x = actorX + vehicle.headingZ * sway;
            const z = actorZ - vehicle.headingX * sway;
            const height = airborne ? vehicle.altitude + Math.sin(elapsed * 0.42 + vehicle.phase) * 3.1
                : 0.79 + (vehicle.parked ? Math.sin(elapsed * 1.4 + vehicle.phase) * 0.055 : 0);
            const yaw = vehicle.yaw + weave * 0.052;
            placeActor(x, height, z, yaw, weave * 0.047, weave * 0.13);
            if (!airborne && !vehicle.parked) {
                dummy.scale.setScalar(0.87);
                dummy.updateMatrix();
            }
            for (let j = 0; j < batches.length; j++) batches[j].setMatrixAt(count, dummy.matrix);
            batches[0].setColorAt(count, vehicle.paint);

            if (!airborne) {
                const brake = vehicle.parked ? 0.30 : 1 - Math.min(1, vehicle.speed / 5.4);
                batches[5].setColorAt(count, tmpColor.setRGB(1.54 + brake * 1.32, 0.045 + brake * 0.045, 0.095));
                dummy.rotation.set(0, yaw, 0);
                dummy.position.set(x + vehicle.headingX * 6.4, 0.046, z + vehicle.headingZ * 6.4);
                dummy.scale.set(5.8, 1, 11.2);
                dummy.updateMatrix();
                carHeadPools.setMatrixAt(count, dummy.matrix);
                dummy.position.set(x - vehicle.headingX * 3.65, 0.046, z - vehicle.headingZ * 3.65);
                dummy.scale.set(4.5, 1, 4.9);
                dummy.updateMatrix();
                carTailPools.setMatrixAt(count, dummy.matrix);

                const carScale = vehicle.parked ? 1.0 : 0.87;
                const roofY = height + 1.91 * carScale;
                const pi = i * 6;
                carWorldPose[pi] = x;
                carWorldPose[pi + 1] = height;
                carWorldPose[pi + 2] = z;
                carWorldPose[pi + 3] = vehicle.headingX;
                carWorldPose[pi + 4] = vehicle.headingZ;
                carWorldPose[pi + 5] = carScale;

                const dz = cameraZ - z;
                if (nearCarCount < MAX_NEAR_CARS && dz > -10 && dz < 58 && Math.abs(x - cameraX) < 26) {
                    const ci = nearCarCount * 8;
                    nearCars[ci] = x;
                    nearCars[ci + 1] = z;
                    nearCars[ci + 2] = vehicle.headingX;
                    nearCars[ci + 3] = vehicle.headingZ;
                    nearCars[ci + 4] = vehicle.parked ? 0 : vehicle.speed;
                    nearCars[ci + 5] = roofY;
                    nearCars[ci + 6] = carScale;
                    nearCars[ci + 7] = i;
                    nearCarCount++;
                }
            }
            count++;
        }
        for (let i = 0; i < batches.length; i++) finishBatch(batches[i], count);
        if (!airborne) {
            finishBatch(carHeadPools, count);
            finishBatch(carTailPools, count);
        }
    }

    let elapsed = 0;
    let lastTime = performance.now();
    let rafId = 0;
    let frameCount = 0;
    let disposed = false;

    function teardown() {
        if (disposed) return;
        disposed = true;
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
        }
        document.documentElement.removeAttribute("data-city3d");
        for (const batch of [
            pedCoats, pedHead, pedUpperArms, pedForearms, pedThighs, pedCalves, pedFeet,
            umbrellaShafts, umbrellaCanopies, rainRipples, rainSplashes, umbrellaDrips, carWake,
        ]) batch.dispose();
        for (const geo of [
            pedModel.torso, pedModel.head, pedModel.upperArm, pedModel.forearm,
            pedModel.thigh, pedModel.calf, pedModel.foot,
            umbrellaModel.shaft, umbrellaModel.canopy,
            rippleGeo, splashGeo, dripGeo, wakeGeo,
        ]) geo.dispose();
        const disposedTex = new Set();
        for (const mat of [coatMat, pantsMat, bootMat, skinMat, shaftMat, canopyMat, rippleMat, splashMat, dripMat, wakeMat]) {
            for (const tex of [mat.map, mat.roughnessMap, mat.bumpMap]) {
                if (tex && !disposedTex.has(tex)) {
                    disposedTex.add(tex);
                    tex.dispose();
                }
            }
            mat.dispose();
        }
        if (window.TuneAmpCity) window.TuneAmpCity = null;
        passes.dispose();
        renderer.dispose();
        REDUCED_MOTION.removeEventListener("change", onMotionChange);
        window.removeEventListener("resize", onResize);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        canvas.removeEventListener("webglcontextlost", onContextLost);
    }

    rebuildGridAround(Math.round(cameraZ / CELL_SIZE));

    function tick(now) {
        if (REDUCED_MOTION.matches) {
            document.documentElement.removeAttribute("data-city3d");
            rafId = 0;
            return;
        }
        if (disposed || document.hidden) {
            rafId = 0;
            return;
        }

        const dt = THREE.MathUtils.clamp((now - lastTime) / 1000, 0, 0.05);
        lastTime = now;
        elapsed += dt;
        frameCount++;

        sampleAudio(dt);
        const { bass, mid, treble } = smoothAudio;

        const cruiseSpeed = 6.4 + bass * 1.35;
        advanceCamera(dt, cruiseSpeed);

        // Keep sky dome & directional street light centered on camera
        skyDome.position.set(cameraX, 0, cameraZ);
        keyLight.position.set(cameraX - 70, 160, cameraZ + 40);
        streetBounce.position.set(cameraX, 26, cameraZ - 60);
        streetMist.position.z = cameraZ;
        streetMist.material.uniforms.time.value = elapsed;
        weatherTime.value = elapsed;

        // Recycle static 2D city grid whenever camera enters a new grid cell
        const curGz = Math.round(cameraZ / CELL_SIZE);
        if (curGz !== lastGridZ) rebuildGridAround(curGz);

        // Subtle atmospheric audio reactivity
        streetBounce.intensity = 0.39 + bass * 0.22;
        scene.fog.density = FOG_DENSITY - (bass * 0.53 + mid * 0.35 + treble * 0.12) * FOG_AUDIO_RANGE;
        facades.update(bass, mid, treble);

        // Blinking rooftop aviation beacons
        for (let i = 0; i < beaconWorldPositions.length; i++) {
            const b = beaconWorldPositions[i];
            const pulse = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * b.speed + b.phase), 3);
            const scale = 0.65 + pulse * 0.7;
            dummy.position.set(b.x, b.y, b.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(scale, scale, scale);
            dummy.updateMatrix();
            beacons.setMatrixAt(i, dummy.matrix);
            tmpColor.setHex(b.isAmber ? 0xff9a3c : 0xff3b3b).multiplyScalar(0.55 + pulse * 0.9);
            beacons.setColorAt(i, tmpColor);
        }
        beacons.instanceMatrix.needsUpdate = true;
        if (beacons.instanceColor) beacons.instanceColor.needsUpdate = true;

        traffic.step(elapsed, dt);
        junctionSignals.update(elapsed);
        updatePedestrians(dt);
        updateVehicles(dt, groundCarData, carBatches, false);
        updateVehicles(dt, spinnerData, spinnerBatches, true);
        spinnerHeadMat.color.setRGB(1.50 + treble * 0.21, 2.28 + treble * 0.14, 3.08);

        // Advertising Blimps & Sweeping Searchlights
        for (let i = 0; i < blimps.length; i++) {
            const blimp = blimps[i];
            blimp.group.position.x = wrapAround(
                blimp.group.position.x + Math.sin(blimp.cfg.yaw) * blimp.cfg.speed * dt,
                cameraX,
                260,
            );
            blimp.group.position.z = wrapAround(
                blimp.group.position.z + Math.cos(blimp.cfg.yaw) * blimp.cfg.speed * dt,
                cameraZ - 295,
                435,
            );
            blimp.group.position.y = blimp.cfg.y + Math.sin(elapsed * 0.4 + blimp.phase) * 2.0;
            blimp.billboardMat.opacity = Math.min(1, 0.88 + mid * 0.22);
            blimp.lightMat.opacity = 0.24 + mid * 0.22;

            blimp.coneA.rotation.z = Math.sin(elapsed * 0.65 + blimp.phase) * 0.42;
            blimp.coneA.rotation.x = Math.cos(elapsed * 0.45 + blimp.phase) * 0.18;
            blimp.coneB.rotation.z = Math.sin(elapsed * 0.55 + blimp.phase + 1.8) * 0.45;
            blimp.coneB.rotation.x = Math.cos(elapsed * 0.38 + blimp.phase + 1.1) * 0.16;
        }

        // Falling Rain Streaks wrapped around camera XZ + Surface Deflection & Impacts
        rainMat.opacity = 0.25 + treble * 0.14;
        const posAttr = rainGeo.getAttribute("position");
        const arr = posAttr.array;
        const windX = -3.4 * dt;
        const camForwardMin = -42;
        const camForwardMax = 6;

        for (let i = 0; i < rainCount; i++) {
            let rx = rainRelX[i] + windX;
            const prevY = rainRelY[i];
            let ry = prevY - rainSpeeds[i] * dt;
            let rz = rainRelZ[i];

            const wx = cameraX + rx;
            const wz = cameraZ + rz;
            let hitSurface = false;

            // Check deflection/culling against nearby tilted umbrella domes, bare pedestrians & car roofs
            if (rz > camForwardMin && rz < camForwardMax && ry < 3.8 && prevY > 1.0) {
                for (let u = 0; u < nearUmbrellaCount; u++) {
                    const ui = u * 7;
                    const ux = nearUmbrellas[ui];
                    const uy = nearUmbrellas[ui + 1];
                    const uz = nearUmbrellas[ui + 2];
                    const ur = nearUmbrellas[ui + 3];
                    const upX = nearUmbrellas[ui + 4];
                    const upY = nearUmbrellas[ui + 5];
                    const upZ = nearUmbrellas[ui + 6];
                    const vx = wx - ux;
                    const vy = ry - uy;
                    const prevVy = prevY - uy;
                    const vz = wz - uz;
                    const localCurrY = vx * upX + vy * upY + vz * upZ;
                    const localPrevY = vx * upX + prevVy * upY + vz * upZ;
                    const r2 = vx * vx + vy * vy + vz * vz - localCurrY * localCurrY;
                    if (r2 < ur * ur) {
                        const domeY = 0.16 - 0.42 * (r2 / (ur * ur));
                        if (localCurrY <= domeY + 0.08 && localPrevY >= domeY - 0.12) {
                            const corr = domeY - localCurrY;
                            spawnSplash(wx + upX * corr, ry + upY * corr, wz + upZ * corr, 0.55 + rand() * 0.35, 0.78, 0.96, 1.0);
                            hitSurface = true;
                            break;
                        }
                    }
                }
                if (!hitSurface) {
                    for (let b = 0; b < nearBarePedCount; b++) {
                        const bi = b * 4;
                        const headY = nearBarePeds[bi + 1];
                        if (ry <= headY + 0.12 && prevY >= headY - 0.38) {
                            const dx = wx - nearBarePeds[bi];
                            const dz = wz - nearBarePeds[bi + 2];
                            const br = 0.34 * nearBarePeds[bi + 3];
                            if (dx * dx + dz * dz < br * br) {
                                spawnSplash(wx, headY + 0.02, wz, 0.42 + rand() * 0.25, 0.76, 0.94, 1.0);
                                hitSurface = true;
                                break;
                            }
                        }
                    }
                }
                if (!hitSurface) {
                    for (let c = 0; c < nearCarCount; c++) {
                        const ci = c * 8;
                        const roofY = nearCars[ci + 5];
                        if (ry <= roofY + 0.12 && prevY >= roofY - 0.45) {
                            const dx = wx - nearCars[ci];
                            const dz = wz - nearCars[ci + 1];
                            const hx = nearCars[ci + 2];
                            const hz = nearCars[ci + 3];
                            const cs = nearCars[ci + 6];
                            const carIdx = nearCars[ci + 7];
                            const localZ = (dx * hx + dz * hz) / cs;
                            const localX = (dx * hz - dz * hx) / cs;
                            if (Math.abs(localX) < 0.44 && localZ > -1.12 && localZ < 0.28) {
                                spawnSplash(localX, 1.915, localZ, 0.60 + rand() * 0.35, 0.78, 0.95, 1.0, carIdx);
                                spawnRipple(localX, 1.912, localZ, 0.45 + rand() * 0.22, 0.72, 0.92, 1.0, carIdx);
                                hitSurface = true;
                                break;
                            }
                        }
                    }
                }
            }

            const groundY = getGroundHeight(wx, wz);

            if (hitSurface || ry < groundY) {
                if (!hitSurface && rz > -46 && rz < 4 && Math.abs(rx) < 24) {
                    spawnRipple(wx, groundY + 0.035, wz, 0.65 + rand() * 0.55);
                    if (rand() < 0.75) {
                        spawnSplash(wx, groundY + 0.03, wz, 0.7 + rand() * 0.5);
                    }
                }
                ry = rainHeight;
                rx = (rand() - 0.5) * rainHalf * 2;
                rz = (rand() - 0.5) * rainHalf * 2;
            }
            if (rx < -rainHalf) rx += rainHalf * 2;
            else if (rx > rainHalf) rx -= rainHalf * 2;

            rainRelX[i] = rx;
            rainRelY[i] = ry;
            rainRelZ[i] = rz;

            const nwx = cameraX + rx;
            const nwz = cameraZ + rz;
            const len = rainLengths[i];
            const idx = i * 6;
            arr[idx] = nwx;
            arr[idx + 1] = ry;
            arr[idx + 2] = nwz;
            arr[idx + 3] = nwx - 0.3;
            arr[idx + 4] = ry - len;
            arr[idx + 5] = nwz;
        }
        posAttr.needsUpdate = true;

        // Ambient surface-reactive rain spawning: umbrella rim drips, bare pedestrians, car roofs & wake, actual awnings
        for (let u = 0; u < nearUmbrellaCount; u++) {
            const ui = u * 7;
            const ux = nearUmbrellas[ui];
            const uy = nearUmbrellas[ui + 1];
            const uz = nearUmbrellas[ui + 2];
            const ur = nearUmbrellas[ui + 3];
            const upX = nearUmbrellas[ui + 4];
            const upY = nearUmbrellas[ui + 5];
            const upZ = nearUmbrellas[ui + 6];
            if (rand() < dt * 9.5) {
                const ang = rand() * Math.PI * 2;
                const frac = rand() * 0.85;
                const rad = frac * ur;
                const domeY = 0.16 - 0.42 * frac * frac;
                spawnSplash(
                    ux + Math.cos(ang) * rad + upX * domeY,
                    uy + upY * domeY,
                    uz + Math.sin(ang) * rad + upZ * domeY,
                    0.5 + rand() * 0.35, 0.82, 0.96, 1.0,
                );
            }
            if (rand() < dt * 7.5) {
                const ang = rand() * Math.PI * 2;
                spawnDrip(
                    ux + Math.cos(ang) * ur * 0.96 - upX * 0.24,
                    uy - upY * 0.24,
                    uz + Math.sin(ang) * ur * 0.96 - upZ * 0.24,
                    Math.cos(ang) * 0.25 - 0.35,
                    -0.4 - rand() * 0.8,
                    Math.sin(ang) * 0.25,
                );
            }
        }

        for (let b = 0; b < nearBarePedCount; b++) {
            if (rand() < dt * 4.5) {
                const bi = b * 4;
                const ang = rand() * Math.PI * 2;
                const r = rand() * 0.24 * nearBarePeds[bi + 3];
                spawnSplash(
                    nearBarePeds[bi] + Math.cos(ang) * r,
                    nearBarePeds[bi + 1] + 0.02,
                    nearBarePeds[bi + 2] + Math.sin(ang) * r,
                    0.42 + rand() * 0.22, 0.76, 0.94, 1.0,
                );
            }
        }

        for (let c = 0; c < nearCarCount; c++) {
            const ci = c * 8;
            const cx = nearCars[ci];
            const cz = nearCars[ci + 1];
            const hx = nearCars[ci + 2];
            const hz = nearCars[ci + 3];
            const spd = nearCars[ci + 4];
            const carIdx = nearCars[ci + 7];
            if (rand() < dt * 11.0) {
                // Constrain roof splashes/ripples to the flat roof crown region so they sit flush
                const lx = (rand() - 0.5) * 0.84;
                const lz = -1.10 + rand() * 1.35;
                spawnSplash(lx, 1.915, lz, 0.62 + rand() * 0.35, 0.78, 0.95, 1.0, carIdx);
                spawnRipple(lx, 1.912, lz, 0.42 + rand() * 0.22, 0.72, 0.92, 1.0, carIdx);
            }
            if (spd > 1.8 && rand() < dt * Math.min(28, spd * 2.4)) {
                const side = rand() < 0.5 ? -0.95 : 0.95;
                const wx = cx - hx * 2.4 + hz * side;
                const wz = cz - hz * 2.4 - hx * side;
                spawnWake(
                    wx,
                    0.18,
                    wz,
                    -hx * spd * 0.22 + (rand() - 0.5) * 0.8,
                    0.8 + rand() * 1.1,
                    -hz * spd * 0.22 + (rand() - 0.5) * 0.8,
                    0.9 + Math.min(1.1, spd * 0.08),
                );
            }
        }

        // Building awnings sampled directly from placed facade canopy bays (zero open-air spawns)
        if (placedAwningCount > 0) {
            const awningSpawns = Math.max(1, Math.round(dt * 42));
            for (let a = 0; a < awningSpawns; a++) {
                const idx = Math.floor(rand() * placedAwningCount);
                const bayZ = placedAwningZ[idx];
                const dz = cameraZ - bayZ;
                if (dz < -6 || dz > 48) continue;
                const side = placedAwningSide[idx];
                // Each bay has 3 canopy shells spanning [-8.59, +8.59] along Z around bayZ
                const az = bayZ + (rand() - 0.5) * 16.4;
                const theta = (0.12 + rand() * 0.76) * Math.PI * 0.52;
                const localDepth = 0.5 + Math.cos(theta) * 2.20;
                const ax = side * (13.13 - localDepth);
                const ay = SIDEWALK_HEIGHT + 6.46 - Math.sin(theta) * 1.60 + 0.04;
                const warm = rand() < 0.45;
                spawnSplash(ax, ay, az, 0.72 + rand() * 0.48, warm ? 1.0 : 0.68, warm ? 0.88 : 0.95, warm ? 0.72 : 1.0);
            }
        }

        // Update pooled concentric water ripples (supporting both world-fixed and car-attached roof ripples)
        let activeRipples = 0;
        for (let i = 0; i < RIPPLE_POOL; i++) {
            if (rippleAge[i] <= 0) continue;
            rippleAge[i] += dt;
            const t = rippleAge[i] / rippleLife[i];
            if (t >= 1) {
                rippleAge[i] = 0;
                continue;
            }
            const sc = (0.16 + t * 0.84) * rippleMaxScale[i];
            const fade = (1 - t) * (1 - t);
            const ci = rippleCarIdx[i];
            if (ci >= 0) {
                const pi = ci * 6;
                const cs = carWorldPose[pi + 5];
                const hx = carWorldPose[pi + 3];
                const hz = carWorldPose[pi + 4];
                const lx = rippleX[i] * cs;
                const lz = rippleZ[i] * cs;
                dummy.position.set(
                    carWorldPose[pi] + hx * lz + hz * lx,
                    carWorldPose[pi + 1] + rippleY[i] * cs,
                    carWorldPose[pi + 2] + hz * lz - hx * lx,
                );
            } else {
                dummy.position.set(rippleX[i], rippleY[i], rippleZ[i]);
            }
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(sc, 1, sc);
            dummy.updateMatrix();
            rainRipples.setMatrixAt(activeRipples, dummy.matrix);
            rainRipples.setColorAt(activeRipples, rainFxColor.setRGB(rippleR[i] * fade, rippleG[i] * fade, rippleB[i] * fade));
            activeRipples++;
        }
        finishBatch(rainRipples, activeRipples);

        // Update pooled raindrop impact crown splashes (supporting both world-fixed and car-attached roof splashes)
        let activeSplashes = 0;
        for (let i = 0; i < SPLASH_POOL; i++) {
            if (splashAge[i] <= 0) continue;
            splashAge[i] += dt;
            const t = splashAge[i] / splashLife[i];
            if (t >= 1) {
                splashAge[i] = 0;
                continue;
            }
            const sc = splashScale[i] * (0.45 + Math.sin(t * Math.PI) * 0.75);
            const fade = 1 - t;
            const ci = splashCarIdx[i];
            if (ci >= 0) {
                const pi = ci * 6;
                const cs = carWorldPose[pi + 5];
                const hx = carWorldPose[pi + 3];
                const hz = carWorldPose[pi + 4];
                const lx = splashX[i] * cs;
                const lz = splashZ[i] * cs;
                dummy.position.set(
                    carWorldPose[pi] + hx * lz + hz * lx,
                    carWorldPose[pi + 1] + splashY[i] * cs,
                    carWorldPose[pi + 2] + hz * lz - hx * lx,
                );
            } else {
                dummy.position.set(splashX[i], splashY[i], splashZ[i]);
            }
            dummy.rotation.set(0, splashYaw[i], 0);
            dummy.scale.set(sc, sc * (0.7 + t * 0.6), sc);
            dummy.updateMatrix();
            rainSplashes.setMatrixAt(activeSplashes, dummy.matrix);
            rainSplashes.setColorAt(activeSplashes, rainFxColor.setRGB(splashR[i] * fade, splashG[i] * fade, splashB[i] * fade));
            activeSplashes++;
        }
        finishBatch(rainSplashes, activeSplashes);

        // Update pooled umbrella rim shedding droplets (using true roadway/sidewalk ground elevation)
        let activeDrips = 0;
        for (let i = 0; i < DRIP_POOL; i++) {
            if (!dripActive[i]) continue;
            dripVy[i] -= 14.5 * dt;
            dripX[i] += dripVx[i] * dt;
            dripY[i] += dripVy[i] * dt;
            dripZ[i] += dripVz[i] * dt;
            const dripGround = getGroundHeight(dripX[i], dripZ[i]);
            if (dripY[i] <= dripGround) {
                dripActive[i] = 0;
                spawnRipple(dripX[i], dripGround + 0.035, dripZ[i], 0.45 + rand() * 0.25);
                continue;
            }
            dummy.position.set(dripX[i], dripY[i], dripZ[i]);
            dummy.rotation.set(0, 0, 0.08);
            dummy.scale.set(1, 1 + Math.min(1.2, -dripVy[i] * 0.14), 1);
            dummy.updateMatrix();
            umbrellaDrips.setMatrixAt(activeDrips, dummy.matrix);
            umbrellaDrips.setColorAt(activeDrips, rainFxColor.setRGB(dripR[i], dripG[i], dripB[i]));
            activeDrips++;
        }
        finishBatch(umbrellaDrips, activeDrips);

        // Update pooled car wet road spray / wake
        let activeWake = 0;
        for (let i = 0; i < WAKE_POOL; i++) {
            if (wakeAge[i] <= 0) continue;
            wakeAge[i] += dt;
            const t = wakeAge[i] / wakeLife[i];
            if (t >= 1) {
                wakeAge[i] = 0;
                continue;
            }
            wakeX[i] += wakeVx[i] * dt;
            wakeY[i] += wakeVy[i] * dt;
            wakeZ[i] += wakeVz[i] * dt;
            wakeVy[i] *= Math.max(0, 1 - dt * 2.4);
            const sc = wakeScale[i] * (0.55 + t * 1.15);
            const fade = Math.sin(t * Math.PI) * 0.72;
            dummy.position.set(wakeX[i], wakeY[i], wakeZ[i]);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(sc, sc * 0.85, sc);
            dummy.updateMatrix();
            carWake.setMatrixAt(activeWake, dummy.matrix);
            carWake.setColorAt(activeWake, rainFxColor.setRGB(0.62 * fade, 0.86 * fade, 0.96 * fade));
            activeWake++;
        }
        finishBatch(carWake, activeWake);

        passes.render(bass * 0.45 + mid * 0.43 + treble * 0.12);
        if (!document.documentElement.dataset.city3d) document.documentElement.dataset.city3d = "true";
        rafId = requestAnimationFrame(tick);
    }

    function start() {
        if (!disposed && !rafId && !document.hidden && !REDUCED_MOTION.matches) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(tick);
        }
    }

    function onResize() {
        if (disposed) return;
        const w = window.innerWidth;
        const h = Math.max(window.innerHeight, 1);
        camera.aspect = w / h;
        camera.fov = camera.aspect < 1 ? 70 : 55;
        camera.filmOffset = camera.aspect < 1 ? 1.3 : 7.1;
        actorViewSlope = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect + 0.14;
        camera.updateProjectionMatrix();
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(w, h, false);
        passes.resize();
    }

    function onVisibilityChange() {
        if (disposed) return;
        if (document.hidden) {
            if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = 0;
            }
        } else {
            start();
        }
    }

    function onMotionChange(event) {
        if (event.matches) {
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            document.documentElement.removeAttribute("data-city3d");
        } else {
            start();
        }
    }

    function onContextLost(event) {
        event.preventDefault();
        teardown();
    }

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    canvas.addEventListener("webglcontextlost", onContextLost);
    REDUCED_MOTION.addEventListener("change", onMotionChange);

    window.TuneAmpCity = {
        setAudioSource(bands) {
            audioBands = bands;
        },
        setMetrics(bass, mid, treble) {
            if (bass == null) {
                manualMetrics = null;
            } else {
                manualMetrics = {
                    bass: Math.max(0, Math.min(1, Number(bass) || 0)),
                    mid: Math.max(0, Math.min(1, Number(mid) || 0)),
                    treble: Math.max(0, Math.min(1, Number(treble) || 0)),
                };
            }
        },
        setCameraPreset(preset) {
            cameraPreset = preset || null;
        },
        getDebugState() {
            return {
                active: !disposed && !REDUCED_MOTION.matches,
                frameCount,
                audio: { ...smoothAudio },
                windowBands: windowBands.value.toArray(),
                blimpCount: blimps.length,
                rainCount,
                activeRipples: rainRipples.count,
                activeSplashes: rainSplashes.count,
                activeDrips: umbrellaDrips.count,
                activeCarWake: carWake.count,
                pedestrianCount: pedData.length,
                groundCarCount: groundCarData.length,
                spinnerCount: spinnerData.length,
                visiblePedestrians: pedCoats.count,
                visibleUmbrellas: umbrellaCanopies.count,
                visibleGroundCars: carBatches[0].count,
                visibleSpinners: spinnerBatches[0].count,
                cameraX,
                cameraZ,
                cameraHeight: camera.position.y,
                cameraYaw: Math.atan2(camera.matrixWorld.elements[8], camera.matrixWorld.elements[10]),
                navMode: "straight",
                gridRow: lastGridZ,
                gridForwardHorizon: cameraZ - (lastGridZ - GRID_FORWARD) * CELL_SIZE,
                fogExtinctionDistance: FOG_EXTINCTION,
                cameraFar: camera.far,
            };
        },
    };

    onResize();
    start();
}

initCity();
