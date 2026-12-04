import * as THREE from "/vendor/three.module.min.js";

const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");
const HORIZON_COLOR = "#07151b";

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

    // Worn double-yellow center line
    dCtx.fillStyle = "rgba(218, 168, 66, 0.72)";
    dCtx.fillRect(w * 0.5 - 7, 0, 4, h);
    dCtx.fillRect(w * 0.5 + 3, 0, 4, h);

    // Crisp white dashed lane dividers (between inner and outer lanes)
    dCtx.fillStyle = "rgba(210, 218, 224, 0.62)";
    for (let y = 16; y < h; y += 64) {
        dCtx.fillRect(w * 0.26 - 2, y, 4, 30);
        dCtx.fillRect(w * 0.74 - 2, y, 4, 30);
    }

    // Solid white edge lines inside gutters
    dCtx.fillStyle = "rgba(185, 194, 200, 0.45)";
    dCtx.fillRect(22, 0, 3, h);
    dCtx.fillRect(w - 25, 0, 3, h);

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

    // Zebra crosswalks on all 4 sides of the intersection
    const stripeW = 20;
    const stripeGap = 18;
    const stripeLen = 58;
    const margin = 44;

    dCtx.fillStyle = "rgba(214, 222, 228, 0.68)";
    // North & South crosswalks
    for (let x = margin; x < w - margin - stripeW; x += stripeW + stripeGap) {
        dCtx.fillRect(x, 14, stripeW, stripeLen);
        dCtx.fillRect(x, h - 14 - stripeLen, stripeW, stripeLen);
    }
    // West & East crosswalks
    for (let y = margin; y < h - margin - stripeW; y += stripeW + stripeGap) {
        dCtx.fillRect(14, y, stripeLen, stripeW);
        dCtx.fillRect(w - 14 - stripeLen, y, stripeLen, stripeW);
    }

    // Stop bars
    dCtx.fillStyle = "rgba(220, 226, 232, 0.55)";
    dCtx.fillRect(w * 0.5, 4, w * 0.44, 6);
    dCtx.fillRect(w * 0.06, h - 10, w * 0.44, 6);
    dCtx.fillRect(4, h * 0.06, 6, h * 0.44);
    dCtx.fillRect(w - 10, h * 0.5, 6, h * 0.44);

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

function createAwningTexture() {
    const w = 256;
    const h = 256;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");

    // Weathered corrugated striped awning
    const stripeW = 32;
    for (let x = 0; x < w; x += stripeW) {
        const isWarm = (x / stripeW) % 2 === 0;
        ctx.fillStyle = isWarm ? "#5c261c" : "#1d2c33";
        ctx.fillRect(x, 0, stripeW, h);
        // Corrugation rib shadow & highlight
        ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
        ctx.fillRect(x, 0, 4, h);
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fillRect(x + 4, 0, 3, h);
    }

    // Rain grime streaks along awning slope
    const rand = mulberry32(7701);
    for (let i = 0; i < 45; i++) {
        ctx.fillStyle = `rgba(6, 10, 12, ${(0.12 + rand() * 0.22).toFixed(2)})`;
        ctx.fillRect(rand() * w, rand() * h * 0.6, 3 + rand() * 6, 40 + rand() * 140);
    }

    // Trim stripe along front valance edge
    ctx.fillStyle = "#d9823b";
    ctx.fillRect(0, h - 18, w, 10);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createFoodStallTextures() {
    const w = 512;
    const h = 256;

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w;
    diffCanvas.height = h;
    const dCtx = diffCanvas.getContext("2d");

    const emisCanvas = document.createElement("canvas");
    emisCanvas.width = w;
    emisCanvas.height = h;
    const eCtx = emisCanvas.getContext("2d");

    // Dark metallic stall body
    dCtx.fillStyle = "#161d22";
    dCtx.fillRect(0, 0, w, h);
    eCtx.fillStyle = "#000000";
    eCtx.fillRect(0, 0, w, h);

    // Upper glowing menu board fascia
    const menuGrad = dCtx.createLinearGradient(0, 8, 0, 66);
    menuGrad.addColorStop(0, "#ffcf86");
    menuGrad.addColorStop(1, "#ff8e3c");
    dCtx.fillStyle = menuGrad;
    dCtx.fillRect(14, 10, w - 28, 54);
    eCtx.fillStyle = menuGrad;
    eCtx.fillRect(14, 10, w - 28, 54);

    // Menu board lettering (Japanese + English)
    dCtx.fillStyle = "#1e0d08";
    dCtx.font = "bold 30px sans-serif";
    dCtx.textAlign = "center";
    dCtx.textBaseline = "middle";
    dCtx.fillText("ラーメン  ·  NOODLES  ·  餃子", w * 0.5, 38);

    // Warm glowing interior kitchen window
    const intGrad = dCtx.createLinearGradient(0, 74, 0, 174);
    intGrad.addColorStop(0, "#ffaa4c");
    intGrad.addColorStop(0.55, "#ff7b29");
    intGrad.addColorStop(1, "#703216");
    dCtx.fillStyle = intGrad;
    dCtx.fillRect(20, 74, w - 40, 100);
    eCtx.fillStyle = intGrad;
    eCtx.fillRect(20, 74, w - 40, 100);

    // Hanging noren cloth curtains (split panels over the glowing interior)
    const panels = 5;
    const gap = 8;
    const panelW = (w - 40 - gap * (panels - 1)) / panels;
    for (let i = 0; i < panels; i++) {
        const px = 20 + i * (panelW + gap);
        dCtx.fillStyle = i % 2 === 0 ? "#241922" : "#1c2832";
        dCtx.fillRect(px, 72, panelW, 44);
        eCtx.fillStyle = "rgba(80, 35, 16, 0.45)";
        eCtx.fillRect(px, 72, panelW, 44);

        // Cream noren emblem
        dCtx.strokeStyle = "#f2c994";
        dCtx.lineWidth = 2;
        dCtx.beginPath();
        dCtx.arc(px + panelW * 0.5, 94, 10, 0, Math.PI * 2);
        dCtx.stroke();
    }

    // Hanging glowing paper lanterns at left & right corners
    for (const lx of [44, w - 44]) {
        dCtx.fillStyle = "#ff5a36";
        dCtx.beginPath();
        dCtx.ellipse(lx, 134, 13, 18, 0, 0, Math.PI * 2);
        dCtx.fill();
        eCtx.fillStyle = "#ff6a3d";
        eCtx.beginPath();
        eCtx.ellipse(lx, 134, 13, 18, 0, 0, Math.PI * 2);
        eCtx.fill();
    }

    // Lower tiled / stainless steel counter
    dCtx.fillStyle = "#2b353c";
    dCtx.fillRect(10, 174, w - 20, 12);
    for (let y = 188; y < h - 6; y += 16) {
        for (let x = 14; x < w - 14; x += 24) {
            dCtx.fillStyle = (x + y) % 48 === 0 ? "#1f2a30" : "#182228";
            dCtx.fillRect(x + 1, y + 1, 22, 14);
        }
    }

    const map = new THREE.CanvasTexture(diffCanvas);
    const emissiveMap = new THREE.CanvasTexture(emisCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    return { map, emissiveMap };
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

    // Concentric fabric tension ring & trim along rim
    ctx.fillStyle = "rgba(10, 20, 26, 0.55)";
    ctx.fillRect(0, size - 10, size, 10);
    ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
    ctx.fillRect(0, size - 14, size, 3);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createSmokePuffTexture() {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    // Multi-lobed soft billowing smoke puff
    const puffs = [
        { x: 64, y: 64, r: 44, a: 0.42 },
        { x: 48, y: 58, r: 34, a: 0.34 },
        { x: 80, y: 60, r: 32, a: 0.32 },
        { x: 62, y: 46, r: 30, a: 0.28 },
        { x: 66, y: 78, r: 30, a: 0.26 },
    ];
    for (const p of puffs) {
        const g = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, p.r);
        g.addColorStop(0.0, `rgba(255, 242, 224, ${p.a})`);
        g.addColorStop(0.5, `rgba(210, 228, 236, ${p.a * 0.45})`);
        g.addColorStop(1.0, "rgba(180, 210, 225, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

function createNeonSignTexture(seed, primary, accent, label) {
    const rand = mulberry32(seed);
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#060c10";
    ctx.fillRect(0, 0, 128, 512);

    ctx.strokeStyle = primary;
    ctx.lineWidth = 6;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 18;
    ctx.strokeRect(10, 10, 108, 492);

    ctx.fillStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    ctx.fillRect(24, 28, 80, 10);
    ctx.fillRect(24, 474, 80, 10);

    ctx.fillStyle = primary;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 16;
    ctx.font = "bold 46px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const chars = label.split("");
    const step = 400 / Math.max(chars.length, 1);
    chars.forEach((ch, idx) => {
        const y = 78 + idx * step + step * 0.4;
        ctx.fillText(ch, 64, y);
        if (rand() < 0.35) {
            ctx.fillStyle = accent;
            ctx.fillRect(36, y + 24, 56, 3);
            ctx.fillStyle = primary;
        }
    });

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
    sky.addColorStop(0, "#202c3b");
    sky.addColorStop(0.45, "#456274");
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
function createHull(sections) {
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
    return geometry;
}

function modelBox(w, h, d, x, y, z) {
    return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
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
            for (const z of [-1.94, 1.85]) {
                hardware.push(new THREE.CylinderGeometry(0.535, 0.535, 0.33, 12)
                    .rotateZ(Math.PI * 0.5).translate(side * 1.28, 0.55, z));
                intakes.push(new THREE.CylinderGeometry(0.29, 0.29, 0.35, 10)
                    .rotateZ(Math.PI * 0.5).translate(side * 1.285, 0.55, z));
                armor.push(new THREE.TorusGeometry(0.55, 0.105, 4, 9, Math.PI)
                    .rotateY(Math.PI * 0.5).translate(side * 1.35, 0.55, z));
            }
            hardware.push(modelBox(0.09, 0.22, 1.11, side * 1.34, 0.69, -0.34));
            for (let j = 0; j < 3; j++) {
                intakes.push(modelBox(0.105, 0.09, 0.075, side * 1.39, 0.69, -0.62 + j * 0.20));
            }
        }
    }
    hardware.push(modelBox(spinner ? 1.0 : 1.55, 0.21, 0.21, 0, headY - 0.12, headZ - 0.08));
    hardware.push(modelBox(1.62, 0.22, 0.25, 0, tailY - 0.32, rearZ + 0.09));
    const glass = [canopy];
    if (spinner) glass.push(modelBox(0.36, 0.12, 0.65, 0, -0.455, 0.66));
    return {
        armor: joinModelParts(armor),
        hardware: joinModelParts(hardware),
        intakes: joinModelParts(intakes),
        glass: joinModelParts(glass),
        heads: joinModelParts(heads),
        tails: joinModelParts(tails),
    };
}

function createPedestrianModel() {
    const coat = new THREE.LatheGeometry([
        new THREE.Vector2(0.40, 0.61), new THREE.Vector2(0.43, 0.71),
        new THREE.Vector2(0.29, 1.32), new THREE.Vector2(0.34, 1.62),
        new THREE.Vector2(0.37, 1.75), new THREE.Vector2(0.22, 1.86),
        new THREE.Vector2(0.16, 1.88),
    ], 10).scale(1, 1, 0.74);
    const coatParts = [
        coat,
        new THREE.CylinderGeometry(0.19, 0.23, 0.19, 8, 1, true).translate(0, 1.91, 0),
        new THREE.CylinderGeometry(0.107, 0.143, 0.61, 7).rotateZ(-0.20).translate(-0.38, 1.34, -0.02),
        new THREE.CylinderGeometry(0.105, 0.143, 0.45, 7).rotateZ(0.30).translate(0.38, 1.50, 0.03),
        new THREE.CylinderGeometry(0.084, 0.103, 0.32, 7).rotateX(Math.PI * 0.42).translate(0.43, 1.42, 0.19),
        modelBox(0.43, 0.07, 0.09, 0, 1.27, 0.204),
    ];
    const head = new THREE.SphereGeometry(1, 8, 6).scale(0.155, 0.20, 0.15).translate(0, 2.04, 0.015);
    const hand = new THREE.SphereGeometry(0.084, 6, 4).translate(0.43, 1.45, 0.34);
    const leg = new THREE.CylinderGeometry(0.102, 0.077, 0.60, 6).translate(0, -0.30, 0);
    const boot = modelBox(0.18, 0.18, 0.34, 0, -0.59, 0.065);
    return {
        coat: joinModelParts(coatParts),
        skin: joinModelParts([head, hand]),
        legs: joinModelParts([leg, boot]),
    };
}

function reactBuildingWindows(material, bands) {
    material.customProgramCacheKey = () => "tuneamp-building-windows-v2";
    material.onBeforeCompile = (shader) => {
        shader.uniforms.windowBands = bands;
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

function initCity() {
    const canvas = document.getElementById("city-canvas");
    if (!canvas) return;
    if (REDUCED_MOTION.matches) return;

    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            powerPreference: "high-performance",
            alpha: false,
        });
    } catch {
        return;
    }

    if (!renderer.getContext()) return;

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;

    const FOG_DENSITY = 0.0055;
    const FOG_AUDIO_RANGE = 0.0003;
    const FOG_EXTINCTION = Math.sqrt(-Math.log(0.001)) / (FOG_DENSITY - FOG_AUDIO_RANGE);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(HORIZON_COLOR);
    scene.fog = new THREE.FogExp2(HORIZON_COLOR, FOG_DENSITY);

    const camera = new THREE.PerspectiveCamera(
        58,
        window.innerWidth / Math.max(window.innerHeight, 1),
        0.5,
        640,
    );

    // Lighting
    const ambient = new THREE.AmbientLight(0x21404a, 1.35);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0x4aa2b5, 0x452716, 1.25);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0x7be4ec, 1.15);
    keyLight.position.set(-70, 160, 40);
    scene.add(keyLight);

    const streetBounce = new THREE.DirectionalLight(0xff9b4a, 0.95);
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
    const CELL_SIZE = 160;
    const ROAD_W = 32;
    const SIDEWALK_W = 10;
    const BLOCK_SPAN = CELL_SIZE - ROAD_W; // 128 (includes sidewalks on both sides)
    const GRID_SIDE_RADIUS = 2;
    // The north edge is at least 720 units ahead, beyond both the weakest fog and the far plane.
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
    const straightRoadTex = createStraightRoadTextures();
    const straightRoadMat = new THREE.MeshStandardMaterial({
        color: 0xdce6ec,
        map: straightRoadTex.map,
        roughness: 1.0,
        roughnessMap: straightRoadTex.roughnessMap,
        bumpMap: straightRoadTex.bumpMap,
        bumpScale: 0.14,
        metalness: 0.28,
    });

    const interTex = createIntersectionTextures();
    const interMat = new THREE.MeshStandardMaterial({
        color: 0xdce6ec,
        map: interTex.map,
        roughness: 1.0,
        roughnessMap: interTex.roughnessMap,
        bumpMap: interTex.bumpMap,
        bumpScale: 0.14,
        metalness: 0.28,
    });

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
    const blockPlinthGeo = new THREE.BoxGeometry(BLOCK_SPAN, 0.7, BLOCK_SPAN);

    const roadNS = new THREE.InstancedMesh(roadSegGeo, straightRoadMat, CELL_COUNT);
    const roadEW = new THREE.InstancedMesh(roadSegGeo, straightRoadMat, CELL_COUNT);
    const intersections = new THREE.InstancedMesh(interGeo, interMat, CELL_COUNT);
    const sidewalkBlocks = new THREE.InstancedMesh(blockPlinthGeo, sidewalkMat, CELL_COUNT);
    scene.add(roadNS, roadEW, intersections, sidewalkBlocks);

    // --- 2. Intersection Traffic Signals / Street Lamps ---
    const darkMetalMat = new THREE.MeshStandardMaterial({
        color: 0x131d23,
        roughness: 0.42,
        metalness: 0.72,
    });
    const poleGeo = new THREE.CylinderGeometry(0.18, 0.24, 9.5, 6);
    const signalHeadGeo = new THREE.BoxGeometry(0.65, 1.8, 0.65);
    const signalLampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const polesPerInter = 4;
    const trafficPoles = new THREE.InstancedMesh(poleGeo, darkMetalMat, CELL_COUNT * polesPerInter);
    const trafficSignals = new THREE.InstancedMesh(signalHeadGeo, signalLampMat, CELL_COUNT * polesPerInter);
    scene.add(trafficPoles, trafficSignals);

    // --- 3. Megastructures, Pyramids, Spires, Beacons, Greebles & Neon Signs ---
    const bldgTexWarm = createBuildingTextures(101, 0.72);
    const bldgTexCool = createBuildingTextures(202, 0.28);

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
    reactBuildingWindows(bldgMatWarm, windowBands);
    reactBuildingWindows(bldgMatCool, windowBands);
    reactBuildingWindows(pyramidMat, windowBands);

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

    // Vertical Neon Signs along building corners
    const neonConfigs = [
        { primary: "#55f5e0", accent: "#ffb775", label: "NEO09" },
        { primary: "#ff9b4a", accent: "#6ee7d8", label: "TYRLL" },
        { primary: "#ff5c7c", accent: "#8cd6c8", label: "SYNTH" },
        { primary: "#66e8ff", accent: "#ff944d", label: "OFFWD" },
    ];
    const neonPlaneGeo = new THREE.PlaneGeometry(1, 1);
    const neonGroups = neonConfigs.map((cfg, idx) => {
        const mat = new THREE.MeshBasicMaterial({
            map: createNeonSignTexture(500 + idx * 37, cfg.primary, cfg.accent, cfg.label),
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.92,
        });
        const mesh = new THREE.InstancedMesh(neonPlaneGeo, mat, CELL_COUNT);
        scene.add(mesh);
        return { mesh, mat };
    });

    // --- 4. Textured Food Stalls & Rising Smoke/Steam Plumes ---
    const stallsPerCell = 4; // 1 on each of the 4 sidewalk faces of a city block
    const totalStalls = CELL_COUNT * stallsPerCell;

    const awningMat = new THREE.MeshStandardMaterial({
        map: createAwningTexture(),
        roughness: 0.65,
        metalness: 0.25,
    });
    const stallTex = createFoodStallTextures();
    const stallBodyMat = new THREE.MeshStandardMaterial({
        map: stallTex.map,
        emissive: 0xffffff,
        emissiveMap: stallTex.emissiveMap,
        emissiveIntensity: 1.05,
        roughness: 0.55,
        metalness: 0.25,
    });
    const vendorPoolTex = createSoftGlowTexture("rgba(255, 168, 76, 0.58)", "rgba(255, 118, 42, 0.18)");
    const vendorPoolMat = new THREE.MeshBasicMaterial({
        map: vendorPoolTex,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const poolGeo = new THREE.PlaneGeometry(1, 1);
    poolGeo.rotateX(-Math.PI / 2);

    const stallAwnings = new THREE.InstancedMesh(boxGeo, awningMat, totalStalls);
    const stallBodies = new THREE.InstancedMesh(boxGeo, stallBodyMat, totalStalls);
    const stallPools = new THREE.InstancedMesh(poolGeo, vendorPoolMat, totalStalls);
    scene.add(stallAwnings, stallBodies, stallPools);

    // 3 rising smoke/steam puffs per food stall
    const smokePerStall = 3;
    const totalSmoke = totalStalls * smokePerStall;
    const smokeMat = new THREE.MeshBasicMaterial({
        map: createSmokePuffTexture(),
        transparent: true,
        opacity: 0.52,
        blending: THREE.NormalBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const smokeGeo = new THREE.PlaneGeometry(1, 1);
    const smokePlumes = addDynamicBatch(smokeGeo, smokeMat, totalSmoke, true);

    const smokeData = [];
    for (let i = 0; i < totalSmoke; i++) {
        smokeData.push({
            ox: 0,
            oz: 0,
            offset: 0,
            speed: 0,
            baseScale: 0,
            phase: 0,
        });
    }

    // --- Pedestrians and traffic on the avenue, neighboring roads and cross-streets ---
    const LANE_SPAN = CELL_SIZE * 4;
    const CROSS_LANE_SPAN = CELL_SIZE * 3;
    const TRAFFIC_BEHIND = 52;
    const CROSS_ROAD_COUNT = 5;
    const actorRand = mulberry32(2714);

    function populateLane(actors, axis, road, lateral, speed, count) {
        const yaw = axis === 0 ? (speed > 0 ? 0 : Math.PI) : Math.sign(speed) * Math.PI * 0.5;
        const span = axis === 0 ? LANE_SPAN : CROSS_LANE_SPAN;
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

    const pedData = [];
    const groundCarData = [];
    const spinnerData = [];
    for (const side of [-1, 1]) {
        populateLane(pedData, 0, 0, side * 17.4, 2.65, 23);
        populateLane(pedData, 0, 0, side * 19.2, -2.1, 23);
        populateLane(groundCarData, 0, 0, side * 5.3, -side * 20, 14);
        populateLane(groundCarData, 0, 0, side * 10.65, -side * 28, 14);
        populateLane(spinnerData, 0, 0, side * 6.9, -side * 38, 15);
        populateLane(spinnerData, 0, 0, side * 12.7, side * 52, 15);
        for (const road of [-1, 1]) {
            populateLane(pedData, 0, road, side * 18.3, side * 2.2, 8);
            populateLane(groundCarData, 0, road, side * 7.8, -side * 26, 7);
            populateLane(spinnerData, 0, road, side * 8.9, -side * 43, 8);
        }
        for (let road = 0; road > -CROSS_ROAD_COUNT; road--) {
            populateLane(pedData, 1, road, side * 18.2, side * 2.4, 7);
            populateLane(groundCarData, 1, road, side * 7.1, side * 23, 7);
            populateLane(spinnerData, 1, road, side * 9.9, side * 47, 6);
        }
    }

    const pedModel = createPedestrianModel();
    const cloth = createSurfaceTextures(903, true);
    const coatMat = new THREE.MeshStandardMaterial({
        ...cloth, roughness: 0.94, metalness: 0.08, bumpScale: 0.045,
    });
    const legMat = new THREE.MeshStandardMaterial({
        ...cloth, color: 0x283237, roughness: 0.87, metalness: 0.05, bumpScale: 0.035,
    });
    const skinMat = new THREE.MeshStandardMaterial({ roughness: 0.72 });
    const shaftGeo = new THREE.CylinderGeometry(0.049, 0.049, 1.62, 6);
    const shaftMat = new THREE.MeshBasicMaterial({ color: 0xe6fbff });
    const canopyGeo = new THREE.ConeGeometry(1.13, 0.58, 10, 1, true);
    const canopyMat = new THREE.MeshBasicMaterial({
        map: createUmbrellaCanopyTexture(),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
    });
    const pedCount = pedData.length;
    const pedCoats = addDynamicBatch(pedModel.coat, coatMat, pedCount, true);
    const pedSkin = addDynamicBatch(pedModel.skin, skinMat, pedCount, true);
    const pedLegs = addDynamicBatch(pedModel.legs, legMat, pedCount * 2);
    const umbrellaShafts = addDynamicBatch(shaftGeo, shaftMat, pedCount, true);
    const umbrellaCanopies = addDynamicBatch(canopyGeo, canopyMat, pedCount, true);
    const pedBatches = [pedCoats, pedSkin, umbrellaShafts, umbrellaCanopies];
    const umbrellaColors = [0x83e2de, 0xd1e5e5, 0xffbc81, 0x81d3f4, 0xdc8f99];
    const coatColors = [0x6a564b, 0x384c58, 0x583e3b, 0x514c44, 0x3e534e];
    const skinColors = [0xc38e77, 0x8c624e, 0xd4a98d, 0x634535];
    for (const p of pedData) {
        p.umbrella = new THREE.Color(umbrellaColors[Math.floor(actorRand() * umbrellaColors.length)]);
        p.coat = new THREE.Color(coatColors[Math.floor(actorRand() * coatColors.length)]);
        p.skin = new THREE.Color(skinColors[Math.floor(actorRand() * skinColors.length)]);
    }

    const metal = createSurfaceTextures(617, false);
    const reflections = createVehicleReflections();
    const paintMat = new THREE.MeshStandardMaterial({
        ...metal, roughness: 0.88, metalness: 0.57, bumpScale: 0.055,
        envMap: reflections, envMapIntensity: 0.96,
    });
    const trimMat = new THREE.MeshStandardMaterial({
        ...metal, color: 0x576268, roughness: 1.0, metalness: 0.49, bumpScale: 0.075,
        envMap: reflections, envMapIntensity: 0.72,
    });
    const hardwareMat = new THREE.MeshStandardMaterial({ color: 0x20282a, roughness: 0.56, metalness: 0.23 });
    const glassMat = new THREE.MeshStandardMaterial({
        color: 0x213840, roughness: 0.20, metalness: 0.55, envMap: reflections, envMapIntensity: 1.6,
        emissive: 0x204e58, emissiveIntensity: 0.25,
    });
    const carHeadMat = new THREE.MeshBasicMaterial({ color: 0xf8edcf, toneMapped: false });
    const spinnerHeadMat = new THREE.MeshBasicMaterial({ color: 0x9be9f2, toneMapped: false });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xfc273a, toneMapped: false });

    function createVehicleBatches(geometry, count, headMat) {
        return [
            addDynamicBatch(geometry.armor, paintMat, count, true),
            addDynamicBatch(geometry.hardware, hardwareMat, count),
            addDynamicBatch(geometry.intakes, trimMat, count),
            addDynamicBatch(geometry.glass, glassMat, count),
            addDynamicBatch(geometry.heads, headMat, count),
            addDynamicBatch(geometry.tails, tailMat, count),
        ];
    }

    const carBatches = createVehicleBatches(createVehicleModel(false), groundCarData.length, carHeadMat);
    const spinnerBatches = createVehicleBatches(createVehicleModel(true), spinnerData.length, spinnerHeadMat);
    const paintColors = [0x486778, 0x9a6f43, 0x74474b, 0x658078, 0x6c7787, 0x34424b];
    for (const car of groundCarData) car.paint = new THREE.Color(paintColors[Math.floor(actorRand() * paintColors.length)]);
    for (const spinner of spinnerData) {
        spinner.paint = new THREE.Color(paintColors[Math.floor(actorRand() * paintColors.length)]);
        spinner.altitude = 21 + actorRand() * 47;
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
        rainLengths[i] = 1.6 + rand() * 2.6;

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

    // --- Static Grid Layout Builder (Runs only when camera enters a new grid cell) ---
    const dummy = new THREE.Object3D();
    let lastGridZ = Number.NaN;

    const signalColors = [0xff3b3b, 0xffb347, 0x4ef2d8];
    const halfBlock = BLOCK_SPAN * 0.5; // 64
    const stallEdgeOffset = halfBlock - SIDEWALK_W * 0.65; // sits neatly on the sidewalk
    const signOffset = halfBlock - 9;

    // Pre-allocated layout specs so grid crossings are zero-allocation
    const BLOCK_BUILDING_SLOTS = [
        { ox: -32, oz: -32, w: 34, d: 34 },
        { ox: 32, oz: -32, w: 34, d: 34 },
        { ox: -32, oz: 32, w: 34, d: 34 },
        { ox: 32, oz: 32, w: 34, d: 34 },
        { ox: 0, oz: -28, w: 26, d: 28 },
        { ox: 0, oz: 28, w: 26, d: 28 },
    ];
    const SIGN_CORNER_OFFSETS = [
        { ox: -signOffset, oz: -signOffset, rotY: Math.PI * 0.25 },
        { ox: signOffset, oz: -signOffset, rotY: -Math.PI * 0.25 },
        { ox: -signOffset, oz: signOffset, rotY: -Math.PI * 0.25 },
        { ox: signOffset, oz: signOffset, rotY: Math.PI * 0.25 },
    ];
    const STALL_FACE_SPECS = [
        { isXFace: true, edgeSign: -1, rotY: -Math.PI / 2, nx: -1, nz: 0, salt: 301 },
        { isXFace: true, edgeSign: 1, rotY: Math.PI / 2, nx: 1, nz: 0, salt: 302 },
        { isXFace: false, edgeSign: -1, rotY: Math.PI, nx: 0, nz: -1, salt: 303 },
        { isXFace: false, edgeSign: 1, rotY: 0, nx: 0, nz: 1, salt: 304 },
    ];

    // Disable stale origin-based frustum culling on all recycled InstancedMesh batches
    scene.traverse((obj) => {
        if (obj.isInstancedMesh) obj.frustumCulled = false;
    });
    skyDome.frustumCulled = false;

    function rebuildGridAround(centerGz) {
        lastGridZ = centerGz;

        let cellIdx = 0;
        let poleIdx = 0;
        let warmIdx = 0;
        let coolIdx = 0;
        let spireIdx = 0;
        let stallIdx = 0;
        let smokeIdx = 0;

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

                // Traffic signal poles at the 4 corners of intersection (ix, iz)
                const cornerDist = ROAD_W * 0.5 + 2.2;
                for (let c = 0; c < 4; c++) {
                    const sx = c === 0 || c === 3 ? -1 : 1;
                    const sz = c < 2 ? -1 : 1;
                    const px = ix + sx * cornerDist;
                    const pz = iz + sz * cornerDist;

                    dummy.position.set(px, 4.75, pz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(1, 1, 1);
                    dummy.updateMatrix();
                    trafficPoles.setMatrixAt(poleIdx, dummy.matrix);

                    dummy.position.set(px - sx * 0.6, 8.6, pz - sz * 0.6);
                    dummy.scale.set(1, 1, 1);
                    dummy.updateMatrix();
                    trafficSignals.setMatrixAt(poleIdx, dummy.matrix);

                    const sigColor = signalColors[(Math.abs(gx + gz + c)) % signalColors.length];
                    tmpColor.setHex(sigColor);
                    trafficSignals.setColorAt(poleIdx, tmpColor);
                    poleIdx++;
                }

                // City block centered at (bx, bz)
                const bx = ix + CELL_SIZE * 0.5;
                const bz = iz + CELL_SIZE * 0.5;

                // Raised concrete sidewalk plinth
                dummy.position.set(bx, 0.35, bz);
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
                    const bh = 72 + hRoll * 145;
                    const wx = bx + slot.ox;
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

                // Vertical Neon Signs mounted on the 4 corners of the block facing the avenues
                for (let n = 0; n < neonGroups.length; n++) {
                    const sc = SIGN_CORNER_OFFSETS[n];
                    const sy = 22 + hash2i(gx, gz, 200 + n * 7) * 44;
                    const sw = 3.2 + hash2i(gx, gz, 201 + n * 7) * 2.2;
                    const sh = 14 + hash2i(gx, gz, 202 + n * 7) * 16;
                    dummy.position.set(bx + sc.ox, sy, bz + sc.oz);
                    dummy.rotation.set(0, sc.rotY, 0);
                    dummy.scale.set(sw, sh, 1);
                    dummy.updateMatrix();
                    neonGroups[n].mesh.setMatrixAt(cellIdx, dummy.matrix);
                }

                // 4 Textured Food Stalls (1 on each sidewalk face of the block)
                for (let f = 0; f < STALL_FACE_SPECS.length; f++) {
                    const spec = STALL_FACE_SPECS[f];
                    const alongJitter = (hash2i(gx, gz, spec.salt) - 0.5) * 48;
                    const stX = spec.isXFace ? bx + spec.edgeSign * stallEdgeOffset : bx + alongJitter;
                    const stZ = spec.isXFace ? bz + alongJitter : bz + spec.edgeSign * stallEdgeOffset;
                    const sw = 9.2;
                    const sh = 4.2;
                    const sd = 4.4;

                    // Textured food stall body (menu board, noren curtains, counter)
                    dummy.position.set(stX, sh * 0.5 + 0.7, stZ);
                    dummy.rotation.set(0, spec.rotY, 0);
                    dummy.scale.set(sw, sh, sd);
                    dummy.updateMatrix();
                    stallBodies.setMatrixAt(stallIdx, dummy.matrix);

                    // Corrugated sloped awning overhanging the counter
                    dummy.position.set(stX + spec.nx * 0.85, sh + 0.95, stZ + spec.nz * 0.85);
                    dummy.rotation.set(0, spec.rotY, 0);
                    dummy.rotateX(0.18);
                    dummy.scale.set(sw + 1.2, 0.35, sd + 2.2);
                    dummy.updateMatrix();
                    stallAwnings.setMatrixAt(stallIdx, dummy.matrix);

                    // Warm light pool spilling onto wet sidewalk & curb
                    dummy.position.set(stX + spec.nx * 5.0, 0.76, stZ + spec.nz * 5.0);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(14, 1, 14);
                    dummy.updateMatrix();
                    stallPools.setMatrixAt(stallIdx, dummy.matrix);

                    // Bind 3 rising smoke plumes to this food stall's grill/chimney
                    for (let k = 0; k < smokePerStall; k++) {
                        const sdItem = smokeData[smokeIdx++];
                        sdItem.ox = stX + spec.nx * 1.4;
                        sdItem.oz = stZ + spec.nz * 1.4;
                        const salt = (f * smokePerStall + k) * 4 + 380;
                        sdItem.offset = k / smokePerStall + hash2i(gx, gz, salt) * 0.2;
                        sdItem.speed = 0.14 + hash2i(gx, gz, salt + 1) * 0.08;
                        sdItem.baseScale = 3.6 + hash2i(gx, gz, salt + 2) * 2.8;
                        sdItem.phase = hash2i(gx, gz, salt + 3) * Math.PI * 2;
                    }

                    stallIdx++;
                }

                cellIdx++;
            }
        }

        intersections.instanceMatrix.needsUpdate = true;
        roadNS.instanceMatrix.needsUpdate = true;
        roadEW.instanceMatrix.needsUpdate = true;
        sidewalkBlocks.instanceMatrix.needsUpdate = true;
        trafficPoles.instanceMatrix.needsUpdate = true;
        trafficSignals.instanceMatrix.needsUpdate = true;
        if (trafficSignals.instanceColor) trafficSignals.instanceColor.needsUpdate = true;
        warmBuildings.instanceMatrix.needsUpdate = true;
        coolBuildings.instanceMatrix.needsUpdate = true;
        pyramids.instanceMatrix.needsUpdate = true;
        spires.instanceMatrix.needsUpdate = true;
        stallBodies.instanceMatrix.needsUpdate = true;
        stallAwnings.instanceMatrix.needsUpdate = true;
        stallPools.instanceMatrix.needsUpdate = true;
        for (let i = 0; i < neonGroups.length; i++) neonGroups[i].mesh.instanceMatrix.needsUpdate = true;
    }

    // The flight axis stays fixed as the city grid scrolls north.
    let cameraX = 0;
    let cameraZ = -52;
    const lookTarget = new THREE.Vector3();

    function advanceCamera(dt, speed) {
        cameraX = Math.sin(elapsed * 0.25) * 1.9;
        cameraZ -= speed * dt;
        const driftY = Math.sin(elapsed * 0.19) * 1.15;
        camera.position.set(cameraX, 14.6 + driftY, cameraZ);
        lookTarget.set(cameraX, 8.2 + driftY * 0.25, cameraZ - 85);
        camera.lookAt(lookTarget);
        camera.rotateZ(-Math.cos(elapsed * 0.25) * 0.012);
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

    // Actors wrap behind the camera or on the far side of the fog. Cross-street
    // traffic also recycles its road once that street is well behind the camera.
    function advanceLane(actor, dt) {
        actor.along += actor.speed * dt;
        if (actor.axis === 0) {
            actor.along = wrapAround(actor.along, cameraZ + TRAFFIC_BEHIND - LANE_SPAN * 0.5, LANE_SPAN * 0.5);
            actorX = actor.road + actor.lateral;
            actorZ = actor.along;
        } else {
            actor.along = wrapAround(actor.along, 0, CROSS_LANE_SPAN * 0.5);
            actor.road = wrapAround(actor.road, cameraZ + 122 - crossRoadHalfSpan, crossRoadHalfSpan);
            actorX = actor.along;
            actorZ = actor.road + actor.lateral;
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
        batch.instanceMatrix.needsUpdate = true;
        if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
    }

    function updatePedestrians(dt) {
        let count = 0;
        for (let i = 0; i < pedData.length; i++) {
            const p = pedData[i];
            advanceLane(p, dt);
            if (!actorInView(actorX, actorZ)) continue;

            const stride = elapsed * (3.3 + Math.abs(p.speed) * 0.9) + p.phase;
            const bob = Math.abs(Math.sin(stride)) * 0.061;
            const sidewalk = Math.abs(wrapAround(p.along, 0, CELL_SIZE * 0.5));
            const curbRamp = THREE.MathUtils.smoothstep(sidewalk, ROAD_W * 0.5 - 1.55, ROAD_W * 0.5 + 1.1);
            const ground = curbRamp * 0.7 + bob;
            placeActor(actorX, ground, actorZ, p.yaw, 0.035, Math.cos(stride) * 0.027);
            pedCoats.setMatrixAt(count, dummy.matrix);
            pedSkin.setMatrixAt(count, dummy.matrix);
            pedCoats.setColorAt(count, p.coat);
            pedSkin.setColorAt(count, p.skin);

            const swing = Math.sin(stride) * 0.32;
            placeActor(actorX - p.headingZ * 0.14, ground + 0.67, actorZ + p.headingX * 0.14, p.yaw, swing);
            pedLegs.setMatrixAt(count * 2, dummy.matrix);
            placeActor(actorX + p.headingZ * 0.14, ground + 0.67, actorZ - p.headingX * 0.14, p.yaw, -swing);
            pedLegs.setMatrixAt(count * 2 + 1, dummy.matrix);

            const handX = actorX + p.headingZ * 0.43 + p.headingX * 0.34;
            const handZ = actorZ - p.headingX * 0.43 + p.headingZ * 0.34;
            const umbrellaTilt = -0.09 + Math.cos(stride) * 0.022;
            placeActor(handX, ground + 1.75, handZ, p.yaw, 0.048, umbrellaTilt);
            umbrellaShafts.setMatrixAt(count, dummy.matrix);
            umbrellaShafts.setColorAt(count, p.umbrella);
            placeActor(handX + p.headingZ * 0.07, ground + 2.56, handZ - p.headingX * 0.07,
                p.yaw + Math.sin(stride) * 0.045, 0.048, umbrellaTilt);
            umbrellaCanopies.setMatrixAt(count, dummy.matrix);
            umbrellaCanopies.setColorAt(count, p.umbrella);
            count++;
        }
        for (let i = 0; i < pedBatches.length; i++) finishBatch(pedBatches[i], count);
        finishBatch(pedLegs, count * 2);
    }

    function updateVehicles(dt, actors, batches, airborne) {
        let count = 0;
        for (let i = 0; i < actors.length; i++) {
            const vehicle = actors[i];
            advanceLane(vehicle, dt);
            if (!actorInView(actorX, actorZ)) continue;

            const weave = airborne ? Math.sin(elapsed * 0.56 + vehicle.phase) : 0;
            const sway = weave * 4.2;
            const x = actorX + vehicle.headingZ * sway;
            const z = actorZ - vehicle.headingX * sway;
            const height = airborne ? vehicle.altitude + Math.sin(elapsed * 0.42 + vehicle.phase) * 3.1 : 0.04;
            const yaw = vehicle.yaw + weave * 0.052;
            placeActor(x, height, z, yaw, weave * 0.047, weave * 0.13);
            for (let j = 0; j < batches.length; j++) batches[j].setMatrixAt(count, dummy.matrix);
            batches[0].setColorAt(count, vehicle.paint);

            if (!airborne) {
                dummy.rotation.set(0, yaw, 0);
                dummy.position.set(x + vehicle.headingX * 6.4, 0.046, z + vehicle.headingZ * 6.4);
                dummy.scale.set(5.8, 1, 11.2);
                dummy.updateMatrix();
                carHeadPools.setMatrixAt(count, dummy.matrix);
                dummy.position.set(x - vehicle.headingX * 3.65, 0.046, z - vehicle.headingZ * 3.65);
                dummy.scale.set(4.5, 1, 4.9);
                dummy.updateMatrix();
                carTailPools.setMatrixAt(count, dummy.matrix);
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
        delete document.documentElement.dataset.city3d;
        window.removeEventListener("resize", onResize);
        document.removeEventListener("visibilitychange", onVisibilityChange);
    }

    rebuildGridAround(Math.round(cameraZ / CELL_SIZE));

    function tick(now) {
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

        const cruiseSpeed = 16.0 + bass * 6.0;
        advanceCamera(dt, cruiseSpeed);

        // Keep sky dome & directional street light centered on camera
        skyDome.position.set(cameraX, 0, cameraZ);
        keyLight.position.set(cameraX - 70, 160, cameraZ + 40);
        streetBounce.position.set(cameraX, 26, cameraZ - 60);
        streetMist.position.z = cameraZ;
        streetMist.material.uniforms.time.value = elapsed;

        // Recycle static 2D city grid whenever camera enters a new grid cell
        const curGz = Math.round(cameraZ / CELL_SIZE);
        if (curGz !== lastGridZ) rebuildGridAround(curGz);

        // Subtle atmospheric audio reactivity
        stallBodyMat.emissiveIntensity = 1.05 + bass * 0.35;
        streetBounce.intensity = 0.95 + bass * 0.42;
        scene.fog.density = FOG_DENSITY - bass * FOG_AUDIO_RANGE;
        for (let i = 0; i < neonGroups.length; i++) neonGroups[i].mat.opacity = 0.88 + bass * 0.12;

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

        // Rising Smoke / Steam Plumes from Food Stalls (billboarded toward camera)
        for (let i = 0; i < smokeData.length; i++) {
            const sm = smokeData[i];
            const life = (elapsed * sm.speed + sm.offset) % 1;

            const h = 4.6 + life * 17.5;
            const swayX = Math.sin(elapsed * 0.85 + sm.phase + life * 3.0) * (1.2 + life * 2.0);
            const swayZ = Math.cos(elapsed * 0.72 + sm.phase) * (0.8 + life * 1.4);
            // Fade-in quickly, expand, then shrink softly at top
            const envelope = Math.sin(life * Math.PI);
            const scale = sm.baseScale * (0.65 + life * 1.45) * envelope;

            dummy.position.set(sm.ox + swayX, h, sm.oz + swayZ);
            dummy.rotation.set(0, 0, sm.phase + life * 0.6);
            dummy.scale.set(scale, scale * 1.15, 1);
            dummy.updateMatrix();
            smokePlumes.setMatrixAt(i, dummy.matrix);

            // Warm amber near stall grill, cooling to misty cyan-white as it rises
            const warm = 1 - life;
            tmpColor.setRGB(0.62 + warm * 0.38, 0.72 + warm * 0.08, 0.78 - warm * 0.25);
            smokePlumes.setColorAt(i, tmpColor);
        }
        smokePlumes.instanceMatrix.needsUpdate = true;
        if (smokePlumes.instanceColor) smokePlumes.instanceColor.needsUpdate = true;

        updatePedestrians(dt);
        updateVehicles(dt, groundCarData, carBatches, false);
        updateVehicles(dt, spinnerData, spinnerBatches, true);
        spinnerHeadMat.color.setRGB(0.33 + treble * 0.21, 0.79 + treble * 0.14, 1);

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

        // Falling Rain Streaks wrapped around camera XZ
        rainMat.opacity = 0.34 + treble * 0.24;
        const posAttr = rainGeo.getAttribute("position");
        const arr = posAttr.array;
        const windX = -3.4 * dt;
        for (let i = 0; i < rainCount; i++) {
            let rx = rainRelX[i] + windX;
            let ry = rainRelY[i] - rainSpeeds[i] * dt;
            let rz = rainRelZ[i];

            if (ry < 0) {
                ry = rainHeight;
                rx = (rand() - 0.5) * rainHalf * 2;
                rz = (rand() - 0.5) * rainHalf * 2;
            }
            if (rx < -rainHalf) rx += rainHalf * 2;
            else if (rx > rainHalf) rx -= rainHalf * 2;

            rainRelX[i] = rx;
            rainRelY[i] = ry;
            rainRelZ[i] = rz;

            const wx = cameraX + rx;
            const wz = cameraZ + rz;
            const len = rainLengths[i];
            const idx = i * 6;
            arr[idx] = wx;
            arr[idx + 1] = ry;
            arr[idx + 2] = wz;
            arr[idx + 3] = wx - 0.3;
            arr[idx + 4] = ry - len;
            arr[idx + 5] = wz;
        }
        posAttr.needsUpdate = true;

        renderer.render(scene, camera);
        if (frameCount === 1) document.documentElement.dataset.city3d = "true";
        rafId = requestAnimationFrame(tick);
    }

    function start() {
        if (!disposed && !rafId && !document.hidden) {
            lastTime = performance.now();
            rafId = requestAnimationFrame(tick);
        }
    }

    function onResize() {
        if (disposed) return;
        const w = window.innerWidth;
        const h = Math.max(window.innerHeight, 1);
        camera.aspect = w / h;
        camera.fov = camera.aspect < 1 ? 69 : 58;
        actorViewSlope = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.aspect + 0.14;
        camera.updateProjectionMatrix();
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(w, h, false);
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

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        teardown();
    });
    if (typeof REDUCED_MOTION.addEventListener === "function") {
        REDUCED_MOTION.addEventListener("change", (event) => {
            if (event.matches) teardown();
        });
    }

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
        getDebugState() {
            return {
                active: !disposed,
                frameCount,
                audio: { ...smoothAudio },
                windowBands: windowBands.value.toArray(),
                blimpCount: blimps.length,
                rainCount,
                pedestrianCount: pedData.length,
                groundCarCount: groundCarData.length,
                spinnerCount: spinnerData.length,
                visiblePedestrians: pedCoats.count,
                visibleGroundCars: carBatches[0].count,
                visibleSpinners: spinnerBatches[0].count,
                cameraX,
                cameraZ,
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
