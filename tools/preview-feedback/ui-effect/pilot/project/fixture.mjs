import * as cc from './engine/cc.js';
import { installCocosPlaytest } from './runtime.mjs';

const width = 960;
const height = 640;
const layer = cc.Layers.Enum.UI_2D;
const backdropColor = [22, 38, 58];
const panelColor = [41, 113, 137];
const headingColor = [238, 244, 255];
const rgba = (rgb) => new cc.Color(...rgb, 255);

class CocosPlaytestTarget extends cc.Component {
    targetId = '';
}
cc._decorator.property({ type: cc.CCString })(CocosPlaytestTarget.prototype, 'targetId');
cc._decorator.ccclass('CocosPlaytestTarget')(CocosPlaytestTarget);

function rect(parent, name, x, y, w, h) {
    const node = new cc.Node(name);
    node.layer = layer;
    node.setPosition(x, y, 0);
    node.addComponent(cc.UITransform).setContentSize(w, h);
    if (parent) parent.addChild(node);
    return node;
}

function paint(surface, width, height, rgb) {
    const graphics = surface.addComponent(cc.Graphics);
    graphics.fillColor = rgba(rgb);
    graphics.rect(-width / 2, -height / 2, width, height);
    graphics.fill();
}

function mark(surface, id) {
    const metadata = cc.deserialize({ __type__: 'CocosPlaytestTarget', targetId: id });
    if (!(metadata instanceof CocosPlaytestTarget) || metadata.targetId !== id) throw new Error(`Cannot read target ${id}`);
    surface.addComponent(CocosPlaytestTarget).targetId = metadata.targetId;
}

function label(parent, name, value, x, y, w, h, id) {
    const node = rect(parent, name, x, y, w, h);
    const component = node.addComponent(cc.Label);
    component.string = value;
    component.fontFamily = 'Arial';
    component.fontSize = 26;
    component.lineHeight = 32;
    component.color = rgba(headingColor);
    component.horizontalAlign = cc.Label.HorizontalAlign.CENTER;
    component.verticalAlign = cc.Label.VerticalAlign.CENTER;
    if (id) mark(node, id);
    return component;
}

function button(parent, name, id, title, x, y, tint) {
    const node = rect(parent, name, x, y, 166, 60);
    mark(node, id);
    paint(node, 166, 60, tint);
    label(node, 'Caption', title, 0, 0, 162, 54);
    const button = node.addComponent(cc.Button);
    button.transition = cc.Button.Transition.NONE;
    return node;
}

function createSettlement(parent) {
    const root = rect(parent, 'Settlement', 0, 12, 520, 336);
    const backdrop = rect(root, 'Panel', 0, 0, 520, 336);
    paint(backdrop, 520, 336, panelColor);
    const contents = rect(root, 'Contents', 0, 0, 520, 336);
    label(contents, 'Title', 'Expedition complete', 0, 82, 420, 54, 'settlement.title');
    const confirm = button(contents, 'Confirmation', 'settlement.confirm', 'Confirm', 124, -84, [13, 73, 102]);
    const accolade = rect(root, 'Award ribbon', 6, 82, 76, 28);
    paint(accolade, 76, 28, [156, 40, 82]);
    return { root, confirm };
}

async function getJSON(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
}

function registerMaterials(effects) {
    for (const effect of effects) Object.assign(new cc.EffectAsset(), effect).onLoaded();
    for (const [key, effectName, defines] of [
        ['ui-base-material', 'builtin-sprite', { USE_TEXTURE: false }],
        ['ui-sprite-material', 'builtin-sprite', { USE_TEXTURE: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
        ['ui-alpha-test-material', 'builtin-sprite', { USE_TEXTURE: true, USE_ALPHA_TEST: true, CC_USE_EMBEDDED_ALPHA: false, IS_GRAY: false }],
        ['ui-graphics-material', 'builtin-graphics', {}],
        ['default-clear-stencil', 'builtin-clear-stencil', { USE_TEXTURE: false }],
    ]) {
        const material = new cc.Material();
        material.initialize({ effectName, defines });
        cc.builtinResMgr.addAsset(key, material);
    }
}

try {
    const [effects, build] = await Promise.all(['./effects.json', './build.json'].map(getJSON));
    if (!CocosPlaytestTarget.__values__?.includes('targetId')) throw new Error('targetId is not registered as a serialized Cocos field');
    cc.game.on(cc.Game.EVENT_POST_SUBSYSTEM_INIT, () => registerMaterials(effects));
    await cc.game.init({ debugMode: cc.DebugMode.WARN, overrideSettings: {
        rendering: { renderMode: 2, customPipeline: false }, assets: { preloadAssets: [] },
    } });
    cc.view.setDesignResolutionSize(width, height, cc.ResolutionPolicy.SHOW_ALL);

    const scene = new cc.Scene('Settlement and reward');
    const canvasNode = rect(scene, 'Canvas', 0, 0, width, height);
    const canvas = canvasNode.addComponent(cc.Canvas);
    const cameraNode = rect(canvasNode, 'UI camera', 0, 0, 1, 1);
    cameraNode.setPosition(0, 0, 1000);
    const camera = cameraNode.addComponent(cc.Camera);
    camera.projection = cc.Camera.ProjectionType.ORTHO;
    camera.orthoHeight = height / 2;
    camera.near = 0.1;
    camera.far = 2000;
    camera.visibility = layer;
    camera.clearFlags = cc.Camera.ClearFlag.SOLID_COLOR;
    camera.clearColor = rgba(backdropColor);
    canvas.cameraComponent = camera;

    const board = rect(canvasNode, 'Board', 0, 0, width, height);
    paint(board, width, height, backdropColor);
    label(board, 'Heading', 'EXPEDITION', 0, 252, 405, 54);
    let total = 7;
    const score = label(board, 'Score', `Score: ${total}`, -300, 220, 200, 52, 'settlement.score');
    const status = label(board, 'ResultStatus', 'Previous result', 300, 220, 230, 52, 'settlement.status');
    const background = button(board, 'CollectReward', 'settlement.background', 'Claim reward', -145, 68, [67, 79, 105]);
    const open = button(board, 'OpenResult', 'settlement.open', 'Open result', -260, -201, [34, 96, 123]);
    const modal = createSettlement(canvasNode);

    background.on(cc.Button.EventType.CLICK, () => { score.string = `Score: ${++total}`; });
    open.on(cc.Button.EventType.CLICK, () => {
        modal.root.active = true;
        status.string = 'Result open';
    });
    modal.confirm.on(cc.Button.EventType.CLICK, () => {
        modal.root.active = false;
        status.string = 'Result confirmed';
    });

    const controller = installCocosPlaytest(cc, { buildId: build.buildId, projectId: 'settlement-p0-repair' });
    controller.registerScenario('settlement.ready', () => {
        // Prepare the fixture through the same Cocos state read by the controls.
        total = 0;
        score.string = 'Score: 0';
        status.string = 'Result closed';
        modal.root.active = false;
    });

    cc.director.runSceneImmediate(scene);
    cc.game.run();
} catch (error) {
    document.querySelector('#failure').hidden = false;
    document.querySelector('#failure').textContent = error.stack || String(error);
    console.error(error);
}
