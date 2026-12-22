/*
 Copyright (c) 2026 Xiamen Yaji Software Co., Ltd.

 https://www.cocos.com/

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights
 to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 copies of the Software, and to permit persons to whom the Software is furnished
 to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
*/

import { ccclass } from 'cc.decorator';
import {
    Color, ColorAttachment, DepthStencilAttachment, Framebuffer, Format, LoadOp, RenderPass, RenderPassInfo, Rect,
} from '../../gfx';
import { Camera } from '../../render-scene/scene';
import { IRenderStageInfo, RenderStage } from '../render-stage';
import { RenderPipeline } from '../render-pipeline';
import { RenderFlow } from '../render-flow';
import { GaussianSplatData } from './types';
import { GaussianSplatRenderer } from './gaussian-splat-renderer';
import { GaussianSplatSorter } from './gaussian-splat-sort';

/**
 * @en A render stage that draws all registered gaussian splat sets on top of the scene color.
 * @zh 在场景颜色之上绘制所有已注册高斯泼溅集合的渲染阶段。
 *
 * The stage is topology agnostic: after the forward/lighting stages have written the scene color,
 * it opens a color-only render pass (LOAD) on the camera's framebuffer and records the splat draws
 * itself, so it does not depend on the material queue or the material system.
 *
 * Usage with the forward pipeline (the default pipeline in v4):
 * ```ts
 * const pipeline = legacyCC.director.root.pipeline as ForwardPipeline;
 * const stage = new GaussianSplatStage();
 * stage.initialize(GaussianSplatStage.initInfo);
 * // NOTE: stages are sorted on activation, so insert before the pipeline is activated,
 * // or splice then call pipeline.activate() again from a user controlled pipeline.
 * pipeline.forwardFlow.stages.push(stage);
 * ```
 */
@ccclass('GaussianSplatStage')
export class GaussianSplatStage extends RenderStage {
    public static initInfo: IRenderStageInfo = {
        name: 'GaussianSplatStage',
        priority: 19,
        tag: 0,
    };

    private _renderers: GaussianSplatRenderer[] = [];
    private _sorters: GaussianSplatSorter[] = [];
    private _datas: GaussianSplatData[] = [];
    private _renderPass: RenderPass | null = null;
    private _renderPassFormat: Format = Format.UNKNOWN;
    private _frame = 0;

    /** Whether splats are sorted by distance to the camera every frame. */
    public sortEveryFrame = true;
    /** Sort interval in frames when sortEveryFrame is false. */
    public sortInterval = 4;

    constructor () {
        super();
    }

    public initialize (info: IRenderStageInfo): boolean {
        super.initialize(info);
        return true;
    }

    /**
     * @en Register a splat dataset, its GPU resources are created on first render.
     * @zh 注册一个高斯数据集，首次渲染时创建其 GPU 资源。
     */
    public addSplatData (data: GaussianSplatData, worldMatrix?: Float32Array | number[]): GaussianSplatRenderer | null {
        if (!data || data.count <= 0) {
            return null;
        }
        const renderer = new GaussianSplatRenderer();
        if (worldMatrix) {
            renderer.setWorldMatrix(worldMatrix);
        }
        this._renderers.push(renderer);
        this._sorters.push(new GaussianSplatSorter());
        this._datas.push(data);
        return renderer;
    }

    public removeSplatData (renderer: GaussianSplatRenderer): void {
        const index = this._renderers.indexOf(renderer);
        if (index < 0) return;
        renderer.destroy();
        this._renderers.splice(index, 1);
        this._sorters.splice(index, 1);
        this._datas.splice(index, 1);
    }

    public activate (pipeline: RenderPipeline, flow: RenderFlow): void {
        this._pipeline = pipeline;
        this._flow = flow;
    }

    public destroy (): void {
        for (let i = 0; i < this._renderers.length; i++) {
            this._renderers[i].destroy();
        }
        this._renderers.length = 0;
        this._sorters.length = 0;
        this._datas.length = 0;
        if (this._renderPass) {
            this._renderPass.destroy();
            this._renderPass = null;
        }
    }

    public render (camera: Camera): void {
        if (!this._pipeline || !camera.window) {
            return;
        }
        const pipeline = this._pipeline;
        const device = pipeline.device;
        const cmdBuff = pipeline.commandBuffers[0];
        const framebuffer = camera.window.framebuffer as Framebuffer;
        if (!framebuffer) {
            return;
        }
        const globalDS = pipeline.descriptorSet;
        const globalDSLayout = pipeline.descriptorSetLayout;
        if (!globalDS || !globalDSLayout) {
            return;
        }

        // lazily create GPU resources and upload the depth sorted order
        const doSort = this.sortEveryFrame || (this._frame % Math.max(1, this.sortInterval)) === 0;
        let hasRenderer = false;
        for (let i = 0; i < this._renderers.length; i++) {
            const renderer = this._renderers[i];
            if (!renderer.initialized) {
                if (!renderer.initialize(device, this._datas[i])) {
                    continue;
                }
            }
            if (doSort) {
                const order = this._sorters[i].sort(
                    this._datas[i].positions,
                    this._datas[i].count,
                    camera.position.x,
                    camera.position.y,
                    camera.position.z,
                );
                renderer.updateOrder(order);
            }
            hasRenderer = true;
        }
        this._frame++;
        if (!hasRenderer) {
            return;
        }

        const colorTexture = framebuffer.colorTextures[0];
        const colorFormat = colorTexture ? colorTexture.format : Format.RGBA8;
        const pass = this._getColorOnlyRenderPass(device, colorFormat);
        if (!pass) {
            return;
        }

        // render area = camera viewport in pixels
        const windowWidth = camera.window.width;
        const windowHeight = camera.window.height;
        const vp = camera.viewport;
        const renderArea = new Rect(
            vp.x * windowWidth,
            vp.y * windowHeight,
            vp.width * windowWidth,
            vp.height * windowHeight,
        );

        cmdBuff.beginRenderPass(pass, framebuffer, renderArea, [], camera.clearDepth, camera.clearStencil);
        cmdBuff.bindDescriptorSet(0, globalDS);
        for (let i = 0; i < this._renderers.length; i++) {
            const renderer = this._renderers[i];
            if (!renderer.initialized) continue;
            const pso = renderer.ensurePipelineState(device, globalDSLayout, pass);
            if (!pso) continue;
            renderer.draw(cmdBuff, globalDS, pass);
        }
        cmdBuff.endRenderPass();
    }

    private _getColorOnlyRenderPass (device: RenderPipeline['device'], colorFormat: Format): RenderPass | null {
        if (this._renderPass && this._renderPassFormat === colorFormat) {
            return this._renderPass;
        }
        if (this._renderPass) {
            this._renderPass.destroy();
            this._renderPass = null;
        }
        const colorAttachment = new ColorAttachment();
        colorAttachment.format = colorFormat;
        colorAttachment.loadOp = LoadOp.LOAD;
        const depthStencil = new DepthStencilAttachment();
        depthStencil.format = Format.UNKNOWN;
        const info = new RenderPassInfo([colorAttachment], depthStencil);
        this._renderPass = device.createRenderPass(info);
        this._renderPassFormat = colorFormat;
        return this._renderPass;
    }
}
