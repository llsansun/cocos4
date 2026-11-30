import * as cc from './engine/cc.js';
import { installProbe } from './probe.mjs';

const W = 960;
const H = 640;
const layer = cc.Layers.Enum.UI_2D;
const color = ([r, g, b]) => new cc.Color(r, g, b, 255);
const colors = {
    text: [236, 245, 255], muted: [158, 178, 207], panel: [28, 42, 64], shadow: [16, 24, 39],
    border: [72, 100, 139], doorClosed: [54, 65, 85], doorOpen: [51, 232, 207], blue: [49, 97, 191],
};
const targets = new Map();
const regions = {};
const query = new URLSearchParams(location.search);
const fault = query.get('fault');
const candidateId = query.get('candidate');

async function readCandidate() {
    if (candidateId === null) return { startOffsetX: 0, unlockAfter: 3, openColor: colors.doorOpen };
    if (!/^[a-f0-9]{64}$/.test(candidateId)) throw new Error('Invalid candidate identity');
    const response = await fetch(`/__candidate/${candidateId}.json`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Candidate unavailable: ${response.status}`);
    const bytes = await response.arrayBuffer();
    const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) => n.toString(16).padStart(2, '0')).join('');
    if (actual !== candidateId) throw new Error('Candidate bytes do not match the requested identity');
    const { startOffsetX, unlockAfter, openColor } = JSON.parse(new TextDecoder().decode(bytes));
    if (!Number.isFinite(startOffsetX) || Math.abs(startOffsetX) > 260 || !Number.isInteger(unlockAfter)
        || unlockAfter < 1 || unlockAfter > 3 || !Array.isArray(openColor) || openColor.length !== 3
        || openColor.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error('Invalid Portal Lab candidate configuration');
    return { startOffsetX, unlockAfter, openColor };
}

function uiNode(parent, name, x, y, w, h) {
    const n = new cc.Node(name);
    n.layer = layer;
    parent.addChild(n);
    n.setPosition(x, y, 0);
    n.addComponent(cc.UITransform).setContentSize(w, h);
    return n;
}
function rect(parent, name, x, y, w, h, fill, radius = 0) {
    const node = uiNode(parent, name, x, y, w, h);
    const graphics = node.addComponent(cc.Graphics);
    const paint = (rgb) => {
        graphics.clear();
        graphics.fillColor = color(rgb);
        if (radius) graphics.roundRect(-w / 2, -h / 2, w, h, radius);
        else graphics.rect(-w / 2, -h / 2, w, h);
        graphics.fill();
    };
    paint(fill);
    return { node, paint };
}
function label(parent, name, text, x, y, w, size = 20, rgb = colors.text, left = false) {
    const n = uiNode(parent, name, x, y, w, size + 12);
    const l = n.addComponent(cc.Label);
    l.string = text;
    l.fontFamily = 'Arial';
    l.fontSize = size;
    l.lineHeight = size + 6;
    l.color = color(rgb);
    l.horizontalAlign = left ? cc.Label.HorizontalAlign.LEFT : cc.Label.HorizontalAlign.CENTER;
    l.verticalAlign = cc.Label.VerticalAlign.CENTER;
    return l;
}

try {
    async function json(name) {
        const response = await fetch(name);
        if (!response.ok) throw new Error(`Failed to load ${name}: ${response.status}`);
        return response.json();
    }
    const [effects, build, candidate] = await Promise.all([json('./effects.json'), json('./build.json'), readCandidate()]);
    cc.game.on(cc.Game.EVENT_POST_SUBSYSTEM_INIT, () => {
        for (const source of effects) Object.assign(new cc.EffectAsset(), source).onLoaded();
        for (const [key, effectName, defines] of [
            ['ui-graphics-material', 'builtin-graphics', {}],
            ['ui-sprite-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
        ]) {
            const material = new cc.Material();
            material.initialize({ effectName, defines });
            cc.builtinResMgr.addAsset(key, material);
        }
    });
    await cc.game.init({ debugMode: cc.DebugMode.WARN, overrideSettings: {
        rendering: { renderMode: 2, customPipeline: false }, assets: { preloadAssets: [] },
    } });
    cc.view.setDesignResolutionSize(W, H, cc.ResolutionPolicy.SHOW_ALL);
    const scene = new cc.Scene('PortalLab');
    const canvasNode = uiNode(scene, 'Canvas', 0, 0, W, H);
    const canvas = canvasNode.addComponent(cc.Canvas);
    const cameraNode = new cc.Node('UICamera');
    canvasNode.addChild(cameraNode);
    cameraNode.setPosition(0, 0, 1000);
    const camera = cameraNode.addComponent(cc.Camera);
    camera.projection = cc.Camera.ProjectionType.ORTHO;
    camera.orthoHeight = H / 2;
    camera.near = 0.1;
    camera.far = 2000;
    camera.visibility = layer;
    camera.clearFlags = cc.Camera.ClearFlag.SOLID_COLOR;
    camera.clearColor = color([18, 26, 39]);
    canvas.cameraComponent = camera;

    let phase = 'menu';
    let collected = 0;
    let doorOpen = false;
    let probe;
    function button(parent, id, name, text, x, y, w, fill, action) {
        const { node } = rect(parent, name, x, y, w, 58, fill, 12);
        label(node, 'Caption', text, 0, 0, w - 12, 21);
        const b = node.addComponent(cc.Button);
        b.transition = cc.Button.Transition.NONE;
        targets.set(id, node);
        node.on(cc.Node.EventType.TOUCH_START, () => probe.record('touch-target', { target: id }));
        node.on(cc.Button.EventType.CLICK, () => {
            probe.record('button-click', { target: id });
            action();
        });
        return b;
    }

    label(canvasNode, 'Eyebrow', 'COCOS4   /   RUNTIME PREVIEW', -245, 258, 356, 17, colors.doorOpen, true);
    label(canvasNode, 'Title', 'Portal Lab', -244, 211, 360, 43, colors.text, true);
    label(canvasNode, 'Subtitle', 'Collect three energy cells to power the gate.', -146, 163, 554, 18, colors.muted, true);
    rect(canvasNode, 'GameStage', 0, -4, 850, 292, colors.panel, 20);
    const doorFrame = rect(canvasNode, 'PortalFrame', 160, -4, 210, 220, colors.border, 18).node;
    const door = rect(doorFrame, 'PortalSurface', 0, 0, 174, 184, colors.doorClosed, 11);
    targets.set('gate.surface', door.node);
    regions.door = { node: door.node, x: 0, y: 35 };
    const gateText = label(doorFrame, 'GateStateText', 'GATE CLOSED', 0, -48, 180, 18);
    targets.set('gate.label', gateText.node);
    const counter = label(canvasNode, 'EnergyCounter', '0 / 3', -206, 40, 300, 51);
    targets.set('hud.counter', counter.node);
    label(canvasNode, 'EnergyCaption', 'ENERGY CELLS', -206, -8, 300, 16, colors.muted);
    const lamps = [-265, -206, -147].map((x, i) => rect(canvasNode, `Cell${i + 1}`, x, -71, 38, 13, colors.doorClosed, 6));
    const hint = label(canvasNode, 'Hint', 'Press Start to enter the lab.', 0, -248, 804, 19, colors.muted);
    const collect = button(canvasNode, 'game.collect', 'CollectButton', 'Collect energy', -130, -194, 230, colors.blue, () => {
        if (phase !== 'playing') return;
        ++collected;
        probe.record('energy-collected', { collected });
        if (collected === candidate.unlockAfter) {
            doorOpen = true;
            phase = 'won';
            probe.record('portal-opened', { collected });
        }
        update();
    });
    const restart = button(canvasNode, 'game.restart', 'RestartButton', 'Restart', 130, -194, 230, [57, 75, 103], () => {
        collected = 0;
        doorOpen = false;
        phase = 'playing';
        probe.record('round-reset');
        update();
    });
    const menu = rect(canvasNode, 'StartMenu', 0, -8, 860, 302, colors.shadow, 20).node;
    targets.set('menu.root', menu);
    menu.addComponent(cc.BlockInputEvents);
    label(menu, 'MenuTitle', 'Power the gate', 0, 75, 560, 38);
    label(menu, 'MenuSubtitle', 'A Cocos4 scene with observable gameplay and rendered evidence.', 0, 22, 778, 19, colors.muted);
    button(menu, 'menu.start', 'StartButton', 'Start round', candidate.startOffsetX, -61, 220, colors.blue, () => {
        phase = 'playing';
        probe.record('round-started');
        update();
    });
    if (fault === 'interaction') {
        const blocker = uiNode(menu, 'FaultOverlay', 0, -61, 230, 66);
        blocker.addComponent(cc.BlockInputEvents);
        blocker.on(cc.Node.EventType.TOUCH_START, () => probe.record('touch-blocked', { target: 'FaultOverlay' }));
    }
    function update() {
        menu.active = phase === 'menu';
        collect.interactable = phase === 'playing';
        restart.interactable = phase !== 'menu';
        counter.string = `${collected} / 3`;
        gateText.string = doorOpen ? 'GATE OPEN' : 'GATE CLOSED';
        gateText.color = color(doorOpen && fault !== 'visual' ? [11, 36, 44] : colors.text);
        door.paint(doorOpen && fault !== 'visual' ? candidate.openColor : colors.doorClosed);
        lamps.forEach((lamp, i) => lamp.paint(i < collected ? colors.doorOpen : colors.doorClosed));
        hint.string = phase === 'won' ? 'Gate powered. Restart to run the same path again.'
            : phase === 'playing' ? 'Click Collect energy. The gate stays closed until the third cell.' : 'Press Start to enter the lab.';
    }
    probe = installProbe({ camera, targets, regions, build: { ...build, candidateId },
        readGameplay: () => ({ phase, collected, doorOpen }) });
    update();
    cc.director.runSceneImmediate(scene);
    cc.game.run();
} catch (error) {
    const caption = document.querySelector('#failure');
    caption.hidden = false;
    caption.textContent = error.stack ?? String(error);
    throw error;
}
