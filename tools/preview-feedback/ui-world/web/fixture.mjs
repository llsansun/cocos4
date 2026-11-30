import * as cc from './engine/cc.js';
import { installCocosPlaytest } from './runtime.mjs';
const W=960,H=640,layer=cc.Layers.Enum.UI_2D;
const rgba=values=>new cc.Color(...values,255);
function node(parent,name,x,y,w,h){const n=new cc.Node(name);n.layer=layer;parent.addChild(n);n.setPosition(x,y,0);n.addComponent(cc.UITransform).setContentSize(w,h);return n;}
function paint(n,w,h,rgb){const g=n.addComponent(cc.Graphics);g.fillColor=rgba(rgb);g.rect(-w/2,-h/2,w,h);g.fill();return g;}
function text(parent,name,value,x,y,w,h,size){const n=node(parent,name,x,y,w,h);const l=n.addComponent(cc.Label);l.string=value;l.fontFamily='Arial';l.fontSize=size;l.lineHeight=size+6;l.color=rgba([236,245,255]);l.horizontalAlign=cc.Label.HorizontalAlign.CENTER;l.verticalAlign=cc.Label.VerticalAlign.CENTER;l.overflow=cc.Label.Overflow.SHRINK;l.enableWrapText=true;return l;}
class MaskClickController extends cc.Component { clicks=0; }
cc.js.setClassName('MaskClickController',MaskClickController);
try {
 const [effects,build]=await Promise.all(['./effects.json','./build.json'].map(async url=>{const r=await fetch(url);if(!r.ok)throw Error(url+':'+r.status);return r.json();}));
 cc.game.on(cc.Game.EVENT_POST_SUBSYSTEM_INIT,()=>{
  for(const source of effects)Object.assign(new cc.EffectAsset(),source).onLoaded();
  for(const [key,effectName,defines] of [
   ['ui-base-material','builtin-sprite',{USE_TEXTURE:false}],
   ['ui-sprite-material','builtin-sprite',{USE_TEXTURE:true,CC_USE_EMBEDDED_ALPHA:false,IS_GRAY:false}],
   ['ui-alpha-test-material','builtin-sprite',{USE_TEXTURE:true,USE_ALPHA_TEST:true,CC_USE_EMBEDDED_ALPHA:false,IS_GRAY:false}],
   ['ui-graphics-material','builtin-graphics',{}],
   ['default-clear-stencil','builtin-clear-stencil',{USE_TEXTURE:false}],
  ]){const m=new cc.Material();m.initialize({effectName,defines});cc.builtinResMgr.addAsset(key,m);}
 });
 await cc.game.init({debugMode:cc.DebugMode.WARN,overrideSettings:{rendering:{renderMode:2,customPipeline:false},assets:{preloadAssets:[]}}});
 cc.view.setDesignResolutionSize(W,H,cc.ResolutionPolicy.SHOW_ALL);
 const scene=new cc.Scene('RotatedRoundedMask');
 const canvasNode=node(scene,'Canvas',0,0,W,H),canvas=canvasNode.addComponent(cc.Canvas);
 const cameraNode=new cc.Node('UICamera');canvasNode.addChild(cameraNode);cameraNode.setPosition(0,0,1000);
 const camera=cameraNode.addComponent(cc.Camera);camera.projection=cc.Camera.ProjectionType.ORTHO;camera.orthoHeight=H/2;camera.near=.1;camera.far=2000;camera.visibility=layer;camera.clearFlags=cc.Camera.ClearFlag.SOLID_COLOR;camera.clearColor=rgba([18,26,39]);canvas.cameraComponent=camera;
 const controller=canvasNode.addComponent(MaskClickController);
 text(canvasNode,'Title','ROTATED ROUNDED MASK',0,260,800,55,32);
 text(canvasNode,'Instructions','Two physical clicks; exactly one button action.',0,210,840,40,21);
 const counter=text(canvasNode,'ActionCount','Actions: 0',0,-220,500,60,34);
 const panel=node(canvasNode,'MaskPanel',0,10,300,200);panel.setRotationFromEuler(0,0,25);
 const mask=panel.addComponent(cc.Mask);mask.type=cc.Mask.Type.GRAPHICS_RECT;mask.radius=60;
 const parentLabel=text(panel,'ParentLabel','MASKED PARENT\nTEXT GEOMETRY',0,0,260,120,28);
 const buttonNode=node(parentLabel.node,'ActionButton',110,60,120,100);paint(buttonNode,120,100,[34,197,94]);
 const button=buttonNode.addComponent(cc.Button);button.transition=cc.Button.Transition.NONE;
 buttonNode.on(cc.Button.EventType.CLICK,()=>{controller.clicks++;counter.string='Actions: '+controller.clicks;});
 // These rendered witnesses are clipped by the same real Mask. They also give
 // the automatic framebuffer sampler points safely inside/outside its arc.
 const inside=node(buttonNode,'InsideSample',-20,-15,4,4);paint(inside,4,4,[34,197,94]);
 const outside=node(buttonNode,'CornerSample',30,30,4,4);paint(outside,4,4,[34,197,94]);
 // Independent P2-only transform race. P1 mask/input fixture stays unchanged.
 const lateLabel=text(canvasNode,'LateTransformLabel','████',-260,40,160,80,48);
 const witness=node(canvasNode,'SubmittedPixelWitness',-315,40,2,2);
 const witnessGraphics=witness.addComponent(cc.Graphics);witnessGraphics.fillColor=new cc.Color(0,0,0,0);witnessGraphics.rect(-1,-1,2,2);witnessGraphics.fill();
 cc.director.on(cc.Director.EVENT_BEFORE_DRAW,()=>lateLabel.node.setPosition(-260,40,0));
 cc.director.on(cc.Director.EVENT_AFTER_RENDER,()=>lateLabel.node.setPosition(-210,40,0));
 installCocosPlaytest(cc,{buildId:build.buildId,projectId:'engine-ui-mask-regression'});
 cc.director.runSceneImmediate(scene);cc.game.run();
}catch(error){document.querySelector('#failure').hidden=false;document.querySelector('#failure').textContent=error.stack||String(error);console.error(error);}
