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

    // Weathered dark concrete / steel base
    dCtx.fillStyle = "#0a1115";
    dCtx.fillRect(0, 0, size, size);
    eCtx.fillStyle = "#000000";
    eCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = "#b0b0b0";
    rCtx.fillRect(0, 0, size, size);

    // Architectural concrete panel grid & grime seams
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

    // Grime & vertical rain-drip streaks
    for (let i = 0; i < 160; i++) {
        const gx = rand() * size;
        const gy = rand() * size;
        const gw = 2 + rand() * 8;
        const gh = 30 + rand() * 140;
        const alpha = 0.08 + rand() * 0.2;
        dCtx.fillStyle = `rgba(3, 6, 8, ${alpha.toFixed(3)})`;
        dCtx.fillRect(gx, gy, gw, gh);
        // Wet streaks are smoother (darker in roughness map)
        rCtx.fillStyle = `rgba(45, 45, 45, ${(alpha * 1.5).toFixed(3)})`;
        rCtx.fillRect(gx, gy, gw * 0.7, gh);
    }

    // Lit windows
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

            // Window glass is slick/reflective in roughness map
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

function createRoadTextures() {
    const rand = mulberry32(9001);
    const w = 512;
    const h = 1024;

    const diffCanvas = document.createElement("canvas");
    diffCanvas.width = w;
    diffCanvas.height = h;
    const dCtx = diffCanvas.getContext("2d");

    const emisCanvas = document.createElement("canvas");
    emisCanvas.width = w;
    emisCanvas.height = h;
    const eCtx = emisCanvas.getContext("2d");

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rCtx = roughCanvas.getContext("2d");

    // Dark grimy wet asphalt base
    dCtx.fillStyle = "#080c0f";
    dCtx.fillRect(0, 0, w, h);
    eCtx.fillStyle = "#000000";
    eCtx.fillRect(0, 0, w, h);
    rCtx.fillStyle = "#9e9e9e";
    rCtx.fillRect(0, 0, w, h);

    // Asphalt grain, oil stains, and grime patches
    for (let i = 0; i < 420; i++) {
        const x = rand() * w;
        const y = rand() * h;
        const rw = 4 + rand() * 34;
        const rh = 6 + rand() * 60;
        const shade = Math.floor(8 + rand() * 14);
        dCtx.fillStyle = `rgba(${shade}, ${shade + 4}, ${shade + 6}, 0.45)`;
        dCtx.fillRect(x, y, rw, rh);
    }

    // Faded center dashed lane markings
    dCtx.fillStyle = "rgba(180, 145, 92, 0.34)";
    for (let y = 16; y < h; y += 96) {
        dCtx.fillRect(w * 0.5 - 4, y, 8, 44);
    }

    // Curb gutters & storm grates along road edges
    dCtx.fillStyle = "#040709";
    dCtx.fillRect(0, 0, 26, h);
    dCtx.fillRect(w - 26, 0, 26, h);

    // Organic rain puddles catching shimmering neon reflections (amber, cyan, magenta)
    const neonColors = [
        "rgba(255, 162, 76, 0.55)",
        "rgba(72, 232, 218, 0.50)",
        "rgba(255, 84, 128, 0.44)",
        "rgba(255, 200, 124, 0.46)",
    ];
    for (let i = 0; i < 34; i++) {
        const px = 38 + rand() * (w - 76);
        const py = rand() * h;
        const rx = 18 + rand() * 44;
        const ry = 36 + rand() * 92;
        const color = neonColors[Math.floor(rand() * neonColors.length)];

        // Mirror-smooth roughness inside puddle
        const rGrad = rCtx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
        rGrad.addColorStop(0.0, "#101010");
        rGrad.addColorStop(0.75, "#242424");
        rGrad.addColorStop(1.0, "rgba(158, 158, 158, 0)");
        rCtx.save();
        rCtx.translate(px, py);
        rCtx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
        rCtx.translate(-px, -py);
        rCtx.fillStyle = rGrad;
        rCtx.beginPath();
        rCtx.arc(px, py, Math.max(rx, ry), 0, Math.PI * 2);
        rCtx.fill();
        rCtx.restore();

        // Shimmering neon reflection stretched vertically along the puddle
        const eGrad = eCtx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
        eGrad.addColorStop(0.0, color);
        eGrad.addColorStop(0.55, color.replace(/0\.\d+\)/, "0.22)"));
        eGrad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
        eCtx.save();
        eCtx.translate(px, py);
        eCtx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
        eCtx.translate(-px, -py);
        eCtx.fillStyle = eGrad;
        eCtx.beginPath();
        eCtx.arc(px, py, Math.max(rx, ry), 0, Math.PI * 2);
        eCtx.fill();
        eCtx.restore();
    }

    // Wet specular shimmer streaks from street rain
    for (let i = 0; i < 90; i++) {
        const sx = 24 + rand() * (w - 48);
        const sy = rand() * h;
        const sh = 14 + rand() * 55;
        eCtx.fillStyle = rand() < 0.5 ? "rgba(255, 174, 96, 0.16)" : "rgba(96, 232, 224, 0.14)";
        eCtx.fillRect(sx, sy, 2 + rand() * 3, sh);
    }

    const map = new THREE.CanvasTexture(diffCanvas);
    const emissiveMap = new THREE.CanvasTexture(emisCanvas);
    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    for (const tex of [map, emissiveMap, roughnessMap]) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(1, 7);
        tex.anisotropy = 4;
    }
    map.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    return { map, emissiveMap, roughnessMap };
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

function createHorizonTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    const vGrad = ctx.createLinearGradient(0, 0, 0, 512);
    vGrad.addColorStop(0.0, "#04080b");
    vGrad.addColorStop(0.38, "#08171e");
    vGrad.addColorStop(0.56, "#12343c");
    vGrad.addColorStop(0.68, "#3e2d22");
    vGrad.addColorStop(0.78, "#1b2428");
    vGrad.addColorStop(1.0, "#05090c");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 512, 512);

    const rGrad = ctx.createRadialGradient(256, 330, 12, 256, 330, 220);
    rGrad.addColorStop(0.0, "rgba(255, 168, 92, 0.44)");
    rGrad.addColorStop(0.38, "rgba(92, 196, 188, 0.22)");
    rGrad.addColorStop(1.0, "rgba(10, 20, 26, 0.0)");
    ctx.fillStyle = rGrad;
    ctx.fillRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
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
    renderer.toneMappingExposure = 1.18;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060e12);
    scene.fog = new THREE.FogExp2(0x07151b, 0.0044);

    const camera = new THREE.PerspectiveCamera(
        58,
        window.innerWidth / Math.max(window.innerHeight, 1),
        0.5,
        540,
    );
    // Elevated street-canyon altitude: street life legible in lower third, skyline & blimps above
    camera.position.set(0, 25, 0);

    // Lighting
    const ambient = new THREE.AmbientLight(0x1b3740, 1.15);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0x3a7c8c, 0x382012, 1.05);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0x6bd4dc, 0.9);
    keyLight.position.set(-70, 160, 40);
    scene.add(keyLight);

    const streetBounce = new THREE.DirectionalLight(0xff9b4a, 0.72);
    streetBounce.position.set(40, 18, -140);
    scene.add(streetBounce);

    // Distant horizon smog backdrop
    const horizonMat = new THREE.MeshBasicMaterial({
        map: createHorizonTexture(),
        fog: false,
        depthWrite: false,
    });
    const horizonPlane = new THREE.Mesh(new THREE.PlaneGeometry(920, 460), horizonMat);
    horizonPlane.position.set(0, 62, -430);
    scene.add(horizonPlane);

    const Z_NEAR = 45;
    const Z_FAR = -395;
    const Z_SPAN = Z_NEAR - Z_FAR;

    const rand = mulberry32(2049);

    // --- 1. Wet Asphalt Canyon Street & Sidewalks ---
    const roadTex = createRoadTextures();
    const roadMat = new THREE.MeshStandardMaterial({
        color: 0x182226,
        map: roadTex.map,
        emissive: 0xffffff,
        emissiveMap: roadTex.emissiveMap,
        emissiveIntensity: 0.95,
        roughness: 1.0,
        roughnessMap: roadTex.roughnessMap,
        metalness: 0.45,
    });
    const roadMesh = new THREE.Mesh(new THREE.PlaneGeometry(34, Z_SPAN + 40), roadMat);
    roadMesh.rotation.x = -Math.PI / 2;
    roadMesh.position.set(0, 0, -175);
    scene.add(roadMesh);

    const sidewalkMat = new THREE.MeshStandardMaterial({
        color: 0x141d21,
        roughness: 0.32,
        metalness: 0.35,
    });
    const sidewalkGeo = new THREE.BoxGeometry(16, 1.1, Z_SPAN + 40);
    const leftSidewalk = new THREE.Mesh(sidewalkGeo, sidewalkMat);
    leftSidewalk.position.set(-25, 0.05, -175);
    const rightSidewalk = new THREE.Mesh(sidewalkGeo, sidewalkMat);
    rightSidewalk.position.set(25, 0.05, -175);
    scene.add(leftSidewalk, rightSidewalk);

    // --- 2. Megastructures (Grime + Roughness + Emissive Windows) ---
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
    const warmCount = 150;
    const coolCount = 150;
    const warmBuildings = new THREE.InstancedMesh(boxGeo, bldgMatWarm, warmCount);
    const coolBuildings = new THREE.InstancedMesh(boxGeo, bldgMatCool, coolCount);
    scene.add(warmBuildings, coolBuildings);

    const bldgDataWarm = [];
    const bldgDataCool = [];
    const spireData = [];
    const beaconData = [];
    const greebleData = [];

    function populateBuildings(targetList, count, isWarm) {
        for (let i = 0; i < count; i++) {
            const side = rand() < 0.5 ? -1 : 1;
            const row = rand();
            // Front canyon walls sit right behind the sidewalks (|x| >= 38)
            const xDist = row < 0.54 ? 39 + rand() * 28 : 70 + rand() * 115;
            const x = side * xDist;
            const z = Z_FAR + rand() * Z_SPAN;
            const w = 13 + rand() * 20;
            const d = 13 + rand() * 22;
            const h = row < 0.54 ? 85 + rand() * 125 : 110 + rand() * 160;
            const y = h * 0.5;
            targetList.push({ x, y, z, w, h, d });

            // Facade greebles (AC blocks, ledges, pipes) on canyon-facing buildings
            if (row < 0.54 && rand() < 0.55) {
                const faceX = x - side * (w * 0.5 + 0.9);
                greebleData.push({
                    x: faceX,
                    y: 12 + rand() * 55,
                    z: z + (rand() - 0.5) * d * 0.6,
                    w: 1.8 + rand() * 2.2,
                    h: 2.2 + rand() * 4.5,
                    d: 3.5 + rand() * 6.5,
                });
            }

            if (h > 130 && rand() < 0.48) {
                const spireH = 14 + rand() * 24;
                spireData.push({
                    x,
                    y: h + spireH * 0.5,
                    z,
                    r: 0.35 + rand() * 0.35,
                    h: spireH,
                });
                beaconData.push({
                    x,
                    y: h + spireH + 0.6,
                    z,
                    phase: rand() * Math.PI * 2,
                    speed: 1.8 + rand() * 2.2,
                    isAmber: isWarm || rand() < 0.4,
                });
            }
        }
    }
    populateBuildings(bldgDataWarm, warmCount, true);
    populateBuildings(bldgDataCool, coolCount, false);

    // Architectural Greebles & Canyon Skybridges
    const darkMetalMat = new THREE.MeshStandardMaterial({
        color: 0x121b20,
        roughness: 0.45,
        metalness: 0.65,
    });
    const greebles = new THREE.InstancedMesh(boxGeo, darkMetalMat, Math.max(greebleData.length, 1));
    scene.add(greebles);

    const bridgeCount = 6;
    const bridges = new THREE.InstancedMesh(boxGeo, darkMetalMat, bridgeCount);
    scene.add(bridges);
    const bridgeData = [];
    for (let i = 0; i < bridgeCount; i++) {
        bridgeData.push({
            x: 0,
            y: 42 + (i % 3) * 14 + rand() * 6,
            z: Z_FAR + (i / bridgeCount) * Z_SPAN + 20,
            w: 76,
            h: 2.8 + rand() * 1.8,
            d: 4.5 + rand() * 2.5,
        });
    }

    // --- 3. Tyrell-Inspired Stepped / Pyramid Megastructures ---
    const pyramidGeo = new THREE.CylinderGeometry(0.4, 1.0, 1, 4);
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
    const pyramidCount = 16;
    const pyramids = new THREE.InstancedMesh(pyramidGeo, pyramidMat, pyramidCount);
    scene.add(pyramids);

    const pyramidData = [];
    for (let i = 0; i < pyramidCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const x = side * (66 + rand() * 75);
        const z = Z_FAR + (i / pyramidCount) * Z_SPAN + (rand() - 0.5) * 18;
        const radius = 26 + rand() * 22;
        const h = 135 + rand() * 95;
        pyramidData.push({ x, y: h * 0.5, z, radius, h });
    }

    // --- 4. Rooftop Spires & Blinking Aviation Beacons ---
    const spireGeo = new THREE.CylinderGeometry(0.2, 0.8, 1, 6);
    const spires = new THREE.InstancedMesh(spireGeo, darkMetalMat, Math.max(spireData.length, 1));
    scene.add(spires);

    const beaconGeo = new THREE.SphereGeometry(0.85, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const beacons = new THREE.InstancedMesh(beaconGeo, beaconMat, Math.max(beaconData.length, 1));
    scene.add(beacons);

    // --- 5. Street Vendors (Noodle Stalls / Kiosks) & Warm Light Pools ---
    const vendorCount = 34;
    const vendorAwningMesh = new THREE.InstancedMesh(boxGeo, darkMetalMat, vendorCount);
    const vendorGlowMat = new THREE.MeshBasicMaterial({ color: 0xffa64d });
    const vendorCounterMesh = new THREE.InstancedMesh(boxGeo, vendorGlowMat, vendorCount);
    const vendorPoolTex = createSoftGlowTexture("rgba(255, 168, 76, 0.62)", "rgba(255, 118, 42, 0.20)");
    const vendorPoolMat = new THREE.MeshBasicMaterial({
        map: vendorPoolTex,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const poolGeo = new THREE.PlaneGeometry(1, 1);
    poolGeo.rotateX(-Math.PI / 2);
    const vendorPools = new THREE.InstancedMesh(poolGeo, vendorPoolMat, vendorCount);
    scene.add(vendorAwningMesh, vendorCounterMesh, vendorPools);

    const vendorData = [];
    for (let i = 0; i < vendorCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        vendorData.push({
            side,
            x: side * (25.5 + rand() * 2.5),
            z: Z_FAR + (i / vendorCount) * Z_SPAN + (rand() - 0.5) * 6,
            w: 4.5 + rand() * 2.5,
            d: 7.5 + rand() * 4.5,
        });
    }

    // --- 6. Rising Street Steam / Cooking Exhaust Plumes ---
    const steamCount = 46;
    const steamTex = createSoftGlowTexture("rgba(180, 224, 232, 0.32)", "rgba(110, 170, 185, 0.09)");
    const steamMat = new THREE.MeshBasicMaterial({
        map: steamTex,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const steamGeo = new THREE.PlaneGeometry(1, 1);
    const steamPlumes = new THREE.InstancedMesh(steamGeo, steamMat, steamCount);
    scene.add(steamPlumes);

    const steamData = [];
    for (let i = 0; i < steamCount; i++) {
        const side = rand() < 0.5 ? -1 : 1;
        steamData.push({
            x: side * (16 + rand() * 10),
            y: 2 + rand() * 14,
            z: Z_FAR + rand() * Z_SPAN,
            speedY: 1.8 + rand() * 2.2,
            baseScale: 5 + rand() * 6,
            phase: rand() * Math.PI * 2,
        });
    }

    // --- 7. Pedestrians with Lighted Blade Runner Umbrellas ---
    const pedCount = 72;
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

    const canopyGeo = new THREE.ConeGeometry(1.18, 0.52, 10);
    const canopyMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const umbrellaCanopies = new THREE.InstancedMesh(canopyGeo, canopyMat, pedCount);
    scene.add(pedBodies, umbrellaShafts, umbrellaCanopies);

    const umbrellaColors = [0x76f7ec, 0xe8fbff, 0xffc682, 0x8ae8ff];
    const pedData = [];
    const tmpColor = new THREE.Color();
    for (let i = 0; i < pedCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const dir = rand() < 0.5 ? 1 : -1;
        pedData.push({
            x: side * (18.2 + rand() * 4.6),
            z: Z_FAR + rand() * Z_SPAN,
            walkSpeed: dir * (1.6 + rand() * 1.4),
            phase: rand() * Math.PI * 2,
        });
        tmpColor.setHex(umbrellaColors[Math.floor(rand() * umbrellaColors.length)]);
        umbrellaCanopies.setColorAt(i, tmpColor);
    }
    if (umbrellaCanopies.instanceColor) umbrellaCanopies.instanceColor.needsUpdate = true;

    // --- 8. Vertical Neon Signage along Canyon Facades ---
    const neonConfigs = [
        { primary: "#55f5e0", accent: "#ffb775", label: "NEO09" },
        { primary: "#ff9b4a", accent: "#6ee7d8", label: "TYRLL" },
        { primary: "#ff5c7c", accent: "#8cd6c8", label: "SYNTH" },
        { primary: "#66e8ff", accent: "#ff944d", label: "OFFWD" },
    ];
    const neonGroups = neonConfigs.map((cfg, idx) => {
        const mat = new THREE.MeshBasicMaterial({
            map: createNeonSignTexture(500 + idx * 37, cfg.primary, cfg.accent, cfg.label),
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.92,
        });
        const count = 14;
        const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, count);
        scene.add(mesh);
        const items = [];
        for (let i = 0; i < count; i++) {
            const side = rand() < 0.5 ? -1 : 1;
            items.push({
                x: side * (31 + rand() * 10),
                y: 18 + rand() * 62,
                z: Z_FAR + rand() * Z_SPAN,
                w: 3.4 + rand() * 2.8,
                h: 16 + rand() * 18,
                rotY: side > 0 ? -Math.PI * 0.35 : Math.PI * 0.35,
            });
        }
        return { mesh, mat, items };
    });

    // --- 9. Hover Cars (Spinners) with Dark Chassis + Light Trails ---
    const oncomingCount = 52;
    const recedingCount = 52;
    const carChassisGeo = new THREE.BoxGeometry(1.8, 0.75, 4.2);
    const carStreakGeo = new THREE.BoxGeometry(0.28, 0.16, 5.4);
    const oncomingMat = new THREE.MeshBasicMaterial({
        color: 0xffd699,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const recedingMat = new THREE.MeshBasicMaterial({
        color: 0xff3b47,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const oncomingChassis = new THREE.InstancedMesh(carChassisGeo, darkMetalMat, oncomingCount);
    const recedingChassis = new THREE.InstancedMesh(carChassisGeo, darkMetalMat, recedingCount);
    const oncomingCars = new THREE.InstancedMesh(carStreakGeo, oncomingMat, oncomingCount);
    const recedingCars = new THREE.InstancedMesh(carStreakGeo, recedingMat, recedingCount);
    scene.add(oncomingChassis, recedingChassis, oncomingCars, recedingCars);

    const oncomingData = [];
    const recedingData = [];
    for (let i = 0; i < oncomingCount; i++) {
        oncomingData.push({
            x: -17 + rand() * 14,
            y: 12 + rand() * 54,
            z: Z_FAR + rand() * Z_SPAN,
            speed: 36 + rand() * 42,
            scaleZ: 0.75 + rand() * 0.8,
        });
    }
    for (let i = 0; i < recedingCount; i++) {
        recedingData.push({
            x: 3 + rand() * 14,
            y: 12 + rand() * 54,
            z: Z_FAR + rand() * Z_SPAN,
            speed: 30 + rand() * 38,
            scaleZ: 1.0 + rand() * 1.1,
        });
    }

    // --- 10. Advertising Blimps with Billboards & Sweeping Searchlights ---
    const searchlightTex = createSearchlightTexture();
    const blimpConfigs = [
        {
            title: "OFF-WORLD",
            subtitle: "A NEW LIFE AWAITS",
            primary: "#6ef5e4",
            secondary: "#ffb775",
            x: -16,
            y: 56,
            z: -108,
            yaw: 0.72,
            speed: 4.5,
        },
        {
            title: "TYRELL // 49",
            subtitle: "MORE HUMAN THAN HUMAN",
            primary: "#ffb469",
            secondary: "#75e8db",
            x: 18,
            y: 68,
            z: -215,
            yaw: -0.58,
            speed: 3.8,
        },
        {
            title: "TUNEAMP FM",
            subtitle: "SECTOR 09 · SYNTH NOIR",
            primary: "#72ecff",
            secondary: "#ff728a",
            x: -8,
            y: 62,
            z: -325,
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
        group.position.set(cfg.x, cfg.y, cfg.z);
        group.rotation.y = cfg.yaw || 0;

        const hull = new THREE.Mesh(hullGeo, hullMat);
        hull.scale.set(6.8, 5.4, 22);
        group.add(hull);

        const billboardTex = createBlimpBillboardTexture(
            cfg.title,
            cfg.subtitle,
            cfg.primary,
            cfg.secondary,
        );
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
        blimps.push({
            group,
            cfg,
            billboardMat,
            lightMat,
            coneA,
            coneB,
            phase: i * 2.1,
        });
    }

    // --- 11. Continuous 3D Falling Rain Streaks ---
    const rainCount = 2400;
    const rainPositions = new Float32Array(rainCount * 6);
    const rainColors = new Float32Array(rainCount * 6);
    const rainSpeeds = new Float32Array(rainCount);
    const rainLengths = new Float32Array(rainCount);

    const rainBounds = { x: 75, yMin: 0, yMax: 96, zNear: 18, zFar: -170 };
    for (let i = 0; i < rainCount; i++) {
        const x = (rand() - 0.5) * rainBounds.x * 2;
        const y = rainBounds.yMin + rand() * (rainBounds.yMax - rainBounds.yMin);
        const z = rainBounds.zFar + rand() * (rainBounds.zNear - rainBounds.zFar);
        const len = 1.8 + rand() * 3.0;
        rainSpeeds[i] = 58 + rand() * 44;
        rainLengths[i] = len;

        const idx = i * 6;
        rainPositions[idx] = x;
        rainPositions[idx + 1] = y;
        rainPositions[idx + 2] = z;
        rainPositions[idx + 3] = x - 0.35;
        rainPositions[idx + 4] = y - len;
        rainPositions[idx + 5] = z;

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
        opacity: 0.36,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
    });
    const rain = new THREE.LineSegments(rainGeo, rainMat);
    scene.add(rain);

    // --- Audio Reactivity State ---
    let analyserNode = null;
    let isAudioPlaying = () => false;
    let freqBins = null;
    let manualMetrics = null;
    const smoothAudio = { bass: 0, mid: 0, treble: 0 };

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

            const avg = (start, end) => {
                const hi = Math.min(end, freqBins.length);
                let sum = 0;
                for (let i = start; i < hi; i++) sum += freqBins[i];
                return hi > start ? sum / ((hi - start) * 255) : 0;
            };
            targetBass = avg(1, 12);
            targetMid = avg(12, 76);
            targetTreble = avg(76, 220);
        }

        const alphaBass = 1 - Math.exp(-dt * 4.0);
        const alphaMid = 1 - Math.exp(-dt * 4.5);
        const alphaTreble = 1 - Math.exp(-dt * 5.5);
        smoothAudio.bass += (targetBass - smoothAudio.bass) * alphaBass;
        smoothAudio.mid += (targetMid - smoothAudio.mid) * alphaMid;
        smoothAudio.treble += (targetTreble - smoothAudio.treble) * alphaTreble;
    }

    const dummy = new THREE.Object3D();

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
                cameraZ: camera.position.z,
            });
        }
    }

    function updateInstancedBoxes(mesh, list, dz) {
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            item.z += dz;
            if (item.z > Z_NEAR) item.z -= Z_SPAN;
            dummy.position.set(item.x, item.y, item.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(item.w, item.h, item.d);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
    }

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

        const cruiseSpeed = 15.5 + bass * 6.5;
        const dz = cruiseSpeed * dt;

        // Scroll wet asphalt & puddles smoothly with camera flight
        const roadStep = (dz / (Z_SPAN + 40)) * 7;
        roadTex.map.offset.y = (roadTex.map.offset.y + roadStep) % 1;
        roadTex.emissiveMap.offset.y = roadTex.map.offset.y;
        roadTex.roughnessMap.offset.y = roadTex.map.offset.y;

        // Elevated street-canyon camera with gentle organic drift
        const driftX = Math.sin(elapsed * 0.21) * 3.2 + Math.sin(elapsed * 0.09) * 1.6;
        const driftY = Math.sin(elapsed * 0.17) * 1.6;
        camera.position.set(driftX, 25 + driftY, 0);
        camera.lookAt(driftX * 0.4, 15.5 + driftY * 0.3, -155);
        camera.rotation.z += -Math.cos(elapsed * 0.21) * 0.018;

        // Subtle atmospheric audio reactivity
        bldgMatWarm.emissiveIntensity = 0.9 + bass * 0.4;
        bldgMatCool.emissiveIntensity = 0.86 + bass * 0.35;
        pyramidMat.emissiveIntensity = 0.84 + bass * 0.42;
        roadMat.emissiveIntensity = 0.95 + bass * 0.38;
        horizonPlane.position.y = 62 + bass * 7;
        streetBounce.intensity = 0.72 + bass * 0.42;
        scene.fog.density = 0.0044 - bass * 0.00035;

        // Buildings, greebles, and skybridges
        updateInstancedBoxes(warmBuildings, bldgDataWarm, dz);
        updateInstancedBoxes(coolBuildings, bldgDataCool, dz);
        updateInstancedBoxes(greebles, greebleData, dz);
        updateInstancedBoxes(bridges, bridgeData, dz);

        // Pyramids
        for (let i = 0; i < pyramidData.length; i++) {
            const p = pyramidData[i];
            p.z += dz;
            if (p.z > Z_NEAR) p.z -= Z_SPAN;
            dummy.position.set(p.x, p.y, p.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(p.radius, p.h, p.radius);
            dummy.updateMatrix();
            pyramids.setMatrixAt(i, dummy.matrix);
        }
        pyramids.instanceMatrix.needsUpdate = true;

        // Spires & Blinking Beacons
        for (let i = 0; i < spireData.length; i++) {
            const s = spireData[i];
            s.z += dz;
            if (s.z > Z_NEAR) s.z -= Z_SPAN;
            dummy.position.set(s.x, s.y, s.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(s.r, s.h, s.r);
            dummy.updateMatrix();
            spires.setMatrixAt(i, dummy.matrix);
        }
        spires.instanceMatrix.needsUpdate = true;

        for (let i = 0; i < beaconData.length; i++) {
            const b = beaconData[i];
            b.z += dz;
            if (b.z > Z_NEAR) b.z -= Z_SPAN;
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

        // Street Vendors & Warm Sidewalk Light Pools
        for (let i = 0; i < vendorData.length; i++) {
            const v = vendorData[i];
            v.z += dz;
            if (v.z > Z_NEAR) v.z -= Z_SPAN;

            // Awning roof
            dummy.position.set(v.x, 4.4, v.z);
            dummy.rotation.set(0, 0, v.side * 0.14);
            dummy.scale.set(v.w + 1.2, 0.45, v.d + 0.8);
            dummy.updateMatrix();
            vendorAwningMesh.setMatrixAt(i, dummy.matrix);

            // Warm glowing stall counter / interior
            dummy.position.set(v.x + v.side * 0.4, 2.2, v.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(v.w * 0.75, 2.6, v.d * 0.82);
            dummy.updateMatrix();
            vendorCounterMesh.setMatrixAt(i, dummy.matrix);

            // Warm light pool spilling across wet sidewalk & street edge
            dummy.position.set(v.x - v.side * 5.2, 0.65, v.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(14, 1, 14);
            dummy.updateMatrix();
            vendorPools.setMatrixAt(i, dummy.matrix);
        }
        vendorAwningMesh.instanceMatrix.needsUpdate = true;
        vendorCounterMesh.instanceMatrix.needsUpdate = true;
        vendorPools.instanceMatrix.needsUpdate = true;

        // Rising Street Steam Plumes
        for (let i = 0; i < steamData.length; i++) {
            const st = steamData[i];
            st.z += dz;
            if (st.z > Z_NEAR) st.z -= Z_SPAN;
            st.y += st.speedY * dt;
            if (st.y > 22) st.y = 1.2;
            const sway = Math.sin(elapsed * 0.9 + st.phase) * 0.9;
            const scale = st.baseScale * (0.75 + (st.y / 22) * 0.8);
            dummy.position.set(st.x + sway, st.y, st.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(scale, scale * 1.15, 1);
            dummy.updateMatrix();
            steamPlumes.setMatrixAt(i, dummy.matrix);
        }
        steamPlumes.instanceMatrix.needsUpdate = true;

        // Pedestrians with Lighted Blade Runner Umbrellas
        for (let i = 0; i < pedData.length; i++) {
            const p = pedData[i];
            p.z += dz + p.walkSpeed * dt;
            if (p.z > Z_NEAR) p.z -= Z_SPAN;
            else if (p.z < Z_FAR) p.z += Z_SPAN;

            const bob = Math.abs(Math.sin(elapsed * 5.5 + p.phase)) * 0.16;

            // Dark-coated pedestrian silhouette
            dummy.position.set(p.x, 1.5 + bob * 0.5, p.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            pedBodies.setMatrixAt(i, dummy.matrix);

            // Glowing umbrella shaft
            dummy.position.set(p.x + 0.12, 2.55 + bob, p.z);
            dummy.rotation.set(0, 0, -0.08);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            umbrellaShafts.setMatrixAt(i, dummy.matrix);

            // Illuminated umbrella canopy
            dummy.position.set(p.x + 0.16, 3.25 + bob, p.z);
            dummy.rotation.set(0, 0, -0.08);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            umbrellaCanopies.setMatrixAt(i, dummy.matrix);
        }
        pedBodies.instanceMatrix.needsUpdate = true;
        umbrellaShafts.instanceMatrix.needsUpdate = true;
        umbrellaCanopies.instanceMatrix.needsUpdate = true;

        // Vertical Neon Signs
        for (const group of neonGroups) {
            group.mat.opacity = 0.88 + bass * 0.12;
            for (let i = 0; i < group.items.length; i++) {
                const item = group.items[i];
                item.z += dz;
                if (item.z > Z_NEAR) item.z -= Z_SPAN;
                dummy.position.set(item.x, item.y, item.z);
                dummy.rotation.set(0, item.rotY, 0);
                dummy.scale.set(item.w, item.h, 1);
                dummy.updateMatrix();
                group.mesh.setMatrixAt(i, dummy.matrix);
            }
            group.mesh.instanceMatrix.needsUpdate = true;
        }

        // Hover Cars (Spinners) Chassis + Light Trails
        oncomingMat.opacity = Math.min(1, 0.88 + treble * 0.25);
        recedingMat.opacity = Math.min(1, 0.88 + treble * 0.25);
        for (let i = 0; i < oncomingData.length; i++) {
            const c = oncomingData[i];
            c.z += (c.speed + cruiseSpeed) * dt;
            if (c.z > Z_NEAR) c.z -= Z_SPAN;
            dummy.position.set(c.x, c.y, c.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            oncomingChassis.setMatrixAt(i, dummy.matrix);

            dummy.position.set(c.x, c.y - 0.1, c.z + 2.4);
            dummy.scale.set(1, 1, c.scaleZ + treble * 0.35);
            dummy.updateMatrix();
            oncomingCars.setMatrixAt(i, dummy.matrix);
        }
        oncomingChassis.instanceMatrix.needsUpdate = true;
        oncomingCars.instanceMatrix.needsUpdate = true;

        for (let i = 0; i < recedingData.length; i++) {
            const c = recedingData[i];
            c.z -= c.speed * dt;
            if (c.z < Z_FAR) c.z += Z_SPAN;
            dummy.position.set(c.x, c.y, c.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            recedingChassis.setMatrixAt(i, dummy.matrix);

            dummy.position.set(c.x, c.y - 0.1, c.z + 2.6);
            dummy.scale.set(1, 1, c.scaleZ + treble * 0.45);
            dummy.updateMatrix();
            recedingCars.setMatrixAt(i, dummy.matrix);
        }
        recedingChassis.instanceMatrix.needsUpdate = true;
        recedingCars.instanceMatrix.needsUpdate = true;

        // Advertising Blimps & Sweeping Searchlights
        for (const blimp of blimps) {
            blimp.group.position.z += (blimp.cfg.speed + cruiseSpeed * 0.35) * dt;
            if (blimp.group.position.z > Z_NEAR + 30) {
                blimp.group.position.z -= Z_SPAN + 40;
            }
            blimp.group.position.y = blimp.cfg.y + Math.sin(elapsed * 0.4 + blimp.phase) * 2.0;
            blimp.billboardMat.opacity = Math.min(1, 0.88 + mid * 0.22);
            blimp.lightMat.opacity = 0.24 + mid * 0.22;

            blimp.coneA.rotation.z = Math.sin(elapsed * 0.65 + blimp.phase) * 0.42;
            blimp.coneA.rotation.x = Math.cos(elapsed * 0.45 + blimp.phase) * 0.18;
            blimp.coneB.rotation.z = Math.sin(elapsed * 0.55 + blimp.phase + 1.8) * 0.45;
            blimp.coneB.rotation.x = Math.cos(elapsed * 0.38 + blimp.phase + 1.1) * 0.16;
        }

        // Falling Rain Streaks
        rainMat.opacity = 0.34 + treble * 0.24;
        const posAttr = rainGeo.getAttribute("position");
        const arr = posAttr.array;
        const windX = -3.8 * dt;
        for (let i = 0; i < rainCount; i++) {
            const idx = i * 6;
            let x = arr[idx] + windX;
            let y = arr[idx + 1] - rainSpeeds[i] * dt;
            let z = arr[idx + 2] + dz * 1.15;

            if (y < rainBounds.yMin) {
                y = rainBounds.yMax;
                x = (rand() - 0.5) * rainBounds.x * 2;
            }
            if (z > rainBounds.zNear) {
                z = rainBounds.zFar;
            }
            if (x < -rainBounds.x) x += rainBounds.x * 2;

            const len = rainLengths[i];
            arr[idx] = x;
            arr[idx + 1] = y;
            arr[idx + 2] = z;
            arr[idx + 3] = x - 0.32;
            arr[idx + 4] = y - len;
            arr[idx + 5] = z;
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
                cameraZ: camera.position.z,
            };
        },
    };

    start();
}

initCity();
