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
    Address, BufferTextureCopy, Device, Extent, Filter, Format, Offset, Sampler, SamplerInfo, Texture, TextureInfo,
    TextureSubresLayers, TextureType, TextureUsageBit,
} from '../../gfx';
import { GaussianSplatData } from './types';

/**
 * @en GPU resources used by a single gaussian splat set.
 * @zh 单个高斯泼溅集合使用的 GPU 资源。
 *
 * The per-splat attributes are packed into RGBA32F textures:
 * - positions: (x, y, z, opacity)
 * - covariances: (xx, xy, xz, yy) and (yz, zz, 0, 0), two horizontally adjacent texels per splat
 * - colors: (r, g, b, 1)
 * - order: xy coordinate of the next splat to draw (depth sorted permutation), one RGBA32F texel per splat
 */
export class GaussianSplatResources {
    public count = 0;

    public positionsTexture: Texture | null = null;
    public covariancesTexture: Texture | null = null;
    public colorsTexture: Texture | null = null;
    public orderTexture: Texture | null = null;

    public textureWidth = 0;
    public textureHeight = 0;

    public sampler: Sampler | null = null;

    private _device: Device | null = null;

    public initialize (device: Device, data: GaussianSplatData): boolean {
        this.destroy();
        if (!device || !data || data.count <= 0) {
            return false;
        }
        this._device = device;
        this.count = data.count;

        const count = data.count;
        const width = Math.min(count, 2048);
        const height = Math.ceil(count / width);
        this.textureWidth = width;
        this.textureHeight = height;

        const positions = new Float32Array(width * height * 4);
        const covariances = new Float32Array(width * height * 8);
        const colors = new Float32Array(width * height * 4);
        for (let i = 0; i < count; i++) {
            positions[i * 4] = data.positions[i * 3];
            positions[i * 4 + 1] = data.positions[i * 3 + 1];
            positions[i * 4 + 2] = data.positions[i * 3 + 2];
            positions[i * 4 + 3] = data.opacities[i];

            // covariance is stored in two adjacent texels: (xx, xy, xz, yy) and (yz, zz, 0, 0)
            covariances[i * 8] = data.covariances[i * 6];
            covariances[i * 8 + 1] = data.covariances[i * 6 + 1];
            covariances[i * 8 + 2] = data.covariances[i * 6 + 2];
            covariances[i * 8 + 3] = data.covariances[i * 6 + 3];
            covariances[i * 8 + 4] = data.covariances[i * 6 + 4];
            covariances[i * 8 + 5] = data.covariances[i * 6 + 5];
            covariances[i * 8 + 6] = 0;
            covariances[i * 8 + 7] = 0;

            colors[i * 4] = data.colors[i * 3];
            colors[i * 4 + 1] = data.colors[i * 3 + 1];
            colors[i * 4 + 2] = data.colors[i * 3 + 2];
            colors[i * 4 + 3] = 1;
        }

        this.positionsTexture = this._createFloatTexture(device, width, height, positions);
        this.covariancesTexture = this._createFloatTexture(device, width * 2, height, covariances);
        this.colorsTexture = this._createFloatTexture(device, width, height, colors);
        this.orderTexture = this._createFloatTexture(device, width, height, this._buildOrderData(count, width, null));

        this.sampler = device.getSampler(new SamplerInfo(
            Filter.POINT,
            Filter.POINT,
            Filter.NONE,
            Address.CLAMP,
            Address.CLAMP,
            Address.CLAMP,
        ));
        return true;
    }

    /**
     * @en Update the order texture, which stores the texel coordinate of the i-th splat to draw.
     * @zh 更新顺序纹理，存储第 i 个要绘制的高斯对应的纹素坐标。
     * @param order Depth-sorted splat indices (farthest first), or null to upload natural order
     */
    public updateOrder (order: Uint32Array | null): void {
        if (!this.orderTexture || !this._device) {
            return;
        }
        const data = this._buildOrderData(this.count, this.textureWidth, order);
        this._uploadTexture(this.orderTexture, data);
    }

    private _buildOrderData (count: number, width: number, order: Uint32Array | null): Float32Array {
        const data = new Float32Array(width * this.textureHeight * 4);
        for (let i = 0; i < count; i++) {
            const src = order ? order[i] : i;
            // integer texel coordinate of the source splat, the shader reads it with texelFetch
            data[i * 4] = src % width;
            data[i * 4 + 1] = Math.floor(src / width);
            data[i * 4 + 2] = 1;
            data[i * 4 + 3] = 0;
        }
        return data;
    }

    private _createFloatTexture (device: Device, width: number, height: number, data: Float32Array): Texture {
        const tex = device.createTexture(new TextureInfo(
            TextureType.TEX2D,
            TextureUsageBit.SAMPLED,
            Format.RGBA32F,
            width,
            height,
        ));
        this._uploadTexture(tex, data);
        return tex;
    }

    private _uploadTexture (texture: Texture, data: Float32Array): void {
        if (!this._device) return;
        const region = new BufferTextureCopy(
            0,
            0,
            0,
            new Offset(0, 0, 0),
            new Extent(texture.width, texture.height, 1),
            new TextureSubresLayers(0, 0, 1),
        );
        this._device.copyBuffersToTexture([data], texture, [region]);
    }

    public destroy (): void {
        if (this.positionsTexture) { this.positionsTexture.destroy(); this.positionsTexture = null; }
        if (this.covariancesTexture) { this.covariancesTexture.destroy(); this.covariancesTexture = null; }
        if (this.colorsTexture) { this.colorsTexture.destroy(); this.colorsTexture = null; }
        if (this.orderTexture) { this.orderTexture.destroy(); this.orderTexture = null; }
        if (this.sampler) { this.sampler.destroy(); this.sampler = null; }
        this._device = null;
        this.count = 0;
        this.textureWidth = 0;
        this.textureHeight = 0;
    }
}
