import { boot } from './bootstrap.mjs';

const get = (id) => document.getElementById(id);

let cc;
let game;
let world;

/* ----------------------------- scene construction ----------------------------- */

function nodeAt(parent, name, position = [0, 0, 0]) {
    const node = new cc.Node(name);
    node.setPosition(...position);
    parent.addChild(node);
    return node;
}

function createScene(plyBuffer, sourceName) {
    const scene = new cc.Scene('Gaussian Splatting Demo');
    scene.globals.ambient.skyLightingColor = new cc.Color(60, 65, 80, 255);
    scene.globals.ambient.skyIllum = 20000;

    // NOTE: the demo intentionally uses only the raw-GFX gaussian splat renderer. The scene stays free of
    // builtin-effect materials (builtin-unlit etc.), so no effect bundle is required by the standalone demo.

    // --- gaussian splats node, driven by the GaussianSplatComponent added to this branch ---
    const splatNode = nodeAt(scene, 'Gaussian Splat Object', [0, 0, 0]);
    const splatComponent = splatNode.addComponent(cc.GaussianSplatComponent);
    splatComponent.useProceduralFallback = false;
    splatComponent.setData(cc.parseGaussianSplatPly(plyBuffer));

    // --- camera ---
    const cameraNode = nodeAt(scene, 'Main camera', [0, 1.0, 5.0]);
    const camera = cameraNode.addComponent(cc.Camera);
    camera.clearColor = new cc.Color(18, 20, 28, 255);
    camera.fov = 55;
    camera.near = 0.05;
    camera.far = 200;

    return {
        scene, cameraNode, camera, splatNode, splatComponent, sourceName,
    };
}

/* ------------------------------ orbit controls ------------------------------- */

const orbit = {
    yaw: 0.55,        // radians around Y
    pitch: 0.32,      // radians
    distance: 4.6,
    target: [0, -0.1, 0],
};

function applyOrbit() {
    const { yaw, pitch, distance, target } = orbit;
    const cp = Math.cos(pitch);
    const x = target[0] + Math.sin(yaw) * cp * distance;
    const y = target[1] + Math.sin(pitch) * distance;
    const z = target[2] + Math.cos(yaw) * cp * distance;
    world.cameraNode.setPosition(x, y, z);
    world.cameraNode.lookAt(new cc.Vec3(target[0], target[1], target[2]));
}

function setupOrbitControls(canvas) {
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    canvas.addEventListener('pointerdown', (e) => {
        dragging = true;
        lastX = e.clientX;
        lastY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        orbit.yaw -= dx * 0.006;
        orbit.pitch = Math.max(-1.35, Math.min(1.35, orbit.pitch + dy * 0.006));
        applyOrbit();
    });
    const endDrag = (e) => {
        dragging = false;
        try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        orbit.distance = Math.max(1.2, Math.min(12, orbit.distance * (1 + Math.sign(e.deltaY) * 0.08)));
        applyOrbit();
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    const auto = get('auto-rotate');
    if (auto) {
        auto.addEventListener('change', () => { autoRotate = auto.checked; });
    }
}
let autoRotate = true;

/* ---------------------------------- ui ---------------------------------------- */

function setupSlider(id, onInput) {
    const el = get(id);
    const out = get(`${id}-value`);
    const paint = () => {
        if (out) out.textContent = Number(el.value).toFixed(2);
    };
    el.addEventListener('input', () => {
        paint();
        onInput(Number(el.value));
    });
    paint();
    return el;
}

function setupControls() {
    setupSlider('filter-scale', (v) => {
        const r = world.splatComponent.getRenderer();
        if (r) r.filterScale = v;
    });
    setupSlider('max-sigma', (v) => {
        const r = world.splatComponent.getRenderer();
        if (r) r.maxSigma = v;
    });
    setupSlider('opacity', (v) => {
        const r = world.splatComponent.getRenderer();
        if (r) r.opacityScale = v;
    });
    const sortEvery = get('sort-every-frame');
    if (sortEvery) {
        sortEvery.checked = true;
        sortEvery.addEventListener('change', () => {
            const stage = getStage();
            if (stage) stage.sortEveryFrame = sortEvery.checked;
        });
    }
    const resetBtn = get('reset-view');
    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            orbit.yaw = 0.55;
            orbit.pitch = 0.32;
            orbit.distance = 4.6;
            applyOrbit();
        });
    }
}

function getStage() {
    const root = cc.director.root;
    const flows = root?.pipeline?.flows ?? [];
    for (const flow of flows) {
        for (const stage of flow.stages ?? []) {
            if (stage instanceof cc.GaussianSplatStage) return stage;
        }
    }
    return null;
}

/* --------------------------------- main --------------------------------------- */

function fail(error) {
    const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    get('status').textContent = message;
    console.error(error);
}

async function start() {
    const status = get('status');
    status.textContent = '正在加载引擎…';
    cc = (await boot(get('GameCanvas'))).cc;
    const booted = cc;
    game = booted.game;

    status.textContent = '正在加载 demo.ply…';
    const response = await fetch(new URL('./assets/demo.ply', import.meta.url));
    if (!response.ok) throw new Error(`无法加载 demo.ply (${response.status})`);
    const plyBuffer = await response.arrayBuffer();

    world = createScene(plyBuffer, 'demo.ply');

    applyOrbit();
    setupOrbitControls(get('GameCanvas'));
    setupControls();

    const stage = getStage();
    if (!stage) {
        throw new Error('GaussianSplatStage 未找到（前向管线默认 flow 中应包含该 stage）');
    }

    const stats = get('stats');
    let frameCount = 0;
    let lastStatsAt = performance.now();
    cc.director.on(cc.Director.EVENT_AFTER_DRAW, () => {
        frameCount++;
        const now = performance.now();
        if (now - lastStatsAt >= 500) {
            const fps = (frameCount * 1000) / (now - lastStatsAt);
            frameCount = 0;
            lastStatsAt = now;
            const r = world.splatComponent.getRenderer();
            if (stats) {
                stats.textContent = `${world.splatComponent.splatCount} splats · ${fps.toFixed(1)} fps`
                    + (r ? ` · sigma ${r.maxSigma.toFixed(0)}px` : '');
            }
        }
        if (autoRotate && !draggingNow) {
            orbit.yaw += 0.004;
            applyOrbit();
        }
    });
    let draggingNow = false;
    const canvas = get('GameCanvas');
    canvas.addEventListener('pointerdown', () => { draggingNow = true; });
    canvas.addEventListener('pointerup', () => { draggingNow = false; });

    cc.director.runSceneImmediate(world.scene);
    game.run();
    status.textContent = `已加载 ${world.splatComponent.splatCount} 个高斯（${world.sourceName}）· 拖动旋转视角，滚轮缩放`;
}

start().catch(fail);
