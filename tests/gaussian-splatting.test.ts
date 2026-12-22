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

import { GaussianSplatData } from '../cocos/rendering/gaussian-splatting/types';
import { GaussianSplatSorter } from '../cocos/rendering/gaussian-splatting/gaussian-splat-sort';
import { createProceduralGaussianSplats, parseGaussianSplatPly } from '../cocos/rendering/gaussian-splatting/ply-utils';

/** ASCII-only string -> Uint8Array (jest 环境没有全局 TextEncoder). */
function encodeAscii (text: string): Uint8Array {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
        out[i] = text.charCodeAt(i) & 0xff;
    }
    return out;
}

/**
 * Build a binary little-endian 3DGS PLY buffer.
 * @param splats each item: [x, y, z, f_dc_0, f_dc_1, f_dc_2, opacity, scale_0, scale_1, scale_2, rot_0, rot_1, rot_2, rot_3]
 */
function buildSplatPly (splats: number[][]): ArrayBuffer {
    let header = [
        'ply',
        'format binary_little_endian 1.0',
        'element vertex ' + splats.length,
        'property float x',
        'property float y',
        'property float z',
        'property float f_dc_0',
        'property float f_dc_1',
        'property float f_dc_2',
        'property float opacity',
        'property float scale_0',
        'property float scale_1',
        'property float scale_2',
        'property float rot_0',
        'property float rot_1',
        'property float rot_2',
        'property float rot_3',
        'end_header',
        '',
    ].join('\n');
    // pad the last header line with trailing spaces (before its newline) so the byte right
    // after the newline is 4-byte aligned; the parser locates dataStart at that newline.
    while ((header.length % 4) !== 0) {
        header = header.slice(0, -1) + ' ' + header.slice(-1);
    }
    const headerBytes = encodeAscii(header);
    const stride = 14 * 4;
    const buffer = new ArrayBuffer(headerBytes.length + splats.length * stride);
    new Uint8Array(buffer).set(headerBytes);
    const view = new Float32Array(buffer, headerBytes.length, splats.length * 14);
    for (let i = 0; i < splats.length; i++) {
        for (let k = 0; k < 14; k++) {
            view[i * 14 + k] = splats[i][k];
        }
    }
    return buffer;
}

describe('Gaussian splatting data', () => {
    test('procedural splat generation', () => {
        const data = createProceduralGaussianSplats({ count: 64, radius: 2 });
        expect(data.count).toBe(64);
        expect(data.positions.length).toBe(64 * 3);
        expect(data.covariances.length).toBe(64 * 6);
        expect(data.colors.length).toBe(64 * 3);
        expect(data.opacities.length).toBe(64);
        for (let i = 0; i < data.count; i++) {
            const px = data.positions[i * 3];
            const py = data.positions[i * 3 + 1];
            const pz = data.positions[i * 3 + 2];
            expect(Math.sqrt(px * px + py * py + pz * pz)).toBeLessThanOrEqual(2 + 1e-5);
            expect(data.opacities[i]).toBeGreaterThan(0);
            expect(data.opacities[i]).toBeLessThanOrEqual(1);
            // covariance should be diagonal positive (isotropic)
            expect(data.covariances[i * 6]).toBeGreaterThan(0);
            expect(data.covariances[i * 6 + 3]).toBeGreaterThan(0);
            expect(data.covariances[i * 6 + 5]).toBeGreaterThan(0);
        }
    });

    test('parse binary 3dgs ply', () => {
        // SH DC = 0.5 -> linear ~ 0.6411; identity rotation, scale 0.01 -> covariance 1e-4
        const ply = buildSplatPly([
            [1, 2, 3, 0.5, 0.5, 0.5, 0.0, Math.log(0.01), Math.log(0.01), Math.log(0.01), 1, 0, 0, 0],
            [-1, -2, -3, 0, 0, 0, 10, Math.log(0.05), Math.log(0.05), Math.log(0.05), 1, 0, 0, 0],
        ]);
        const parsed = parseGaussianSplatPly(ply);
        expect(parsed).not.toBeNull();
        const data = parsed!;
        expect(data.count).toBe(2);
        expect(data.positions[0]).toBe(1);
        expect(data.positions[1]).toBe(2);
        expect(data.positions[2]).toBe(3);
        expect(data.positions[3]).toBe(-1);
        // sigmoid(0) = 0.5
        expect(data.opacities[0]).toBeCloseTo(0.5, 5);
        // sigmoid(10) ~ 0.99995
        expect(data.opacities[1]).toBeCloseTo(1, 4);
        // SH DC 0.5 -> 0.28209 * 0.5 + 0.5 = 0.64105
        expect(data.colors[0]).toBeCloseTo(0.64105, 4);
        // scale 0.01 isotropic -> 0.0001 covariance
        expect(data.covariances[0]).toBeCloseTo(0.0001, 8);
        expect(data.covariances[3]).toBeCloseTo(0.0001, 8);
        expect(data.covariances[5]).toBeCloseTo(0.0001, 8);
        expect(data.covariances[1]).toBeCloseTo(0, 8);
    });

    test('parse rejects unsupported ascii ply', () => {
        const ascii = 'ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nend_header\n0\n';
        const buffer = encodeAscii(ascii).buffer;
        expect(parseGaussianSplatPly(buffer)).toBeNull();
    });

    test('sort back to front by camera distance', () => {
        const data = GaussianSplatData.create(4);
        // distance from origin: 3, 1, 2, 1.5 (all on +z axis)
        data.positions.set([0, 0, 3, 0, 0, 1, 0, 0, 2, 0, 0, 1.5], 0);
        const sorter = new GaussianSplatSorter();
        const order = sorter.sort(data.positions, 4, 0, 0, 0);
        expect(Array.from(order)).toEqual([0, 2, 3, 1]); // farthest first, nearest last
        expect(sorter.valid).toBe(true);
    });

    test('clone subset copies attributes', () => {
        const data = createProceduralGaussianSplats({ count: 8 });
        const sub = data.cloneSubset([1, 3, 5]);
        expect(sub.count).toBe(3);
        expect(sub.positions[0]).toBe(data.positions[3]);
        expect(sub.positions[1]).toBe(data.positions[4]);
        // sub splat 1 is source splat 3, covariance has 6 floats per splat
        expect(sub.covariances[1 * 6 + 5]).toBe(data.covariances[3 * 6 + 5]);
        expect(sub.opacities[2]).toBe(data.opacities[5]);
    });
});
