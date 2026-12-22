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
 * @en Sorts gaussian splat indices by distance to the camera, back to front.
 * @zh 按到相机的距离对高斯泼溅索引进行排序（从后往前）。
 *
 * The returned order can be fed into the renderer as a permutation, so the renderer
 * never has to re-upload the gaussian attributes.
 */
export class GaussianSplatSorter {
    private _order: Uint32Array = new Uint32Array(0);
    private _distances: Float32Array = new Float32Array(0);
    private _valid = false;

    public get order (): Uint32Array {
        return this._order;
    }

    public get valid (): boolean {
        return this._valid;
    }

    public invalidate (): void {
        this._valid = false;
    }

    /**
     * @en Sort splat indices by distance from camera position, farthest first.
     * @zh 按距离相机位置从远到近排序高斯索引。
     * @param positions World-space positions, 3 floats per splat
     * @param count Splat count
     * @param camX Camera X
     * @param camY Camera Y
     * @param camZ Camera Z
     */
    public sort (positions: Float32Array, count: number, camX: number, camY: number, camZ: number): Uint32Array {
        if (this._order.length !== count) {
            this._order = new Uint32Array(count);
            this._distances = new Float32Array(count);
        }
        const order = this._order;
        const dist = this._distances;
        for (let i = 0; i < count; i++) {
            order[i] = i;
            const dx = positions[i * 3] - camX;
            const dy = positions[i * 3 + 1] - camY;
            const dz = positions[i * 3 + 2] - camZ;
            dist[i] = dx * dx + dy * dy + dz * dz;
        }
        // Sort a typed array of uints in place (TypedArray.prototype.sort is native on web).
        // Equal distances fall back to the splat index so the order is deterministic.
        order.sort((a: number, b: number): number => {
            const diff = dist[b] - dist[a];
            return diff !== 0 ? diff : a - b;
        });
        this._valid = true;
        return order;
    }
}
