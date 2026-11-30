import * as cc from './engine/cc.js';

const { director, Director, game, UITransform, Label, Button, Camera, Graphics } = cc;
const round = (n) => Math.round(n * 100) / 100;
const vec = (v) => [round(v.x), round(v.y), round(v.z)];
const rgba = (c) => [c.r, c.g, c.b, c.a];
const SAMPLE_SOURCE = 'webgl2-default-framebuffer';
const OBSERVE_TIMEOUT_MS = 5000;
const MAX_NODES = 128;
const MAX_DEPTH = 7;
const MAX_COMPONENTS = 16;
const MAX_REGIONS = 8;

// Only this test page installs the probe. It exposes JSON and target coordinates,
// never live engine objects, setters, or a way to invoke gameplay callbacks.
export function installProbe({ camera, targets, regions, readGameplay, build }) {
    const runId = crypto.randomUUID();
    let sceneGeneration = 0;
    let rendered = false;
    let lastSnapshot;
    let lastSnapshotSequence = -1;
    let inspectRequested = false;
    let pending;
    let sequence = 0;
    const events = [];

    function project(world) {
        const win = camera.camera?.window;
        const surface = game.canvas;
        if (!win?.width || !win.height || !surface) return null;
        const rect = surface.getBoundingClientRect();
        const p = camera.worldToScreen(world);
        if (!rect.width || !rect.height || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
        return {
            x: round(rect.left + p.x / win.width * rect.width),
            y: round(rect.top + (1 - p.y / win.height) * rect.height),
        };
    }
    function point(node, x = 0, y = 0) {
        const tr = node?.isValid && node.getComponent(UITransform);
        return tr ? project(tr.convertToWorldSpaceAR(new cc.Vec3(x, y, 0))) : null;
    }
    function bounds(node, tr) {
        const x = -tr.anchorX * tr.width;
        const y = -tr.anchorY * tr.height;
        const corners = [point(node, x, y), point(node, x + tr.width, y),
            point(node, x + tr.width, y + tr.height), point(node, x, y + tr.height)];
        if (corners.some((p) => !p)) return null;
        return { left: Math.min(...corners.map((p) => p.x)), top: Math.min(...corners.map((p) => p.y)),
            right: Math.max(...corners.map((p) => p.x)), bottom: Math.max(...corners.map((p) => p.y)) };
    }
    function componentFields(c) {
        if (c instanceof UITransform) return { width: c.width, height: c.height, anchor: [c.anchorX, c.anchorY] };
        if (c instanceof Button) return { interactable: c.interactable };
        if (c instanceof Label) return { text: c.string, color: rgba(c.color) };
        if (c instanceof Graphics) return { lastFillStyle: rgba(c.fillColor), material: c.getSharedMaterial(0)?.effectName ?? null };
        if (c instanceof Camera) return { priority: c.priority, visibility: c.visibility, orthoHeight: c.orthoHeight };
        return {};
    }
    function walk(root) {
        const ids = new Map(Array.from(targets, ([id, node]) => [node, id]));
        const byId = Object.create(null);
        let remaining = MAX_NODES;
        let truncated = false;
        function visit(node, depth) {
            if (remaining-- <= 0) { truncated = true; return null; }
            const tr = node.getComponent(UITransform);
            truncated ||= node.components.length > MAX_COMPONENTS;
            const result = {
                name: node.name, id: ids.get(node) ?? null, active: node.activeInHierarchy,
                layer: node.layer, position: vec(node.position),
                screenBounds: tr && node.activeInHierarchy ? bounds(node, tr) : null,
                components: node.components.slice(0, MAX_COMPONENTS)
                    .map((c) => ({ type: cc.js.getClassName(c), enabled: c.enabledInHierarchy, ...componentFields(c) })),
            };
            if (result.id !== null) {
                const label = result.components.find((c) => c.text !== undefined);
                const button = result.components.find((c) => c.interactable !== undefined);
                byId[result.id] = {
                    ...result,
                    ...(label && { text: label.text }),
                    ...(button && { interactable: button.interactable }),
                };
            }
            result.children = [];
            if (depth === MAX_DEPTH) { truncated ||= node.children.length > 0; return result; }
            for (const child of node.children) {
                const entry = visit(child, depth + 1);
                if (!entry) break;
                result.children.push(entry);
            }
            return result;
        }
        const tree = visit(root, 0);
        return { generation: sceneGeneration, tree, byId, truncated };
    }

    // Read one RGBA8 pixel per declared region from the actual canvas, in the
    // rendering task before Chrome can discard preserveDrawingBuffer:false.
    // READ_FRAMEBUFFER and pixel-pack changes are restored before returning so
    // neither the engine draw binding nor its state cache is changed.
    function sampleRegions(dev, canvas, entryList, points, frame) {
        const receipt = { source: SAMPLE_SOURCE, frame, sceneGeneration, phase: 'after-draw' };
        const unavailable = (reason, detail = {}) => ({ status: 'unavailable', ...receipt, reason, ...detail });
        const unavailableAll = (reason) => Object.fromEntries(entryList.map(([id]) => [id, unavailable(reason)]));
        if (entryList.length === 0) return {};
        const gl = dev.gfxAPI === cc.gfx.API.WEBGL2 ? dev.gl : null;
        if (!gl || gl.canvas !== canvas) return unavailableAll('webgl2-game-canvas-unavailable');
        if (gl.isContextLost()) return unavailableAll('webgl2-context-lost');
        const renderWindow = camera.camera?.window;
        if (camera.targetTexture || !camera.enabledInHierarchy || !camera.camera?.enabled
            || !renderWindow?.swapchain || !renderWindow.cameras.includes(camera.camera)) {
            return unavailableAll('camera-not-rendering-to-game-canvas');
        }
        const rect = canvas.getBoundingClientRect();
        const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
        if (!rect.width || !rect.height || !width || !height) return unavailableAll('empty-drawing-buffer');

        const restore = [];
        try {
            const readBinding = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
            const packBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
            const packValues = [[gl.PACK_ALIGNMENT, 1], [gl.PACK_ROW_LENGTH, 0], [gl.PACK_SKIP_ROWS, 0], [gl.PACK_SKIP_PIXELS, 0]]
                .map(([key, value]) => [key, value, gl.getParameter(key)]);
            if (readBinding === undefined || packBuffer === undefined || packValues.some(([, , old]) => !Number.isInteger(old))) {
                return unavailableAll('webgl2-state-unavailable');
            }
            if (readBinding !== null) {
                restore.push(() => gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readBinding));
                gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
            }
            if (gl.getParameter(gl.READ_BUFFER) !== gl.BACK
                || gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                return unavailableAll('default-back-buffer-unavailable');
            }
            if (packBuffer !== null) {
                restore.push(() => gl.bindBuffer(gl.PIXEL_PACK_BUFFER, packBuffer));
                gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            }
            for (const [key, value, old] of packValues) if (old !== value) {
                restore.push(() => gl.pixelStorei(key, old));
                gl.pixelStorei(key, value);
            }
            return Object.fromEntries(entryList.map(([id, { node }]) => {
                const cssPx = points[id];
                if (!node?.activeInHierarchy || !cssPx) return [id, unavailable('region-not-projectable')];
                const x = Math.floor((cssPx.x - rect.left) / rect.width * width);
                const y = height - 1 - Math.floor((cssPx.y - rect.top) / rect.height * height);
                const detail = { cssPx, framebufferPx: { x, y } };
                if (x < 0 || x >= width || y < 0 || y >= height) return [id, unavailable('region-outside-canvas', detail)];
                // WebGL can report a failed read without throwing. Do not consume
                // the engine's GL error state or label an untouched buffer black.
                for (const sentinel of [[19, 83, 157, 241], [241, 157, 83, 19]]) {
                    const data = Uint8Array.from(sentinel);
                    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
                    if (gl.isContextLost()) break;
                    if (data.some((value, i) => value !== sentinel[i])) {
                        return [id, { status: 'ok', ...receipt, rgba: Array.from(data), ...detail }];
                    }
                }
                return [id, unavailable('readback-not-confirmed', detail)];
            }));
        } catch {
            return unavailableAll('webgl2-readback-failed');
        } finally {
            for (const restoreState of restore.reverse()) restoreState();
        }
    }
    function record(kind, detail = {}) {
        events.push({ seq: ++sequence, frame: director.getTotalFrames(), sceneGeneration, kind, ...detail });
        if (events.length > 60) events.shift();
    }
    director.on(Director.EVENT_AFTER_SCENE_LAUNCH, (scene) => {
        ++sceneGeneration;
        lastSnapshot = undefined;
        record('scene-launched', { name: scene.name });
    });
    director.on(Director.EVENT_BEFORE_DRAW, () => { rendered = false; });
    director.on(Director.EVENT_AFTER_RENDER, () => { rendered = true; });
    director.on(Director.EVENT_AFTER_DRAW, () => {
        const scene = director.getScene();
        if (!rendered || !scene || (!pending && !inspectRequested && lastSnapshot && sequence === lastSnapshotSequence)) return;
        const frame = director.getTotalFrames();
        const dev = director.root.device;
        const canvas = game.canvas;
        const entries = Object.entries(regions).slice(0, MAX_REGIONS);
        const points = Object.fromEntries(entries.map(([id, { node, x, y }]) => [id, point(node, x, y)]));
        const samples = pending ? sampleRegions(dev, canvas, entries, points, frame) : {};
        lastSnapshot = {
            schemaVersion: 2, runId, frame, engineVersion: cc.VERSION, build,
            scene: walk(scene), gameplay: readGameplay(), events: events.slice(),
            render: {
                backend: cc.gfx.API[dev.gfxAPI], canvasPx: [canvas.width, canvas.height],
                viewportCssPx: [innerWidth, innerHeight], dpr: devicePixelRatio,
                drawCalls: dev.numDrawCalls, triangles: dev.numTris,
                regions: points, samples, regionsTruncated: Object.keys(regions).length > entries.length,
            },
        };
        lastSnapshotSequence = sequence;
        inspectRequested = false;
        globalThis.previewFixtureReady = true;
        if (pending) {
            const { resolve, timer } = pending;
            pending = undefined;
            clearTimeout(timer);
            resolve(lastSnapshot);
        }
    });
    const api = Object.freeze({
        // Legacy polling reads the most recent completed snapshot and requests
        // a refresh. Only observe waits for a newly rendered frame with pixels.
        inspect: () => {
            inspectRequested = true;
            return lastSnapshot ? structuredClone(lastSnapshot) : null;
        },
        observe: () => {
            if (!pending) {
                let finish;
                let fail;
                const promise = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
                const timer = setTimeout(() => {
                    pending = undefined;
                    fail(new Error('Timed out waiting for a rendered preview frame'));
                }, OBSERVE_TIMEOUT_MS);
                pending = { promise, resolve: finish, timer };
            }
            return pending.promise.then((value) => structuredClone(value));
        },
        target: (id) => {
            const node = targets.get(id);
            const button = node?.getComponent(Button);
            if (!lastSnapshot || !node?.activeInHierarchy || !button?.enabledInHierarchy || !button.interactable) return null;
            return point(node);
        },
    });
    Object.defineProperty(globalThis, 'previewFeedback', { value: api });
    return { record };
}
