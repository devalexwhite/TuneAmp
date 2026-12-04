import * as THREE from "/vendor/three.module.min.js";

const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");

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
    vGrad.addColorStop(0.32, "#07151c");
    vGrad.addColorStop(0.46, "#113038");
    vGrad.addColorStop(0.53, "#36271e");
    vGrad.addColorStop(0.60, "#142026");
    vGrad.addColorStop(1.0, "#05090c");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

// Low-slung Blade Runner wedge sedan geometry (aligned along +Z forward)
function createGroundCarGeometry() {
    const shape = new THREE.Shape();
    // Side profile (x = length from rear -2.4 to front +2.4, y = height 0..1.35)
    shape.moveTo(-2.35, 0.28);
    shape.lineTo(2.35, 0.25);
    shape.lineTo(2.45, 0.56);
    shape.lineTo(1.25, 0.84);
    shape.lineTo(0.45, 1.32);
    shape.lineTo(-1.15, 1.30);
    shape.lineTo(-2.25, 0.92);
    shape.lineTo(-2.40, 0.48);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: 1.92,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.06,
        bevelSegments: 2,
    });
    // Center width along X, align length along +Z
    geo.translate(0, 0, -0.96);
    geo.rotateY(-Math.PI / 2);
    return geo;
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

    document.documentElement.dataset.city3d = "true";

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060e12);
    scene.fog = new THREE.FogExp2(0x07151b, 0.0046);

    const camera = new THREE.PerspectiveCamera(
        58,
        window.innerWidth / Math.max(window.innerHeight, 1),
        0.5,
        520,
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
        new THREE.SphereGeometry(460, 24, 16),
        new THREE.MeshBasicMaterial({
            map: createSkyDomeTexture(),
            side: THREE.BackSide,
            fog: false,
            depthWrite: false,
        }),
    );
    scene.add(skyDome);

    // --- Infinite 2D Grid Parameters ---
    const CELL_SIZE = 160;
    const ROAD_W = 32;
    const SIDEWALK_W = 10;
    const BLOCK_SPAN = CELL_SIZE - ROAD_W; // 128 (includes sidewalks on both sides)
    const GRID_RADIUS = 2; // 5x5 = 25 cells around camera
    const GRID_N = GRID_RADIUS * 2 + 1;
    const CELL_COUNT = GRID_N * GRID_N;

    const rand = mulberry32(2049);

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

    const spireGeo = new THREE.CylinderGeometry(0.2, 0.8, 1, 6);
    const spires = new THREE.InstancedMesh(spireGeo, darkMetalMat, CELL_COUNT * 2);
    scene.add(spires);

    const beaconGeo = new THREE.SphereGeometry(0.85, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const beacons = new THREE.InstancedMesh(beaconGeo, beaconMat, CELL_COUNT * 2);
    scene.add(beacons);
    const beaconWorldPositions = [];
    for (let i = 0; i < CELL_COUNT * 2; i++) {
        beaconWorldPositions.push({
            x: 0,
            y: -100,
            z: 0,
            phase: rand() * Math.PI * 2,
            speed: 1.8 + rand() * 2.2,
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
    const smokePlumes = new THREE.InstancedMesh(smokeGeo, smokeMat, totalSmoke);
    scene.add(smokePlumes);

    const smokeData = [];
    for (let i = 0; i < totalSmoke; i++) {
        smokeData.push({
            ox: 0,
            oz: 0,
            life: (i % smokePerStall) / smokePerStall + rand() * 0.2,
            speed: 0.14 + rand() * 0.08,
            baseScale: 3.6 + rand() * 2.8,
            phase: rand() * Math.PI * 2,
        });
    }

    // --- 5. Pedestrians with Textured Lighted Blade Runner Umbrellas ---
    const pedCount = 88;
    const pedBodyGeo = new THREE.CylinderGeometry(0.28, 0.42, 1.8, 6);
    const pedBodyMat = new THREE.MeshStandardMaterial({
        color: 0x0b1014,
        roughness: 0.7,
        metalness: 0.2,
    });
    const pedBodies = new THREE.InstancedMesh(pedBodyGeo, pedBodyMat, pedCount);

    const shaftGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.35, 5);
    const shaftMat = new THREE.MeshBasicMaterial({ color: 0xe6fbff });
    const umbrellaShafts = new THREE.InstancedMesh(shaftGeo, shaftMat, pedCount);

    const canopyGeo = new THREE.ConeGeometry(1.22, 0.54, 10, 1, true);
    const canopyMat = new THREE.MeshBasicMaterial({
        map: createUmbrellaCanopyTexture(),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.94,
    });
    const umbrellaCanopies = new THREE.InstancedMesh(canopyGeo, canopyMat, pedCount);
    scene.add(pedBodies, umbrellaShafts, umbrellaCanopies);

    const umbrellaColors = [0x76f7ec, 0xe8fbff, 0xffc682, 0x8ae8ff];
    const pedData = [];
    const tmpColor = new THREE.Color();
    for (let i = 0; i < pedCount; i++) {
        const axis = i % 2; // 0 = N-S sidewalk, 1 = E-W sidewalk
        const side = rand() < 0.5 ? -1 : 1;
        const dir = rand() < 0.5 ? 1 : -1;
        const laneOffset = side * (ROAD_W * 0.5 + 2.5 + rand() * 5.2);
        const gridLine = (Math.floor(rand() * 3) - 1) * CELL_SIZE;
        const along = (rand() - 0.5) * CELL_SIZE * 2.4;
        pedData.push({
            axis,
            x: axis === 0 ? gridLine + laneOffset : along,
            z: axis === 0 ? along : gridLine + laneOffset,
            laneOffset,
            walkSpeed: dir * (1.8 + rand() * 1.4),
            phase: rand() * Math.PI * 2,
        });
        tmpColor.setHex(umbrellaColors[Math.floor(rand() * umbrellaColors.length)]);
        umbrellaCanopies.setColorAt(i, tmpColor);
    }
    if (umbrellaCanopies.instanceColor) umbrellaCanopies.instanceColor.needsUpdate = true;

    // --- 6. Blade Runner Style Ground Cars (Both N-S and E-W Lanes) ---
    const groundCarCount = 56;
    const groundCarGeo = createGroundCarGeometry();
    const groundCarBodyMat = new THREE.MeshStandardMaterial({
        color: 0x162028,
        roughness: 0.28,
        metalness: 0.78,
    });
    const headlightGeo = new THREE.BoxGeometry(1.55, 0.16, 0.18);
    const headlightMat = new THREE.MeshBasicMaterial({ color: 0xeaf8ff });
    const taillightGeo = new THREE.BoxGeometry(1.75, 0.16, 0.14);
    const taillightMat = new THREE.MeshBasicMaterial({ color: 0xff2233 });
    const headPoolTex = createSoftGlowTexture("rgba(220, 244, 255, 0.42)", "rgba(140, 210, 240, 0.10)");
    const headPoolMat = new THREE.MeshBasicMaterial({
        map: headPoolTex,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });

    const groundCarBodies = new THREE.InstancedMesh(groundCarGeo, groundCarBodyMat, groundCarCount);
    const groundCarHeads = new THREE.InstancedMesh(headlightGeo, headlightMat, groundCarCount);
    const groundCarTails = new THREE.InstancedMesh(taillightGeo, taillightMat, groundCarCount);
    const groundCarPools = new THREE.InstancedMesh(poolGeo, headPoolMat, groundCarCount);
    scene.add(groundCarBodies, groundCarHeads, groundCarTails, groundCarPools);

    const groundCarData = [];
    for (let i = 0; i < groundCarCount; i++) {
        const axis = i % 2; // 0 = N-S, 1 = E-W
        const dir = i % 4 < 2 ? 1 : -1;
        const lane = rand() < 0.5 ? 5.0 : 10.6;
        // Right-hand traffic: +Z drives on -X side, -Z drives on +X side; +X drives on +Z, -X drives on -Z
        const lateral = axis === 0 ? -dir * lane : dir * lane;
        const roadIdx = (i % 3) - 1;
        const along = (rand() - 0.5) * CELL_SIZE * 2.8;
        groundCarData.push({
            axis,
            dir,
            lateral,
            roadIdx,
            x: axis === 0 ? roadIdx * CELL_SIZE + lateral : along,
            z: axis === 0 ? along : roadIdx * CELL_SIZE + lateral,
            speed: 18 + rand() * 14,
        });
    }

    // --- 7. Hover Cars (Spinners) Overhead ---
    const spinnerCount = 72;
    const spinnerChassisGeo = new THREE.BoxGeometry(1.8, 0.75, 4.2);
    const spinnerStreakGeo = new THREE.BoxGeometry(0.28, 0.16, 5.4);
    const spinnerHeadMat = new THREE.MeshBasicMaterial({
        color: 0xffd699,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const spinnerTailMat = new THREE.MeshBasicMaterial({
        color: 0xff3b47,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const spinnerChassis = new THREE.InstancedMesh(spinnerChassisGeo, darkMetalMat, spinnerCount);
    const spinnerHeads = new THREE.InstancedMesh(spinnerStreakGeo, spinnerHeadMat, spinnerCount);
    const spinnerTails = new THREE.InstancedMesh(spinnerStreakGeo, spinnerTailMat, spinnerCount);
    scene.add(spinnerChassis, spinnerHeads, spinnerTails);

    const spinnerData = [];
    for (let i = 0; i < spinnerCount; i++) {
        const axis = i % 2;
        const dir = rand() < 0.5 ? 1 : -1;
        const lateral = (rand() - 0.5) * 24;
        const roadIdx = (i % 3) - 1;
        const along = (rand() - 0.5) * CELL_SIZE * 3.0;
        spinnerData.push({
            axis,
            dir,
            lateral,
            roadIdx,
            x: axis === 0 ? roadIdx * CELL_SIZE + lateral : along,
            y: 28 + rand() * 52,
            z: axis === 0 ? along : roadIdx * CELL_SIZE + lateral,
            speed: 34 + rand() * 38,
            scaleZ: 0.8 + rand() * 0.9,
        });
    }

    // --- 8. Advertising Blimps with Billboards & Sweeping Searchlights ---
    const searchlightTex = createSearchlightTexture();
    const blimpConfigs = [
        {
            title: "OFF-WORLD",
            subtitle: "A NEW LIFE AWAITS",
            primary: "#6ef5e4",
            secondary: "#ffb775",
            ox: -22,
            y: 66,
            oz: -115,
            yaw: 0.65,
            speed: 4.5,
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
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3));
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
    let lastGridX = Number.NaN;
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

    function rebuildGridAround(centerGx, centerGz) {
        lastGridX = centerGx;
        lastGridZ = centerGz;

        let cellIdx = 0;
        let poleIdx = 0;
        let warmIdx = 0;
        let coolIdx = 0;
        let spireIdx = 0;
        let stallIdx = 0;
        let smokeIdx = 0;

        for (let dz = -GRID_RADIUS; dz <= GRID_RADIUS; dz++) {
            for (let dx = -GRID_RADIUS; dx <= GRID_RADIUS; dx++) {
                const gx = centerGx + dx;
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
        for (const ng of neonGroups) ng.mesh.instanceMatrix.needsUpdate = true;
    }

    // --- Autonomous Branching Street-Grid Navigator Camera ---
    // Directions: 0 = North (-Z), 1 = East (+X), 2 = South (+Z), 3 = West (-X)
    const DIR_DX = [0, 1, 0, -1];
    const DIR_DZ = [-1, 0, 1, 0];
    const TURN_RADIUS = 26;
    const STRAIGHT_LEN = CELL_SIZE - TURN_RADIUS * 2; // 108
    const ARC_LEN = Math.PI * 0.5 * TURN_RADIUS; // ~40.84

    const nav = {
        gx: 0,
        gz: 0,
        dir: 0, // start flying North (-Z)
        nextDir: 0,
        mode: "straight", // "straight" | "turn"
        dist: 42, // start mid-block approaching intersection (0, -1)
        stepCount: 0,
        camX: 0,
        camY: 20,
        camZ: -42,
        yaw: 0,
        bank: 0,
    };

    function pickNextDirection(gx, gz, curDir, step) {
        // First intersection: always turn right so viewers & verification quickly see a cinematic turn!
        if (step === 0) return (curDir + 1) & 3;
        const r = hash2i(gx, gz, step * 29 + 13);
        if (r < 0.42) return curDir; // straight
        if (r < 0.71) return (curDir + 1) & 3; // right turn
        return (curDir + 3) & 3; // left turn
    }

    const lookTarget = new THREE.Vector3();
    const camPos = new THREE.Vector3();
    const camForward = new THREE.Vector3();

    function advanceCamera(dt, speed, elapsed) {
        nav.dist += speed * dt;

        // Transition between straight segments and intersection turns
        while (true) {
            if (nav.mode === "straight" && nav.dist >= STRAIGHT_LEN) {
                nav.dist -= STRAIGHT_LEN;
                // Arrived at entrance of intersection (gx + DIR_DX[dir], gz + DIR_DZ[dir])
                nav.gx += DIR_DX[nav.dir];
                nav.gz += DIR_DZ[nav.dir];
                nav.nextDir = pickNextDirection(nav.gx, nav.gz, nav.dir, nav.stepCount);
                nav.stepCount++;
                nav.mode = "turn";
            } else if (nav.mode === "turn") {
                const segLen = nav.nextDir === nav.dir ? TURN_RADIUS * 2 : ARC_LEN;
                if (nav.dist >= segLen) {
                    nav.dist -= segLen;
                    nav.dir = nav.nextDir;
                    nav.mode = "straight";
                } else {
                    break;
                }
            } else {
                break;
            }
        }

        let px;
        let pz;
        let tx;
        let tz;
        let targetBank = 0;

        if (nav.mode === "straight") {
            const dx = DIR_DX[nav.dir];
            const dz = DIR_DZ[nav.dir];
            const startX = nav.gx * CELL_SIZE + dx * TURN_RADIUS;
            const startZ = nav.gz * CELL_SIZE + dz * TURN_RADIUS;
            const sway = Math.sin(elapsed * 0.25) * 2.2;
            px = startX + dx * nav.dist - dz * sway;
            pz = startZ + dz * nav.dist + dx * sway;
            tx = dx;
            tz = dz;
            targetBank = -Math.cos(elapsed * 0.25) * 0.015;
        } else {
            const ix = nav.gx * CELL_SIZE;
            const iz = nav.gz * CELL_SIZE;
            const inDx = DIR_DX[nav.dir];
            const inDz = DIR_DZ[nav.dir];
            const outDx = DIR_DX[nav.nextDir];
            const outDz = DIR_DZ[nav.nextDir];

            const p0x = ix - inDx * TURN_RADIUS;
            const p0z = iz - inDz * TURN_RADIUS;
            const p2x = ix + outDx * TURN_RADIUS;
            const p2z = iz + outDz * TURN_RADIUS;

            const segLen = nav.nextDir === nav.dir ? TURN_RADIUS * 2 : ARC_LEN;
            const t = Math.max(0, Math.min(1, nav.dist / segLen));
            const omt = 1 - t;

            // Smooth quadratic Bezier through intersection center (ix, iz)
            px = omt * omt * p0x + 2 * omt * t * ix + t * t * p2x;
            pz = omt * omt * p0z + 2 * omt * t * iz + t * t * p2z;

            // Tangent derivative
            tx = 2 * omt * (ix - p0x) + 2 * t * (p2x - ix);
            tz = 2 * omt * (iz - p0z) + 2 * t * (p2z - iz);
            const tLen = Math.hypot(tx, tz) || 1;
            tx /= tLen;
            tz /= tLen;

            if (nav.nextDir !== nav.dir) {
                const isRight = ((nav.dir + 1) & 3) === nav.nextDir;
                const bell = Math.sin(t * Math.PI);
                targetBank = (isRight ? -1 : 1) * bell * 0.14;
            }
        }

        const driftY = Math.sin(elapsed * 0.19) * 1.4;
        nav.camX = px;
        nav.camY = 20.5 + driftY;
        nav.camZ = pz;
        nav.yaw = Math.atan2(tx, tz);
        nav.bank += (targetBank - nav.bank) * (1 - Math.exp(-dt * 4.5));

        camPos.set(nav.camX, nav.camY, nav.camZ);
        lookTarget.set(nav.camX + tx * 85, 11.5 + driftY * 0.25, nav.camZ + tz * 85);
        camera.position.copy(camPos);
        camera.lookAt(lookTarget);
        camera.rotateZ(nav.bank);
        camForward.set(tx, 0, tz);
    }

    // --- Audio Reactivity State ---
    let analyserNode = null;
    let isAudioPlaying = () => false;
    let freqBins = null;
    let manualMetrics = null;
    const smoothAudio = { bass: 0, mid: 0, treble: 0 };

    function avgFreqBins(start, end) {
        const hi = Math.min(end, freqBins.length);
        let sum = 0;
        for (let i = start; i < hi; i++) sum += freqBins[i];
        return hi > start ? sum / ((hi - start) * 255) : 0;
    }

    function sampleAudio(dt) {
        let targetBass = 0;
        let targetMid = 0;
        let targetTreble = 0;

        if (manualMetrics) {
            targetBass = manualMetrics.bass;
            targetMid = manualMetrics.mid;
            targetTreble = manualMetrics.treble;
        } else if (analyserNode && isAudioPlaying()) {
            if (!freqBins || freqBins.length !== analyserNode.frequencyBinCount) {
                freqBins = new Uint8Array(analyserNode.frequencyBinCount);
            }
            analyserNode.getByteFrequencyData(freqBins);
            targetBass = avgFreqBins(1, 12);
            targetMid = avgFreqBins(12, 76);
            targetTreble = avgFreqBins(76, 220);
        }

        const alphaBass = 1 - Math.exp(-dt * 4.0);
        const alphaMid = 1 - Math.exp(-dt * 4.5);
        const alphaTreble = 1 - Math.exp(-dt * 5.5);
        smoothAudio.bass += (targetBass - smoothAudio.bass) * alphaBass;
        smoothAudio.mid += (targetMid - smoothAudio.mid) * alphaMid;
        smoothAudio.treble += (targetTreble - smoothAudio.treble) * alphaTreble;
    }

    // Wrap helper to keep dynamic entities within [-halfSpan, +halfSpan] of camera
    function wrapAround(val, center, halfSpan) {
        const span = halfSpan * 2;
        let d = val - center;
        if (d > halfSpan) d -= Math.ceil((d - halfSpan) / span) * span;
        else if (d < -halfSpan) d += Math.ceil((-d - halfSpan) / span) * span;
        return center + d;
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
        if (window.TuneAmpCity) {
            window.TuneAmpCity.getDebugState = () => ({
                active: false,
                frameCount,
                audio: { ...smoothAudio },
                blimpCount: blimps.length,
                rainCount,
                cameraX: nav.camX,
                cameraZ: nav.camZ,
                cameraYaw: nav.yaw,
                navMode: nav.mode,
            });
        }
    }

    // Initial grid build
    rebuildGridAround(0, 0);

    function tick(now) {
        if (disposed || document.hidden) {
            rafId = 0;
            return;
        }

        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;
        elapsed += dt;
        frameCount++;

        sampleAudio(dt);
        const { bass, mid, treble } = smoothAudio;

        const cruiseSpeed = 16.0 + bass * 6.0;
        advanceCamera(dt, cruiseSpeed, elapsed);

        // Keep sky dome & directional street light centered on camera
        skyDome.position.set(nav.camX, 0, nav.camZ);
        keyLight.position.set(nav.camX - 70, 160, nav.camZ + 40);
        streetBounce.position.set(nav.camX + camForward.x * 60, 26, nav.camZ + camForward.z * 60);

        // Recycle static 2D city grid whenever camera enters a new grid cell
        const curGx = Math.round(nav.camX / CELL_SIZE);
        const curGz = Math.round(nav.camZ / CELL_SIZE);
        if (curGx !== lastGridX || curGz !== lastGridZ) {
            rebuildGridAround(curGx, curGz);
        }

        // Subtle atmospheric audio reactivity
        bldgMatWarm.emissiveIntensity = 0.9 + bass * 0.4;
        bldgMatCool.emissiveIntensity = 0.86 + bass * 0.35;
        pyramidMat.emissiveIntensity = 0.84 + bass * 0.42;
        stallBodyMat.emissiveIntensity = 1.05 + bass * 0.35;
        streetBounce.intensity = 0.95 + bass * 0.42;
        scene.fog.density = 0.0046 - bass * 0.00035;
        for (const ng of neonGroups) ng.mat.opacity = 0.88 + bass * 0.12;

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
        const camYawForBillboard = Math.atan2(nav.camX - lookTarget.x, nav.camZ - lookTarget.z);
        for (let i = 0; i < smokeData.length; i++) {
            const sm = smokeData[i];
            sm.life += sm.speed * dt;
            if (sm.life >= 1) sm.life -= 1;

            const h = 4.6 + sm.life * 17.5;
            const swayX = Math.sin(elapsed * 0.85 + sm.phase + sm.life * 3.0) * (1.2 + sm.life * 2.0);
            const swayZ = Math.cos(elapsed * 0.72 + sm.phase) * (0.8 + sm.life * 1.4);
            // Fade-in quickly, expand, then shrink softly at top
            const envelope = Math.sin(sm.life * Math.PI);
            const scale = sm.baseScale * (0.65 + sm.life * 1.45) * (0.45 + envelope * 0.75);

            dummy.position.set(sm.ox + swayX, h, sm.oz + swayZ);
            dummy.rotation.set(0, camYawForBillboard, sm.phase + sm.life * 0.6);
            dummy.scale.set(scale, scale * 1.15, 1);
            dummy.updateMatrix();
            smokePlumes.setMatrixAt(i, dummy.matrix);

            // Warm amber near stall grill, cooling to misty cyan-white as it rises
            const warm = 1 - sm.life;
            tmpColor.setRGB(0.62 + warm * 0.38, 0.72 + warm * 0.08, 0.78 - warm * 0.25);
            smokePlumes.setColorAt(i, tmpColor);
        }
        smokePlumes.instanceMatrix.needsUpdate = true;
        if (smokePlumes.instanceColor) smokePlumes.instanceColor.needsUpdate = true;

        // Pedestrians with Textured Lighted Umbrellas
        const pedSpan = CELL_SIZE * 1.4;
        for (let i = 0; i < pedData.length; i++) {
            const p = pedData[i];
            if (p.axis === 0) {
                p.z += p.walkSpeed * dt;
                p.z = wrapAround(p.z, nav.camZ, pedSpan);
                const nearestRoadX = Math.round(wrapAround(p.x, nav.camX, pedSpan) / CELL_SIZE) * CELL_SIZE;
                p.x = nearestRoadX + p.laneOffset;
            } else {
                p.x += p.walkSpeed * dt;
                p.x = wrapAround(p.x, nav.camX, pedSpan);
                const nearestRoadZ = Math.round(wrapAround(p.z, nav.camZ, pedSpan) / CELL_SIZE) * CELL_SIZE;
                p.z = nearestRoadZ + p.laneOffset;
            }

            const bob = Math.abs(Math.sin(elapsed * 5.5 + p.phase)) * 0.16;

            dummy.position.set(p.x, 1.55 + bob * 0.5, p.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            pedBodies.setMatrixAt(i, dummy.matrix);

            dummy.position.set(p.x + 0.12, 2.6 + bob, p.z);
            dummy.rotation.set(0, 0, -0.08);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            umbrellaShafts.setMatrixAt(i, dummy.matrix);

            dummy.position.set(p.x + 0.16, 3.3 + bob, p.z);
            dummy.rotation.set(0, p.phase, -0.08);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            umbrellaCanopies.setMatrixAt(i, dummy.matrix);
        }
        pedBodies.instanceMatrix.needsUpdate = true;
        umbrellaShafts.instanceMatrix.needsUpdate = true;
        umbrellaCanopies.instanceMatrix.needsUpdate = true;

        // Blade Runner Style Ground Cars
        const carSpan = CELL_SIZE * 1.8;
        for (let i = 0; i < groundCarData.length; i++) {
            const c = groundCarData[i];
            let rotY;
            let fwdX;
            let fwdZ;
            if (c.axis === 0) {
                c.z += c.dir * c.speed * dt;
                c.z = wrapAround(c.z, nav.camZ, carSpan);
                const nearestRoadX = Math.round(wrapAround(c.x, nav.camX, carSpan) / CELL_SIZE) * CELL_SIZE;
                c.x = nearestRoadX + c.lateral;
                rotY = c.dir > 0 ? 0 : Math.PI;
                fwdX = 0;
                fwdZ = c.dir;
            } else {
                c.x += c.dir * c.speed * dt;
                c.x = wrapAround(c.x, nav.camX, carSpan);
                const nearestRoadZ = Math.round(wrapAround(c.z, nav.camZ, carSpan) / CELL_SIZE) * CELL_SIZE;
                c.z = nearestRoadZ + c.lateral;
                rotY = c.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
                fwdX = c.dir;
                fwdZ = 0;
            }

            // Wedge body
            dummy.position.set(c.x, 0.08, c.z);
            dummy.rotation.set(0, rotY, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            groundCarBodies.setMatrixAt(i, dummy.matrix);

            // Dual headlight bar
            dummy.position.set(c.x + fwdX * 2.42, 0.52, c.z + fwdZ * 2.42);
            dummy.rotation.set(0, rotY, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            groundCarHeads.setMatrixAt(i, dummy.matrix);

            // Full-width red taillight bar
            dummy.position.set(c.x - fwdX * 2.38, 0.62, c.z - fwdZ * 2.38);
            dummy.rotation.set(0, rotY, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            groundCarTails.setMatrixAt(i, dummy.matrix);

            // Soft headlight glow pool on wet asphalt ahead of car
            dummy.position.set(c.x + fwdX * 6.2, 0.09, c.z + fwdZ * 6.2);
            dummy.rotation.set(0, rotY, 0);
            dummy.scale.set(5.2, 1, 9.5);
            dummy.updateMatrix();
            groundCarPools.setMatrixAt(i, dummy.matrix);
        }
        groundCarBodies.instanceMatrix.needsUpdate = true;
        groundCarHeads.instanceMatrix.needsUpdate = true;
        groundCarTails.instanceMatrix.needsUpdate = true;
        groundCarPools.instanceMatrix.needsUpdate = true;

        // Overhead Hover Cars (Spinners)
        spinnerHeadMat.opacity = Math.min(1, 0.85 + treble * 0.25);
        spinnerTailMat.opacity = Math.min(1, 0.85 + treble * 0.25);
        for (let i = 0; i < spinnerData.length; i++) {
            const s = spinnerData[i];
            let rotY;
            let fwdX;
            let fwdZ;
            if (s.axis === 0) {
                s.z += s.dir * s.speed * dt;
                s.z = wrapAround(s.z, nav.camZ, carSpan);
                const nearestRoadX = Math.round(wrapAround(s.x, nav.camX, carSpan) / CELL_SIZE) * CELL_SIZE;
                s.x = nearestRoadX + s.lateral;
                rotY = s.dir > 0 ? 0 : Math.PI;
                fwdX = 0;
                fwdZ = s.dir;
            } else {
                s.x += s.dir * s.speed * dt;
                s.x = wrapAround(s.x, nav.camX, carSpan);
                const nearestRoadZ = Math.round(wrapAround(s.z, nav.camZ, carSpan) / CELL_SIZE) * CELL_SIZE;
                s.z = nearestRoadZ + s.lateral;
                rotY = s.dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
                fwdX = s.dir;
                fwdZ = 0;
            }

            dummy.position.set(s.x, s.y, s.z);
            dummy.rotation.set(0, rotY, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            spinnerChassis.setMatrixAt(i, dummy.matrix);

            dummy.position.set(s.x + fwdX * 2.5, s.y - 0.1, s.z + fwdZ * 2.5);
            dummy.scale.set(1, 1, s.scaleZ + treble * 0.35);
            dummy.updateMatrix();
            spinnerHeads.setMatrixAt(i, dummy.matrix);

            dummy.position.set(s.x - fwdX * 2.8, s.y - 0.1, s.z - fwdZ * 2.8);
            dummy.scale.set(1, 1, s.scaleZ + treble * 0.45);
            dummy.updateMatrix();
            spinnerTails.setMatrixAt(i, dummy.matrix);
        }
        spinnerChassis.instanceMatrix.needsUpdate = true;
        spinnerHeads.instanceMatrix.needsUpdate = true;
        spinnerTails.instanceMatrix.needsUpdate = true;

        // Advertising Blimps & Sweeping Searchlights
        const blimpSpan = 260;
        for (const blimp of blimps) {
            blimp.group.position.x = wrapAround(
                blimp.group.position.x + Math.sin(blimp.cfg.yaw) * blimp.cfg.speed * dt,
                nav.camX,
                blimpSpan,
            );
            blimp.group.position.z = wrapAround(
                blimp.group.position.z + Math.cos(blimp.cfg.yaw) * blimp.cfg.speed * dt,
                nav.camZ,
                blimpSpan,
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

            const wx = nav.camX + rx;
            const wz = nav.camZ + rz;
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
        setAudioSource(analyser, playingFn) {
            analyserNode = analyser;
            isAudioPlaying = typeof playingFn === "function" ? playingFn : () => false;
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
                blimpCount: blimps.length,
                rainCount,
                cameraX: nav.camX,
                cameraZ: nav.camZ,
                cameraYaw: nav.yaw,
                navMode: nav.mode,
            };
        },
    };

    start();
}

initCity();
