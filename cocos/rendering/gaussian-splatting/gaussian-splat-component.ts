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

import { ccclass, serializable, type } from 'cc.decorator';
import { Component } from '../../scene-graph/component';
import { Node } from '../../scene-graph/node';
import { warn } from '../../core/platform/debug';
import { GaussianSplatData } from './types';
import { GaussianSplatStage } from './gaussian-splat-stage';
import { GaussianSplatRenderer } from './gaussian-splat-renderer';
import { parseGaussianSplatPly, createProceduralGaussianSplats } from './ply-utils';
import { cclegacy } from '../../core';

/**
 * @en Component that marks a node as a gaussian splat object.
 * @zh 将节点标记为高斯泼溅对象的组件。
 *
 * The component loads a `.ply` gaussian splat file (or a procedural demo set) and hands the data
 * to the `GaussianSplatStage` of the active forward pipeline. The node's world transform is
 * applied to the splats while rendering.
 *
 * Usage:
 * ```ts
 * const component = node.addComponent(GaussianSplatComponent);
 * component.plyUrl = 'assets/my-scene.ply'; // or leave empty to show the procedural demo
 * ```
 */
@ccclass('cocos.GaussianSplatComponent')
export class GaussianSplatComponent extends Component {
    @serializable
    protected _plyUrl = '';
    @serializable
    protected _useProceduralFallback = true;
    @serializable
    protected _proceduralCount = 4096;
    @serializable
    protected _proceduralRadius = 1.0;

    private _data: GaussianSplatData | null = null;
    private _renderer: GaussianSplatRenderer | null = null;
    private _stage: GaussianSplatStage | null = null;
    private _worldMatrix = new Float32Array(16);

    /** @en URL or path of a binary little-endian .ply gaussian splat file. */
    public get plyUrl (): string {
        return this._plyUrl;
    }
    public set plyUrl (value: string) {
        this._plyUrl = value || '';
    }

    public get proceduralCount (): number {
        return this._proceduralCount;
    }
    public set proceduralCount (value: number) {
        this._proceduralCount = value;
    }

    public get proceduralRadius (): number {
        return this._proceduralRadius;
    }
    public set proceduralRadius (value: number) {
        this._proceduralRadius = value;
    }

    public get data (): GaussianSplatData | null {
        return this._data;
    }

    /** @en Number of splats currently loaded. */
    public get splatCount (): number {
        return this._data ? this._data.count : 0;
    }

    /** @en The GPU renderer bound to this component's splat set, or null before it is attached. */
    public getRenderer (): GaussianSplatRenderer | null {
        return this._renderer;
    }

    /**
     * @en Set the splat data directly (bypassing the plyUrl XHR loader).
     * @zh 直接设置高斯数据（跳过 plyUrl 的网络加载）。
     */
    public setData (data: GaussianSplatData | null): void {
        this._data = data;
        this._attach();
    }

    /** @en Whether the component should fall back to procedural data when no plyUrl is set. */
    public get useProceduralFallback (): boolean {
        return this._useProceduralFallback;
    }
    public set useProceduralFallback (value: boolean) {
        this._useProceduralFallback = value;
    }

    public onLoad (): void {
        this._ensureData();
    }

    private _ensureData (): void {
        if (this._data) return;
        if (!this._plyUrl && this._useProceduralFallback) {
            this._data = createProceduralGaussianSplats({
                count: this._proceduralCount,
                radius: this._proceduralRadius,
            });
        }
    }

    /**
     * @en Load the data from `plyUrl`. Uses the procedural fallback when loading is not possible.
     * @zh 从 `plyUrl` 加载数据。无法加载时使用程序化数据兜底。
     */
    public load (): void {
        if (!this._plyUrl) {
            this._ensureData();
            this._attach();
            return;
        }
        const url = this._plyUrl;
        const onLoaded = (buffer: ArrayBuffer): void => {
            const parsed = parseGaussianSplatPly(buffer);
            if (parsed && parsed.count > 0) {
                this._data = parsed;
            } else {
                warn(`[GaussianSplat] failed to parse ${url}, falling back to procedural data.`);
                this._data = createProceduralGaussianSplats({
                    count: this._proceduralCount,
                    radius: this._proceduralRadius,
                });
            }
            this._attach();
        };
        // web / mini-game environment: XHR returns an ArrayBuffer
        try {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.responseType = 'arraybuffer';
            xhr.onload = (): void => {
                if (xhr.status === 200 || xhr.status === 0) {
                    onLoaded(xhr.response as ArrayBuffer);
                } else {
                    warn(`[GaussianSplat] failed to load ${url} (${xhr.status}), falling back to procedural data.`);
                    this._ensureData();
                    this._attach();
                }
            };
            xhr.onerror = (): void => {
                warn(`[GaussianSplat] failed to load ${url}, falling back to procedural data.`);
                this._ensureData();
                this._attach();
            };
            xhr.send();
        } catch (e) {
            warn('[GaussianSplat] XHR unavailable, falling back to procedural data.', e);
            this._ensureData();
            this._attach();
        }
    }

    private _getStage (): GaussianSplatStage | null {
        // ForwardPipeline exposes flows through `pipeline.flows`; each flow owns its stages.
        const root = cclegacy.director?.root as unknown as {
            pipeline?: { flows?: Array<{ stages?: GaussianSplatStage[] }> };
        } | null;
        const flows = root?.pipeline?.flows;
        if (!flows) return null;
        for (let i = 0; i < flows.length; i++) {
            const stages = flows[i].stages;
            if (!stages) continue;
            for (let j = 0; j < stages.length; j++) {
                if (stages[j] instanceof GaussianSplatStage) {
                    return stages[j];
                }
            }
        }
        return null;
    }

    private _attach (): void {
        if (!this._data || this._renderer) return;
        const stage = this._stage || this._getStage();
        if (!stage) {
            warn('[GaussianSplat] GaussianSplatStage not found in the active pipeline, '
                + 'add it to forwardFlow.stages to render gaussian splats.');
            return;
        }
        this._stage = stage;
        this._updateWorldMatrix();
        this._renderer = stage.addSplatData(this._data, this._worldMatrix);
    }

    private _updateWorldMatrix (): void {
        // Mat4 fields are named in column-major order: m00..m03 = column 0 (index 0..3), m04..m07 =
        // column 1, ... which is exactly the GLSL mat4 memory layout. Copy them straight through.
        const world = this.node.worldMatrix;
        const w = this._worldMatrix;
        w[0] = world.m00; w[1] = world.m01; w[2] = world.m02; w[3] = world.m03;
        w[4] = world.m04; w[5] = world.m05; w[6] = world.m06; w[7] = world.m07;
        w[8] = world.m08; w[9] = world.m09; w[10] = world.m10; w[11] = world.m11;
        w[12] = world.m12; w[13] = world.m13; w[14] = world.m14; w[15] = world.m15;
    }

    protected update (dt: number): void {
        if (!this._renderer) return;
        this._updateWorldMatrix();
        this._renderer.setWorldMatrix(this._worldMatrix);
    }

    public onDestroy (): void {
        if (this._stage && this._renderer) {
            this._stage.removeSplatData(this._renderer);
        }
        this._renderer = null;
        this._stage = null;
        this._data = null;
    }
}
