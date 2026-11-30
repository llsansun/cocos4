import * as cc from './engine/cc.js';
import { installCocosPlaytest } from './runtime.mjs';

const width = 960;
const height = 640;
const uiLayer = cc.Layers.Enum.UI_2D;
const color = (rgb) => new cc.Color(...rgb, 255);

class CocosPlaytestTarget extends cc.Component {
    targetId = '';
}
cc._decorator.property({ type: cc.CCString })(CocosPlaytestTarget.prototype, 'targetId');
cc._decorator.ccclass('CocosPlaytestTarget')(CocosPlaytestTarget);

class ExpeditionState extends cc.Component {
    phase = 'ready';
    rewards = 0;
    transitions = 0;
}
cc._decorator.ccclass('ExpeditionState')(ExpeditionState);

function node(parent, name, x = 0, y = 0) {
    const result = new cc.Node(name);
    result.layer = uiLayer;
    parent.addChild(result);
    result.setPosition(x, y, 0);
    return result;
}

function rect(parent, name, x, y, w, h) {
    const result = node(parent, name, x, y);
    result.addComponent(cc.UITransform).setContentSize(w, h);
    return result;
}

function paint(surface, w, h, rgb) {
    const graphics = surface.addComponent(cc.Graphics);
    graphics.fillColor = color(rgb);
    graphics.rect(-w / 2, -h / 2, w, h);
    graphics.fill();
}

function label(parent, name, value, x, y, w = 236, h = 52) {
    const surface = rect(parent, name, x, y, w, h);
    const result = surface.addComponent(cc.Label);
    result.string = value;
    result.fontFamily = 'Arial';
    result.fontSize = 27;
    result.lineHeight = 32;
    result.color = color([236, 245, 255]);
    result.horizontalAlign = cc.Label.HorizontalAlign.CENTER;
    result.verticalAlign = cc.Label.VerticalAlign.CENTER;
    return result;
}

function mark(surface, id) {
    const saved = cc.deserialize({ __type__: 'CocosPlaytestTarget', targetId: id });
    if (!(saved instanceof CocosPlaytestTarget) || saved.targetId !== id) throw new Error(`Cocos could not load the authored target ${id}`);
    const marker = surface.addComponent(CocosPlaytestTarget);
    marker.targetId = saved.targetId;
    return surface;
}

function button(parent, name, id, title, x, y, action) {
    const surface = rect(parent, name, x, y, 154, 60);
    if (id !== null) mark(surface, id);
    paint(surface, 154, 60, [35, 117, 144]);
    label(surface, 'Caption', title, 0, 0, 146, 51);
    const component = surface.addComponent(cc.Button);
    component.transition = cc.Button.Transition.NONE;
    surface.on(cc.Button.EventType.CLICK, action);
    return surface;
}

function getJSON(url) {
    return fetch(url).then((response) => {
        if (!response.ok) throw new Error(`${url}: ${response.status}`);
        return response.json();
    });
}

try {
    const mode = new URL(location.href).searchParams.get('variant') ?? 'original';
    const altered = mode !== 'original';
    const [effects, build] = await Promise.all(['./effects.json', './build.json'].map(getJSON));
    if (!CocosPlaytestTarget.__values__?.includes('targetId')) throw new Error('targetId is not registered as a serialized Cocos field');
    cc.game.on(cc.Game.EVENT_POST_SUBSYSTEM_INIT, () => {
        for (const source of effects) Object.assign(new cc.EffectAsset(), source).onLoaded();
        for (const [key, effectName, defines] of [
            ['ui-base-material', 'builtin-sprite', { USE_TEXTURE: false }],
            ['ui-sprite-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
            ['ui-alpha-test-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_ALPHA_TEST: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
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

    const scene = new cc.Scene('Expedition');
    const canvasNode = rect(scene, 'Canvas', 0, 0, width, height);
    const canvas = canvasNode.addComponent(cc.Canvas);
    const state = canvasNode.addComponent(ExpeditionState);
    const cameraNode = node(canvasNode, 'UICamera');
    cameraNode.setPosition(0, 0, 1000);
    const camera = cameraNode.addComponent(cc.Camera);
    camera.projection = cc.Camera.ProjectionType.ORTHO;
    camera.orthoHeight = height / 2;
    camera.near = 0.1;
    camera.far = 2000;
    camera.visibility = uiLayer;
    camera.clearFlags = cc.Camera.ClearFlag.SOLID_COLOR;
    camera.clearColor = color([18, 26, 39]);
    canvas.cameraComponent = camera;
    label(canvasNode, 'Title', 'EXPEDITION', 0, 240, 430, 70);

    const scenery = node(canvasNode, 'Scenery');
    for (let index = 0; index < (altered ? 421 : 385); index++) node(scenery, `Tile ${index}`);
    let controls = node(canvasNode, altered ? 'Sidebar' : 'GameControls');
    if (altered) {
        for (let depth = 0; depth < 17; depth++) controls = node(controls, `Group ${depth}`);
    }

    const score = label(controls, altered ? 'Treasure' : 'RewardsLabel', 'Rewards: 0', 0, 112);
    mark(score.node, 'expedition.rewards');
    const phase = label(controls, altered ? 'Objective' : 'PhaseLabel', 'Phase: ready', 0, 49);
    mark(phase.node, 'expedition.phase');

    let probe;
    function transition(targetId, nextPhase, rewards) {
        state.phase = nextPhase;
        state.rewards = rewards;
        state.transitions++;
        score.string = `Rewards: ${state.rewards}`;
        phase.string = `Phase: ${state.phase}`;
        probe.record('expedition-transition', { targetId, phase: state.phase, rewards: state.rewards });
    }

    if (altered) {
        // Place a distinct, unmarked button at the previous Enter coordinates.
        // A stale click must activate this trap and fail the frozen goal.
        button(canvasNode, 'PreviousLocationTrap', null, 'Other action', -223, -123,
            () => transition('trap', 'wrong-target', -20));
    }
    const enter = () => {
        if (state.phase === 'ready') transition('expedition.enter', 'inside', 0);
    };
    const collect = () => {
        if (state.phase === 'inside') transition('expedition.collect', 'cleared', 3);
    };
    const reset = () => transition('expedition.reset', 'ready', 0);
    if (altered) {
        button(controls, 'Again', 'expedition.reset', 'Reset', 221, -120, reset);
        button(controls, 'TakeTreasure', 'expedition.collect', 'Collect', 0, -120, collect);
        button(controls, 'LaunchExpedition', mode === 'missing' ? null : 'expedition.enter', 'Enter', -223, -28, enter);
    } else {
        button(controls, 'Enter', 'expedition.enter', 'Enter', -223, -123, enter);
        button(controls, 'Collect', 'expedition.collect', 'Collect', 0, -123, collect);
        button(controls, 'Reset', 'expedition.reset', 'Reset', 223, -123, reset);
    }
    if (mode === 'duplicate') {
        button(canvasNode, 'DuplicatedEnter', 'expedition.enter', 'Duplicate', 224, 130,
            () => transition('duplicate', 'wrong-target', -30));
    }

    probe = installCocosPlaytest(cc, { buildId: build.buildId, projectId: 'scoped-expedition-fixture' });
    cc.director.runSceneImmediate(scene);
    cc.game.run();
} catch (error) {
    document.querySelector('#failure').hidden = false;
    document.querySelector('#failure').textContent = error.stack || String(error);
    console.error(error);
}
