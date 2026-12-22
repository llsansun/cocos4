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

import {
    Attribute, BlendFactor, BlendOp, BlendState, BlendTarget, Buffer, BufferInfo, BufferUsageBit, ColorMask,
    ComparisonFunc, CullMode, DepthStencilState, DescriptorSet, DescriptorSetInfo, DescriptorSetLayout,
    DescriptorSetLayoutBinding, DescriptorSetLayoutInfo, DescriptorType, Device, Format, InputAssembler,
    InputAssemblerInfo, MemoryUsageBit, PipelineLayout, PipelineLayoutInfo, PipelineState, PipelineStateInfo,
    PrimitiveMode, RasterizerState, RenderPass, SampleType, Shader, ShaderInfo, ShaderStage, ShaderStageFlagBit,
    Type, UniformBlock, Uniform, UniformSamplerTexture, ViewDimension,
} from '../../gfx';
import { CommandBuffer } from '../../gfx';
import { SetIndex, UBOGlobal, UBOCamera } from '../define';
import { GaussianSplatData } from './types';
import { GaussianSplatResources } from './gaussian-splat-resources';
import { GAUSSIAN_SPLAT_FS, GAUSSIAN_SPLAT_VS } from './gaussian-splat-shaders';

/**
 * @en Self contained GPU renderer for a single gaussian splat dataset.
 * @zh 单个高斯泼溅数据集的自包含 GPU 渲染器。
 *
 * It owns its shader / descriptor sets / pipeline state on the given GFX device and draws one
 * instanced quad per splat. The draw happens in a color-only render pass (no depth attachment),
 * so the ordered alpha blending is applied against whatever was already rendered (scene color).
 *
 * Resource binding layout:
 * - set 0: pipeline global (CCGlobal/CCCamera), provided by the active pipeline
 * - set 1: splat attribute textures (positions, covariances, colors, order)
 * - set 2: splat uniform block (model matrix + filter parameters)
 */
export class GaussianSplatRenderer {
    /** Low pass filter scale in pixels: larger means blurrier splats. */
    public filterScale = 0.3;
    /** Maximum splat radius in pixels (sigma clamp). */
    public maxSigma = 256;
    /** Global opacity multiplier. */
    public opacityScale = 1.0;

    private _device: Device | null = null;
    private _shader: Shader | null = null;
    private _pipelineLayout: PipelineLayout | null = null;
    private _pipelineState: PipelineState | null = null;
    private _splatSetLayout: DescriptorSetLayout | null = null;
    private _splatSet: DescriptorSet | null = null;
    private _uboLayout: DescriptorSetLayout | null = null;
    private _uboSet: DescriptorSet | null = null;
    private _ubo: Buffer | null = null;
    private _vertexBuffer: Buffer | null = null;
    private _indexBuffer: Buffer | null = null;
    private _inputAssembler: InputAssembler | null = null;
    private _resources: GaussianSplatResources = new GaussianSplatResources();
    private _initialized = false;

    /** Per-splat set model transform (column-major 4x4). */
    private _worldMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    /** UBO data: model matrix (16 floats) + params vec4. */
    private _uboData = new Float32Array(20);

    public get resources (): GaussianSplatResources {
        return this._resources;
    }

    public get splatCount (): number {
        return this._resources.count;
    }

    public get initialized (): boolean {
        return this._initialized;
    }

    public get pipelineState (): PipelineState | null {
        return this._pipelineState;
    }

    /**
     * @en Initialize GPU resources for the given dataset.
     * @zh 为给定数据集初始化 GPU 资源。
     */
    public initialize (device: Device, data: GaussianSplatData): boolean {
        this.destroy();
        if (!device || !data || data.count <= 0) {
            return false;
        }
        this._device = device;
        if (!this._resources.initialize(device, data)) {
            return false;
        }
        try {
            this._createVertexBuffers(device);
            this._createShader(device);
            this._createDescriptorSets(device);
        } catch (e) {
            console.warn('[GaussianSplat] initialize failed:', e);
            this.destroy();
            return false;
        }
        this._initialized = true;
        return true;
    }

    /** Update the depth-sorted splat permutation (farthest first). */
    public updateOrder (order: Uint32Array | null): void {
        this._resources.updateOrder(order);
        if (this._splatSet) {
            this._bindSplatTextures();
        }
    }

    /** Set the transform applied to the splat positions and covariance (column-major 4x4). */
    public setWorldMatrix (worldMatrix: Float32Array | number[]): void {
        if (worldMatrix.length < 16) return;
        for (let i = 0; i < 16; i++) {
            this._worldMatrix[i] = worldMatrix[i];
        }
    }

    public updateTransform (worldMatrix: Float32Array | number[]): void {
        this.setWorldMatrix(worldMatrix);
    }

    /**
     * @en Create the pipeline state against the active pipeline's global descriptor set layout.
     * @zh 基于当前管线的全局 descriptor set layout 创建管线状态。
     */
    public ensurePipelineState (
        device: Device,
        globalSetLayout: DescriptorSetLayout,
        renderPass: RenderPass,
    ): PipelineState | null {
        if (!this._shader || !this._splatSetLayout || !this._uboLayout) {
            return null;
        }
        if (this._pipelineState && this._pipelineState.renderPass === renderPass) {
            return this._pipelineState;
        }
        if (this._pipelineState) {
            this._pipelineState.destroy();
            this._pipelineState = null;
        }
        if (this._pipelineLayout) {
            this._pipelineLayout.destroy();
            this._pipelineLayout = null;
        }
        const setLayouts: DescriptorSetLayout[] = [];
        setLayouts[SetIndex.GLOBAL] = globalSetLayout;
        setLayouts[SetIndex.MATERIAL] = this._splatSetLayout;
        setLayouts[SetIndex.LOCAL] = this._uboLayout;
        this._pipelineLayout = device.createPipelineLayout(new PipelineLayoutInfo(setLayouts));

        const rasterizerState = new RasterizerState();
        rasterizerState.cullMode = CullMode.NONE;

        const depthStencilState = new DepthStencilState();
        depthStencilState.depthTest = false;
        depthStencilState.depthWrite = false;
        depthStencilState.depthFunc = ComparisonFunc.LESS_EQUAL;

        // premultiplied alpha: dst = src.rgb * 1 + dst.rgb * (1 - src.a)
        const blendTarget = new BlendTarget(
            true,
            BlendFactor.ONE,
            BlendFactor.ONE_MINUS_SRC_ALPHA,
            BlendOp.ADD,
            BlendFactor.ONE,
            BlendFactor.ONE_MINUS_SRC_ALPHA,
            BlendOp.ADD,
            ColorMask.ALL,
        );
        const blendState = new BlendState(false, false, undefined, [blendTarget]);

        const info = new PipelineStateInfo(
            this._shader,
            this._pipelineLayout,
            renderPass,
            undefined,
            rasterizerState,
            depthStencilState,
            blendState,
            PrimitiveMode.TRIANGLE_LIST,
        );
        this._pipelineState = device.createPipelineState(info);
        return this._pipelineState;
    }

    /**
     * @en Record the splat draw into the command buffer.
     * @zh 向命令缓冲区录制高斯绘制命令。
     * @param cmdBuff Command buffer
     * @param globalSet Global descriptor set of the active pipeline
     * @param renderPass Active render pass (must match the one used by ensurePipelineState)
     */
    public draw (cmdBuff: CommandBuffer, globalSet: DescriptorSet, renderPass: RenderPass): void {
        if (!this._initialized || !this._pipelineState || !this._splatSet || !this._uboSet || !this._inputAssembler) {
            return;
        }
        if (this._pipelineState.renderPass !== renderPass) {
            return;
        }
        // splat indices in sorted order; the instance count equals the splat count
        this._inputAssembler.instanceCount = this._resources.count;
        this._updateUBO();

        cmdBuff.bindDescriptorSet(SetIndex.GLOBAL, globalSet);
        cmdBuff.bindPipelineState(this._pipelineState);
        cmdBuff.bindDescriptorSet(SetIndex.MATERIAL, this._splatSet);
        cmdBuff.bindDescriptorSet(SetIndex.LOCAL, this._uboSet);
        cmdBuff.bindInputAssembler(this._inputAssembler);
        cmdBuff.draw(this._inputAssembler);
    }

    private _updateUBO (): void {
        if (!this._ubo) return;
        this._uboData.set(this._worldMatrix, 0);
        this._uboData[16] = this.filterScale;
        this._uboData[17] = this.maxSigma;
        this._uboData[18] = this.opacityScale;
        this._uboData[19] = 0;
        this._ubo.update(this._uboData);
    }

    private _createVertexBuffers (device: Device): void {
        // unit quad: 2 triangles, interleaved [position xyz, local xy, uv]
        const vertices = new Float32Array([
            -1, -1, 0, -1, -1, 0, 0,
            1, -1, 0, 1, -1, 1, 0,
            1, 1, 0, 1, 1, 1, 1,
            -1, 1, 0, -1, 1, 0, 1,
        ]);
        const indices = new Uint16Array([0, 2, 1, 0, 3, 2]);

        this._vertexBuffer = device.createBuffer(new BufferInfo(
            BufferUsageBit.VERTEX,
            MemoryUsageBit.DEVICE,
            vertices.byteLength,
            vertices.BYTES_PER_ELEMENT * 7,
        ));
        this._vertexBuffer.update(vertices);

        this._indexBuffer = device.createBuffer(new BufferInfo(
            BufferUsageBit.INDEX,
            MemoryUsageBit.DEVICE,
            indices.byteLength,
            indices.BYTES_PER_ELEMENT,
        ));
        this._indexBuffer.update(indices);

        const attributes = [
            new Attribute('a_position', Format.RGB32F),
            new Attribute('a_local', Format.RG32F),
            new Attribute('a_texcoord', Format.RG32F),
        ];
        this._inputAssembler = device.createInputAssembler(new InputAssemblerInfo(
            attributes,
            [this._vertexBuffer],
            this._indexBuffer,
        ));
    }

    private _createShader (device: Device): void {
        const splatBindings = [
            new DescriptorSetLayoutBinding(0, DescriptorType.SAMPLER_TEXTURE, 1, ShaderStageFlagBit.VERTEX, undefined, ViewDimension.TEX2D, SampleType.UNFILTERABLE_FLOAT),
            new DescriptorSetLayoutBinding(1, DescriptorType.SAMPLER_TEXTURE, 1, ShaderStageFlagBit.VERTEX, undefined, ViewDimension.TEX2D, SampleType.UNFILTERABLE_FLOAT),
            new DescriptorSetLayoutBinding(2, DescriptorType.SAMPLER_TEXTURE, 1, ShaderStageFlagBit.VERTEX, undefined, ViewDimension.TEX2D, SampleType.UNFILTERABLE_FLOAT),
            new DescriptorSetLayoutBinding(3, DescriptorType.SAMPLER_TEXTURE, 1, ShaderStageFlagBit.VERTEX, undefined, ViewDimension.TEX2D, SampleType.UNFILTERABLE_FLOAT),
        ];
        this._splatSetLayout = device.createDescriptorSetLayout(new DescriptorSetLayoutInfo(splatBindings));

        const uboBindings = [
            new DescriptorSetLayoutBinding(0, DescriptorType.UNIFORM_BUFFER, 1, ShaderStageFlagBit.VERTEX),
        ];
        this._uboLayout = device.createDescriptorSetLayout(new DescriptorSetLayoutInfo(uboBindings));

        this._shader = device.createShader(new ShaderInfo(
            'gaussian-splat-shader',
            [
                new ShaderStage(ShaderStageFlagBit.VERTEX, GAUSSIAN_SPLAT_VS),
                new ShaderStage(ShaderStageFlagBit.FRAGMENT, GAUSSIAN_SPLAT_FS),
            ],
            [
                new Attribute('a_position', Format.RGB32F),
                new Attribute('a_local', Format.RG32F),
                new Attribute('a_texcoord', Format.RG32F),
            ],
            [
                // global UBOs declared in set 0 (provided by the active pipeline)
                UBOGlobal.LAYOUT,
                UBOCamera.LAYOUT,
                new UniformBlock(2, 0, 'SplatUBO', [
                    new Uniform('gs_modelWorld', Type.MAT4, 1),
                    new Uniform('gs_params', Type.FLOAT4, 1),
                ], 1),
            ],
            [],
            [
                new UniformSamplerTexture(1, 0, 'gs_positionsTexture', Type.SAMPLER2D, 1),
                new UniformSamplerTexture(1, 1, 'gs_covariancesTexture', Type.SAMPLER2D, 1),
                new UniformSamplerTexture(1, 2, 'gs_colorsTexture', Type.SAMPLER2D, 1),
                new UniformSamplerTexture(1, 3, 'gs_orderTexture', Type.SAMPLER2D, 1),
            ],
        ));
    }

    private _createDescriptorSets (device: Device): void {
        if (!this._splatSetLayout || !this._uboLayout) return;
        this._splatSet = device.createDescriptorSet(new DescriptorSetInfo(this._splatSetLayout));
        this._uboSet = device.createDescriptorSet(new DescriptorSetInfo(this._uboLayout));

        this._ubo = device.createBuffer(new BufferInfo(
            BufferUsageBit.UNIFORM,
            MemoryUsageBit.HOST | MemoryUsageBit.DEVICE,
            this._uboData.byteLength,
            4,
        ));
        this._bindSplatTextures();
        this._uboSet.bindBuffer(0, this._ubo);
        this._uboSet.update();
    }

    private _bindSplatTextures (): void {
        if (!this._splatSet || !this._resources.sampler) return;
        const r = this._resources;
        const sampler = r.sampler;
        // gfx.DescriptorSet.bindTexture takes a typed descriptor index, the runtime accepts the
        // binding index directly (same usage as the built-in post-process passes do).
        const bind = (binding: number, texture: typeof r.positionsTexture): void => {
            if (texture) {
                this._splatSet!.bindSampler(binding, sampler!);
                this._splatSet!.bindTexture(binding, texture);
            }
        };
        bind(0, r.positionsTexture);
        bind(1, r.covariancesTexture);
        bind(2, r.colorsTexture);
        bind(3, r.orderTexture);
        this._splatSet.update();
    }

    public destroy (): void {
        this._initialized = false;
        if (this._pipelineState) { this._pipelineState.destroy(); this._pipelineState = null; }
        if (this._pipelineLayout) { this._pipelineLayout.destroy(); this._pipelineLayout = null; }
        if (this._splatSet) { this._splatSet.destroy(); this._splatSet = null; }
        if (this._uboSet) { this._uboSet.destroy(); this._uboSet = null; }
        if (this._splatSetLayout) { this._splatSetLayout.destroy(); this._splatSetLayout = null; }
        if (this._uboLayout) { this._uboLayout.destroy(); this._uboLayout = null; }
        if (this._shader) { this._shader.destroy(); this._shader = null; }
        if (this._inputAssembler) { this._inputAssembler.destroy(); this._inputAssembler = null; }
        if (this._vertexBuffer) { this._vertexBuffer.destroy(); this._vertexBuffer = null; }
        if (this._indexBuffer) { this._indexBuffer.destroy(); this._indexBuffer = null; }
        if (this._ubo) { this._ubo.destroy(); this._ubo = null; }
        this._resources.destroy();
        this._device = null;
    }
}
