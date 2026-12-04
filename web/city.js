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

function createWindowTexture(seed, warmBias = 0.55) {
    const rand = mulberry32(seed);
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#080f13";
    ctx.fillRect(0, 0, 512, 512);

    // Subtle concrete/steel panel ribbing
    ctx.fillStyle = "rgba(18, 34, 42, 0.35)";
    for (let x = 0; x < 512; x += 32) {
        ctx.fillRect(x, 0, 2, 512);
    }

    const cols = 16;
    const rows = 32;
    const cellW = 512 / cols;
    const cellH = 512 / rows;

    for (let r = 0; r < rows; r++) {
        // Occasional dark mechanical floor
        if (rand() < 0.14) continue;
        const floorLitChance = 0.22 + rand() * 0.45;
        const floorWarm = rand() < warmBias;

        for (let c = 0; c < cols; c++) {
            if (rand() > floorLitChance) continue;
            const x = c * cellW + 4;
            const y = r * cellH + 3;
            const w = cellW - 8;
            const h = cellH - 6;

            const roll = rand();
            let color;
            if (floorWarm ? roll < 0.72 : roll < 0.32) {
                // Warm sodium amber
                const palette = ["#ffb86c", "#ff9e44", "#ffd29d", "#e88438"];
                color = palette[Math.floor(rand() * palette.length)];
            } else if (roll < 0.9) {
                // Cool cyan / teal
                const palette = ["#6ee7d8", "#42c8c8", "#9ef0e4", "#2e9ea6"];
                color = palette[Math.floor(rand() * palette.length)];
            } else {
                // Soft crisp white
                color = "#e6f2ef";
            }

            ctx.globalAlpha = 0.35 + rand() * 0.65;
            ctx.fillStyle = color;
            ctx.fillRect(x, y, w, h);
        }
    }
    ctx.globalAlpha = 1;

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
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

    // Outer neon frame
    ctx.strokeStyle = primary;
    ctx.lineWidth = 6;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 18;
    ctx.strokeRect(10, 10, 108, 492);

    // Accent bars
    ctx.fillStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 14;
    ctx.fillRect(24, 28, 80, 10);
    ctx.fillRect(24, 474, 80, 10);

    // Vertical stylized glyphs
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

    // Deep luminous gradient backdrop
    const grad = ctx.createLinearGradient(0, 0, 512, 256);
    grad.addColorStop(0, "#071820");
    grad.addColorStop(0.5, "#0d2830");
    grad.addColorStop(1, "#1c1310");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    // Subtle geometric sun / horizon emblem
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

    // Glowing border
    ctx.strokeStyle = primary;
    ctx.lineWidth = 6;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 16;
    ctx.strokeRect(10, 10, 492, 236);

    // Title
    ctx.fillStyle = primary;
    ctx.shadowColor = primary;
    ctx.shadowBlur = 18;
    ctx.font = "bold 54px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(title, 34, 102);

    // Subtitle
    ctx.fillStyle = secondary;
    ctx.shadowColor = secondary;
    ctx.shadowBlur = 12;
    ctx.font = "600 22px monospace";
    ctx.fillText(subtitle, 36, 166);

    // Scanlines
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

function createHorizonTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    // Vertical atmospheric gradient: deep obsidian top -> teal haze -> warm sodium horizon -> dark abyss
    const vGrad = ctx.createLinearGradient(0, 0, 0, 512);
    vGrad.addColorStop(0.0, "#04080b");
    vGrad.addColorStop(0.38, "#08171e");
    vGrad.addColorStop(0.56, "#12343c");
    vGrad.addColorStop(0.67, "#3a2d24");
    vGrad.addColorStop(0.76, "#1b2428");
    vGrad.addColorStop(1.0, "#05090c");
    ctx.fillStyle = vGrad;
    ctx.fillRect(0, 0, 512, 512);

    // Soft central sodium-cyan horizon bloom
    const rGrad = ctx.createRadialGradient(256, 330, 12, 256, 330, 220);
    rGrad.addColorStop(0.0, "rgba(255, 168, 92, 0.42)");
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
    renderer.toneMappingExposure = 1.15;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060e12);
    scene.fog = new THREE.FogExp2(0x07151b, 0.0041);

    const camera = new THREE.PerspectiveCamera(
        58,
        window.innerWidth / Math.max(window.innerHeight, 1),
        0.5,
        540,
    );
    camera.position.set(0, 48, 0);

    // Lighting
    const ambient = new THREE.AmbientLight(0x1b3740, 1.15);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight(0x3a7c8c, 0x2a1a10, 1.0);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0x6bd4dc, 0.85);
    keyLight.position.set(-70, 160, 40);
    scene.add(keyLight);

    const underGlow = new THREE.DirectionalLight(0xff9b4a, 0.6);
    underGlow.position.set(40, -30, -160);
    scene.add(underGlow);

    // Distant horizon smog backdrop
    const horizonMat = new THREE.MeshBasicMaterial({
        map: createHorizonTexture(),
        fog: false,
        depthWrite: false,
    });
    const horizonPlane = new THREE.Mesh(new THREE.PlaneGeometry(920, 460), horizonMat);
    horizonPlane.position.set(0, 68, -430);
    scene.add(horizonPlane);

    // Shared recycling span along Z
    const Z_NEAR = 45;
    const Z_FAR = -395;
    const Z_SPAN = Z_NEAR - Z_FAR;

    const rand = mulberry32(2049);

    // --- 1. Megastructures (2 InstancedMeshes for window texture variety) ---
    const winTexWarm = createWindowTexture(101, 0.72);
    winTexWarm.repeat.set(2, 4);
    const winTexCool = createWindowTexture(202, 0.28);
    winTexCool.repeat.set(2, 4);

    const bldgMatWarm = new THREE.MeshStandardMaterial({
        color: 0x16242a,
        map: winTexWarm,
        emissive: 0xffffff,
        emissiveMap: winTexWarm,
        emissiveIntensity: 0.92,
        roughness: 0.55,
        metalness: 0.35,
    });
    const bldgMatCool = new THREE.MeshStandardMaterial({
        color: 0x122027,
        map: winTexCool,
        emissive: 0xffffff,
        emissiveMap: winTexCool,
        emissiveIntensity: 0.88,
        roughness: 0.5,
        metalness: 0.4,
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

    function populateBuildings(targetList, count, isWarm) {
        for (let i = 0; i < count; i++) {
            const side = rand() < 0.5 ? -1 : 1;
            const row = rand();
            // Canyon corridor stays open around |x| < 34 for wide cinematic skyline
            const xDist = row < 0.52 ? 36 + rand() * 34 : 72 + rand() * 120;
            const x = side * xDist;
            const z = Z_FAR + rand() * Z_SPAN;
            const w = 12 + rand() * 22;
            const d = 12 + rand() * 24;
            const h = row < 0.52 ? 85 + rand() * 130 : 110 + rand() * 165;
            const baseY = -55;
            const y = baseY + h * 0.5;
            targetList.push({ x, y, z, w, h, d });

            // Add rooftop spire + blinking beacon on taller towers
            if (h > 135 && rand() < 0.48) {
                const spireH = 14 + rand() * 24;
                const topY = baseY + h;
                spireData.push({
                    x,
                    y: topY + spireH * 0.5,
                    z,
                    r: 0.35 + rand() * 0.35,
                    h: spireH,
                });
                beaconData.push({
                    x,
                    y: topY + spireH + 0.6,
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

    // --- 2. Tyrell-Inspired Stepped / Pyramid Megastructures ---
    const pyramidGeo = new THREE.CylinderGeometry(0.4, 1.0, 1, 4);
    pyramidGeo.rotateY(Math.PI / 4);
    const pyramidMat = new THREE.MeshStandardMaterial({
        color: 0x162228,
        map: winTexWarm,
        emissive: 0xffd0a0,
        emissiveMap: winTexWarm,
        emissiveIntensity: 0.85,
        roughness: 0.48,
        metalness: 0.45,
    });
    const pyramidCount = 18;
    const pyramids = new THREE.InstancedMesh(pyramidGeo, pyramidMat, pyramidCount);
    scene.add(pyramids);

    const pyramidData = [];
    for (let i = 0; i < pyramidCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const x = side * (56 + rand() * 78);
        const z = Z_FAR + (i / pyramidCount) * Z_SPAN + (rand() - 0.5) * 18;
        const radius = 26 + rand() * 22;
        const h = 135 + rand() * 95;
        const y = -55 + h * 0.5;
        pyramidData.push({ x, y, z, radius, h });
    }

    // --- 3. Rooftop Spires & Blinking Aviation Beacons ---
    const spireGeo = new THREE.CylinderGeometry(0.2, 0.8, 1, 6);
    const spireMat = new THREE.MeshStandardMaterial({
        color: 0x1a2830,
        roughness: 0.6,
        metalness: 0.6,
    });
    const spires = new THREE.InstancedMesh(spireGeo, spireMat, Math.max(spireData.length, 1));
    scene.add(spires);

    const beaconGeo = new THREE.SphereGeometry(0.85, 8, 8);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const beacons = new THREE.InstancedMesh(beaconGeo, beaconMat, Math.max(beaconData.length, 1));
    scene.add(beacons);

    // --- 4. Vertical Neon Signage along Canyon Facades ---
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
                x: side * (31 + rand() * 14),
                y: 26 + rand() * 68,
                z: Z_FAR + rand() * Z_SPAN,
                w: 3.4 + rand() * 2.8,
                h: 16 + rand() * 18,
                rotY: side > 0 ? -Math.PI * 0.35 : Math.PI * 0.35,
            });
        }
        return { mesh, mat, items };
    });

    // --- 5. Hover Cars (Spinners) Multi-Altitude Traffic Streams ---
    const oncomingCount = 64;
    const recedingCount = 64;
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
    const oncomingCars = new THREE.InstancedMesh(carStreakGeo, oncomingMat, oncomingCount);
    const recedingCars = new THREE.InstancedMesh(carStreakGeo, recedingMat, recedingCount);
    scene.add(oncomingCars, recedingCars);

    const oncomingData = [];
    const recedingData = [];
    for (let i = 0; i < oncomingCount; i++) {
        oncomingData.push({
            x: -18 + rand() * 15,
            y: 16 + rand() * 58,
            z: Z_FAR + rand() * Z_SPAN,
            speed: 38 + rand() * 44,
            scaleZ: 0.75 + rand() * 0.8,
        });
    }
    for (let i = 0; i < recedingCount; i++) {
        recedingData.push({
            x: 3 + rand() * 15,
            y: 16 + rand() * 58,
            z: Z_FAR + rand() * Z_SPAN,
            speed: 32 + rand() * 40,
            scaleZ: 1.0 + rand() * 1.1,
        });
    }

    // --- 6. Advertising Blimps with Billboards & Sweeping Searchlights ---
    const searchlightTex = createSearchlightTexture();
    const blimpConfigs = [
        {
            title: "OFF-WORLD",
            subtitle: "A NEW LIFE AWAITS",
            primary: "#6ef5e4",
            secondary: "#ffb775",
            x: -16,
            y: 65,
            z: -102,
            yaw: 0.72,
            speed: 4.5,
        },
        {
            title: "TYRELL // 49",
            subtitle: "MORE HUMAN THAN HUMAN",
            primary: "#ffb469",
            secondary: "#75e8db",
            x: 18,
            y: 78,
            z: -215,
            yaw: -0.28,
            speed: 3.8,
        },
        {
            title: "TUNEAMP FM",
            subtitle: "SECTOR 09 · SYNTH NOIR",
            primary: "#72ecff",
            secondary: "#ff728a",
            x: -8,
            y: 72,
            z: -325,
            yaw: 0.22,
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

        // Dark airship hull
        const hull = new THREE.Mesh(hullGeo, hullMat);
        hull.scale.set(6.8, 5.4, 22);
        group.add(hull);

        // Billboard panels on both flanks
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

        // Sweeping volumetric-style searchlight cones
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

    // --- 7. Continuous 3D Falling Rain Streaks ---
    const rainCount = 2400;
    const rainPositions = new Float32Array(rainCount * 6);
    const rainColors = new Float32Array(rainCount * 6);
    const rainSpeeds = new Float32Array(rainCount);
    const rainLengths = new Float32Array(rainCount);

    const rainBounds = { x: 75, yMin: -10, yMax: 108, zNear: 18, zFar: -170 };
    for (let i = 0; i < rainCount; i++) {
        const x = (rand() - 0.5) * rainBounds.x * 2;
        const y = rainBounds.yMin + rand() * (rainBounds.yMax - rainBounds.yMin);
        const z = rainBounds.zFar + rand() * (rainBounds.zNear - rainBounds.zFar);
        const len = 2.0 + rand() * 3.2;
        rainSpeeds[i] = 58 + rand() * 44;
        rainLengths[i] = len;

        const idx = i * 6;
        rainPositions[idx] = x;
        rainPositions[idx + 1] = y;
        rainPositions[idx + 2] = z;
        rainPositions[idx + 3] = x - 0.35;
        rainPositions[idx + 4] = y - len;
        rainPositions[idx + 5] = z;

        const warmTint = rand() < 0.22;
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

    // Reusable transform helpers
    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();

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
        if (document.hidden) {
            rafId = 0;
            return;
        }

        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;
        elapsed += dt;
        frameCount++;

        sampleAudio(dt);
        const { bass, mid, treble } = smoothAudio;

        // Forward cruise speed subtly lifted by bass
        const cruiseSpeed = 16.5 + bass * 7.5;
        const dz = cruiseSpeed * dt;

        // Organic camera banking & drift
        const driftX = Math.sin(elapsed * 0.21) * 4.2 + Math.sin(elapsed * 0.09) * 2.2;
        const driftY = Math.sin(elapsed * 0.17) * 2.4;
        camera.position.set(driftX, 48 + driftY, 0);
        camera.lookAt(driftX * 0.42, 43 + driftY * 0.35, -180);
        camera.rotation.z += -Math.cos(elapsed * 0.21) * 0.022;

        // Subtle atmospheric audio reactivity
        bldgMatWarm.emissiveIntensity = 0.9 + bass * 0.42;
        bldgMatCool.emissiveIntensity = 0.86 + bass * 0.36;
        pyramidMat.emissiveIntensity = 0.84 + bass * 0.45;
        horizonPlane.position.y = 68 + bass * 8;
        underGlow.intensity = 0.58 + bass * 0.45;
        scene.fog.density = 0.0041 - bass * 0.00035;

        // Buildings
        updateInstancedBoxes(warmBuildings, bldgDataWarm, dz);
        updateInstancedBoxes(coolBuildings, bldgDataCool, dz);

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

        // Hover Cars (Spinners)
        oncomingMat.opacity = Math.min(1, 0.88 + treble * 0.25);
        recedingMat.opacity = Math.min(1, 0.88 + treble * 0.25);
        for (let i = 0; i < oncomingData.length; i++) {
            const c = oncomingData[i];
            c.z += (c.speed + cruiseSpeed) * dt;
            if (c.z > Z_NEAR) c.z -= Z_SPAN;
            dummy.position.set(c.x, c.y, c.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, c.scaleZ + treble * 0.35);
            dummy.updateMatrix();
            oncomingCars.setMatrixAt(i, dummy.matrix);
        }
        oncomingCars.instanceMatrix.needsUpdate = true;

        for (let i = 0; i < recedingData.length; i++) {
            const c = recedingData[i];
            c.z -= c.speed * dt;
            if (c.z < Z_FAR) c.z += Z_SPAN;
            dummy.position.set(c.x, c.y, c.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(1, 1, c.scaleZ + treble * 0.45);
            dummy.updateMatrix();
            recedingCars.setMatrixAt(i, dummy.matrix);
        }
        recedingCars.instanceMatrix.needsUpdate = true;

        // Advertising Blimps & Sweeping Searchlights
        for (const blimp of blimps) {
            blimp.group.position.z += (blimp.cfg.speed + cruiseSpeed * 0.35) * dt;
            if (blimp.group.position.z > Z_NEAR + 30) {
                blimp.group.position.z -= Z_SPAN + 40;
            }
            blimp.group.position.y = blimp.cfg.y + Math.sin(elapsed * 0.4 + blimp.phase) * 2.2;
            blimp.billboardMat.opacity = Math.min(1, 0.88 + mid * 0.22);
            blimp.lightMat.opacity = 0.24 + mid * 0.22;

            // Gentle searchlight sweep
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

    // Expose clean integration hook for player.js and verification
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
                active: true,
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
