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
        const root = cclegacy.director?.root as unknown as { pipeline?: { forwardFlow?: { stages?: GaussianSplatStage[] } } } | null;
        const stages = root?.pipeline?.forwardFlow?.stages;
        if (!stages) return null;
        for (let i = 0; i < stages.length; i++) {
            if (stages[i] instanceof GaussianSplatStage) {
                return stages[i];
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
        // Mat4 stores its 16 elements as named fields (row-major m00..m33); the renderer expects a
        // column-major Float32Array (same memory layout as GLSL mat4), so transpose on the fly.
        const world = this.node.worldMatrix;
        const src = [
            world.m00, world.m01, world.m02, world.m03,
            world.m04, world.m05, world.m06, world.m07,
            world.m08, world.m09, world.m10, world.m11,
            world.m12, world.m13, world.m14, world.m15,
        ];
        const w = this._worldMatrix;
        for (let c = 0; c < 4; c++) {
            for (let r = 0; r < 4; r++) {
                w[c * 4 + r] = src[r * 4 + c];
            }
        }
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
