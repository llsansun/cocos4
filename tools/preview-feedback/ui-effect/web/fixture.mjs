import * as cc from './engine/cc.js';
import { installCocosPlaytest } from './runtime.mjs';

const width = 960;
const height = 640;
const uiLayer = cc.Layers.Enum.UI_2D;
const backdropColor = [22, 38, 58];
const panelColor = [41, 113, 137];
const coveredColor = [156, 40, 82];
const pointSites = {
    'upper-panel': { x: 674, y: 167 },
    'lower-panel': { x: 295, y: 397 },
};
const color = (rgb) => new cc.Color(...rgb, 255);

class CocosPlaytestTarget extends cc.Component {
    targetId = '';
}
cc._decorator.property({ type: cc.CCString })(CocosPlaytestTarget.prototype, 'targetId');
cc._decorator.ccclass('CocosPlaytestTarget')(CocosPlaytestTarget);

function place(surface, name, x, y, w, h) {
    surface.name = name;
    surface.layer = uiLayer;
    surface.setPosition(x, y, 0);
    surface.addComponent(cc.UITransform).setContentSize(w, h);
    return surface;
}

function rect(parent, name, x, y, w, h) {
    const surface = place(new cc.Node(), name, x, y, w, h);
    if (parent) parent.addChild(surface);
    return surface;
}

function paint(surface, w, h, rgb) {
    const graphics = surface.getComponent(cc.Graphics) ?? surface.addComponent(cc.Graphics);
    graphics.fillColor = color(rgb);
    graphics.rect(-w / 2, -h / 2, w, h);
    graphics.fill();
}

function mark(surface, id) {
    const saved = cc.deserialize({ __type__: 'CocosPlaytestTarget', targetId: id });
    if (!(saved instanceof CocosPlaytestTarget) || saved.targetId !== id) {
        throw new Error(`Cannot load semantic target ${id}`);
    }
    surface.addComponent(CocosPlaytestTarget).targetId = saved.targetId;
    return surface;
}

function label(parent, name, value, x, y, w, h, id) {
    const surface = rect(parent, name, x, y, w, h);
    const component = surface.addComponent(cc.Label);
    component.string = value;
    component.fontFamily = 'Arial';
    component.fontSize = 26;
    component.lineHeight = 32;
    component.color = color([238, 244, 255]);
    component.horizontalAlign = cc.Label.HorizontalAlign.CENTER;
    component.verticalAlign = cc.Label.VerticalAlign.CENTER;
    if (id) mark(surface, id);
    return component;
}

function button(parent, name, id, title, x, y, tint) {
    const surface = mark(rect(parent, name, x, y, 166, 60), id);
    paint(surface, 166, 60, tint);
    label(surface, 'Caption', title, 0, 0, 162, 54);
    const component = surface.addComponent(cc.Button);
    component.transition = cc.Button.Transition.NONE;
    return surface;
}

function addPanelContents(contents, name) {
    const title = label(contents, name, 'Expedition complete', 0, 82, 420, 54, 'settlement.title');
    const confirm = button(contents, 'Confirmation', 'settlement.confirm', 'Confirm', 124, -84, [13, 73, 102]);
    return { title, confirm };
}

function buildFromPrefab(parent) {
    const prefab = new cc.Prefab();
    prefab.initDefault();
    prefab.name = 'Settlement panel template';
    const template = place(prefab.data, 'ResultPrefabRoot', 0, 12, 520, 336);
    paint(template, 520, 336, panelColor);
    template.addComponent(cc.BlockInputEvents);
    addPanelContents(template, 'Prefab heading');
    const root = cc.instantiate(prefab);
    parent.addChild(root);
    // Cocos copies Graphics properties and builds draw commands per instance.
    paint(root, 520, 336, panelColor);
    // Wire gameplay to the instance, leaving the prefab reusable.
    const confirm = root.getChildByName('Confirmation');
    if (!confirm?.getComponent(cc.Button) || !root.getComponent(cc.BlockInputEvents)) {
        throw new Error('Prefab did not instantiate the modal controls');
    }
    paint(confirm, 166, 60, [13, 73, 102]);
    return { root, confirm };
}

function buildDirect(parent, leaks) {
    const root = rect(parent, 'Programmatic result wrapper', 0, 12, 520, 336);
    const visual = rect(root, 'Programmatic backdrop', 0, 0, 520, 336);
    paint(visual, 520, 336, panelColor);
    if (!leaks) {
        const hitSurface = rect(root, 'Programmatic input surface', 0, 0, 520, 336);
        const stop = (event) => { event.propagationStopped = true; };
        for (const type of [cc.Node.EventType.TOUCH_START, cc.Node.EventType.TOUCH_END, cc.Node.EventType.TOUCH_MOVE,
            cc.Node.EventType.TOUCH_CANCEL, cc.Node.EventType.MOUSE_DOWN, cc.Node.EventType.MOUSE_UP]) {
            hitSurface.on(type, stop);
        }
    }
    const contents = rect(root, 'Programmatic content layer', 0, 0, 520, 336);
    const { confirm } = addPanelContents(contents, 'Direct heading');
    return { root, confirm };
}

async function getJSON(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
}

try {
    const params = new URL(location.href).searchParams;
    const variant = params.get('variant') ?? 'prefab';
    if (!['prefab', 'direct', 'covered', 'leak', 'unobservable'].includes(variant)) throw new Error('Unknown fixture variant');
    const [effects, build] = await Promise.all(['./effects.json', './build.json'].map(getJSON));
    if (!CocosPlaytestTarget.__values__?.includes('targetId')) throw new Error('targetId is not registered as a serialized Cocos field');
    cc.game.on(cc.Game.EVENT_POST_SUBSYSTEM_INIT, () => {
        for (const source of effects) Object.assign(new cc.EffectAsset(), source).onLoaded();
        for (const [key, effectName, defines] of [
            ['ui-base-material', 'builtin-sprite', { USE_TEXTURE: false }],
            ['ui-sprite-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
            ['ui-alpha-test-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_ALPHA_TEST: true, USE_ALPHA_TEST: true, IS_GRAY: false }],
            ['ui-graphics-material', 'builtin-graphics', {}],
            ['default-clear-stencil', 'builtin-clear-stencil', { USE_TEXTURE: false }],
        ]) {
            const material = new cc.Material();
            material.initialize({ effectName, defines });
            cc.builtinResMgr.addAsset(key, material);
        }
    });
    await cc.game.init({ debugMode: cc.DebugMode.WARN, overrideSettings: {
        rendering: { renderMode: 2, customPipeline: false }, assets: { preloadAssets: [] },
    } });
    cc.view.setDesignResolutionSize(width, height, cc.ResolutionPolicy.SHOW_ALL);

    const scene = new cc.Scene('Settlement effect fixture');
    const canvasNode = rect(scene, 'Canvas', 0, 0, width, height);
    const canvas = canvasNode.addComponent(cc.Canvas);
    const cameraNode = rect(canvasNode, 'UI Camera', 0, 0, 1, 1);
    cameraNode.setPosition(0, 0, 1000);
    const camera = cameraNode.addComponent(cc.Camera);
    camera.projection = cc.Camera.ProjectionType.ORTHO;
    camera.orthoHeight = height / 2;
    camera.near = 0.1;
    camera.far = 2000;
    camera.visibility = uiLayer;
    camera.clearFlags = cc.Camera.ClearFlag.SOLID_COLOR;
    camera.clearColor = color(backdropColor);
    canvas.cameraComponent = camera;

    const board = rect(canvasNode, 'Board', 0, 0, width, height);
    paint(board, width, height, backdropColor);
    label(board, 'Heading', 'EXPEDITION', 0, 252, 405, 54);
    const score = label(board, 'Score', 'Score: 0', -300, 220, 200, 52, 'settlement.score');
    const status = label(board, 'ResultStatus', 'Result closed', 300, 220, 230, 52, 'settlement.status');
    const background = button(board, 'CollectReward', 'settlement.background', 'Claim reward', -145, 68, [67, 79, 105]);
    const open = button(board, 'OpenResult', 'settlement.open', 'Open result', -260, -201, [34, 96, 123]);

    const modal = variant === 'prefab' ? buildFromPrefab(canvasNode) : buildDirect(canvasNode, variant === 'leak');
    modal.root.active = false;
    const cover = variant === 'covered' ? rect(canvasNode, 'Occluding overlay', 0, 12, 520, 336) : null;
    if (cover) {
        paint(cover, 520, 336, coveredColor);
        cover.active = false;
    }

    let total = 0;
    background.on(cc.Button.EventType.CLICK, () => { score.string = `Score: ${++total}`; });
    open.on(cc.Button.EventType.CLICK, () => {
        modal.root.active = true;
        if (cover) cover.active = true;
        status.string = 'Result open';
    });
    modal.confirm.on(cc.Button.EventType.CLICK, () => {
        modal.root.active = false;
        if (cover) cover.active = false;
        status.string = 'Result confirmed';
    });

    const regions = params.has('diagnostic') ? Object.fromEntries(Object.entries(pointSites).map(([name, point]) => [
        name, { node: rect(canvasNode, name, point.x - width / 2, height / 2 - point.y, 2, 2) },
    ])) : undefined;
    const adapter = installCocosPlaytest(cc, { buildId: build.buildId, projectId: 'settlement-effect-fixture', regions });
    if (variant === 'unobservable') {
        const api = globalThis.__cocosPlaytest;
        const observeScoped = ({ queries, pixelTrace }) => queries?.length
            ? api.observeScoped({ queries, ...(pixelTrace && { pixelTrace }) })
            : api.observe();
        // Withhold only the frame-end visual samples. Game code and input evidence
        // keep the same implementation as the Direct variant.
        Object.defineProperty(globalThis, '__cocosPlaytest', { configurable: true,
            value: Object.freeze({ ...api, observeScoped }) });
    }

    cc.director.runSceneImmediate(scene);
    adapter.record('fixture-implementation', { modal: variant === 'prefab' ? 'prefab' : 'programmatic',
        mechanism: variant === 'prefab' ? 'BlockInputEvents' : variant === 'leak' ? 'unblocked' : 'node-listeners' });
    cc.game.run();
} catch (error) {
    document.querySelector('#failure').hidden = false;
    document.querySelector('#failure').textContent = error.stack || String(error);
    console.error(error);
}
