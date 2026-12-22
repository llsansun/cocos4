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

/**
 * @en Rendering technique used to draw a gaussian splat set.
 * @zh 绘制高斯泼溅集合所使用的渲染技术。
 *
 * `gaussians-to-points-to-quads` writes instanced quads to a points texture (two half-float texels per point),
 * which is topology agnostic and only needs 4 vertices per splat. `gaussians-to-quads` expands the gaussians
 * directly into quads in a compute pass. The latter needs compute shader/storage buffer support (WebGPU/native),
 * the default fallback is the instanced version, which runs on WebGL2.
 */
export enum SplatRenderingMode {
    /**
     * @en Convert gaussians to points first, then expand to quads with instanced draw.
     * @zh 先把高斯转成点写入纹理，再用实例化绘制展开为屏幕对齐的四边形（WebGL2 通用）。
     */
    GaussiansToPointsToQuads = 0,
    /**
     * @en Expand gaussians to quads in a compute pass (requires compute support).
     * @zh 在计算 pass 中直接把高斯展开为四边形（需要 Compute Shader 支持）。
     */
    GaussiansToQuads = 1,
}

/**
 * @en Sort mode of the gaussian splats.
 * @zh 高斯泼溅的排序模式。
 */
export enum SplatSortMode {
    /**
     * @en No sorting.
     * @zh 不排序。
     */
    None = 0,
    /**
     * @en Sort by distance to the camera (back to front). Performed on the CPU.
     * @zh 按到相机的距离从后往前排序（CPU 排序，兼容性最好）。
     */
    CpuDistance = 1,
}

/**
 * @en A single gaussian splat in world space.
 * @zh 世界空间中的单个高斯泼溅。
 *
 * The covariance is stored as a 3x3 symmetric matrix's upper triangle: (xx, xy, xz, yy, yz, zz).
 * Color is linear RGB (0~1) plus opacity (alpha), the SH representation is decoded before upload.
 */
export interface GaussianSplat {
    position: Float32Array | number[];
    /** Upper triangle of the 3x3 covariance matrix, 6 floats. */
    covariance: Float32Array | number[];
    /** Linear RGB, 3 floats. */
    color: Float32Array | number[];
    /** Opacity in 0~1. */
    opacity: number;
}

/**
 * @en Loaded gaussian splat dataset ready to be uploaded to the GPU.
 * @zh 已加载、可直接上传到 GPU 的高斯泼溅数据集。
 */
export class GaussianSplatData {
    public count = 0;
    /** xyz packed, 3 floats per splat. */
    public positions!: Float32Array;
    /** Upper triangle covariance packed, 6 floats per splat: xx, xy, xz, yy, yz, zz. */
    public covariances!: Float32Array;
    /** Linear RGB packed, 3 floats per splat. */
    public colors!: Float32Array;
    /** Opacity packed, 1 float per splat. */
    public opacities!: Float32Array;

    /**
     * @en Create splat data from raw arrays.
     * @zh 从原始数组创建高斯数据。
     */
    public static create (count: number): GaussianSplatData {
        const data = new GaussianSplatData();
        data.count = count;
        data.positions = new Float32Array(count * 3);
        data.covariances = new Float32Array(count * 6);
        data.colors = new Float32Array(count * 3);
        data.opacities = new Float32Array(count);
        return data;
    }

    /**
     * @en Create a copy containing only a subset of splats.
     * @zh 创建一个只包含子集高斯的副本。
     */
    public cloneSubset (indices: Uint32Array | number[]): GaussianSplatData {
        const count = indices.length;
        const out = GaussianSplatData.create(count);
        for (let i = 0; i < count; i++) {
            const src = indices[i] * 3;
            const dst = i * 3;
            out.positions[dst] = this.positions[src];
            out.positions[dst + 1] = this.positions[src + 1];
            out.positions[dst + 2] = this.positions[src + 2];
            out.colors[dst] = this.colors[src];
            out.colors[dst + 1] = this.colors[src + 1];
            out.colors[dst + 2] = this.colors[src + 2];
            out.opacities[i] = this.opacities[indices[i]];
            const sc = indices[i] * 6; // covariance has 6 floats (upper triangle) per splat
            const dc = i * 6;
            for (let k = 0; k < 6; k++) {
                out.covariances[dc + k] = this.covariances[sc + k];
            }
        }
        return out;
    }

    public destroy (): void {
        this.count = 0;
        this.positions = null!;
        this.covariances = null!;
        this.colors = null!;
        this.opacities = null!;
    }
}

/**
 * @en Options for procedural demo data generation.
 * @zh 程序化演示数据生成的选项。
 */
export interface ProceduralSplatOptions {
    /** Number of splats to generate. */
    count?: number;
    /** Splat radius in world units. */
    radius?: number;
}
