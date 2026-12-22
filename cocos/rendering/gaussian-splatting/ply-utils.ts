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

import { GaussianSplatData, ProceduralSplatOptions } from './types';
import { warn } from '../../core/platform/debug';

const SH_C0 = 0.28209479177387814;

const PLY_TYPE_SIZE: Record<string, number> = {
    char: 1, int8: 1, uint8: 1, uchar: 1,
    short: 2, int16: 2, ushort: 2, uint16: 2,
    int: 4, int32: 4, uint: 4, uint32: 4,
    float: 4, float32: 4,
    double: 8, float64: 8,
};

interface PlyProperty {
    name: string;
    type: string;
    size: number;
    offset: number;
}

interface PlyFormat {
    vertexCount: number;
    properties: PlyProperty[];
    stride: number;
    binary: boolean;
    dataStart: number;
}

function _parseHeader (buffer: ArrayBuffer): PlyFormat | null {
    const maxHeader = Math.min(buffer.byteLength, 64 * 1024);
    const headerBytes = new Uint8Array(buffer, 0, maxHeader);
    let text = '';
    for (let i = 0; i < headerBytes.length; i++) {
        text += String.fromCharCode(headerBytes[i]);
    }
    const endMarker = text.indexOf('end_header');
    if (endMarker < 0) {
        return null;
    }
    const dataStart = text.indexOf('\n', endMarker);
    const lines = text.slice(0, endMarker).split(/\r?\n/);

    let vertexCount = 0;
    const properties: PlyProperty[] = [];
    let inVertex = false;
    let stride = 0;
    let binary = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('comment') || line.startsWith('obj_info')) continue;
        const parts = line.split(/\s+/);
        if (parts[0] === 'format') {
            binary = parts[1] === 'binary_little_endian' || parts[1] === 'binary_big_endian';
        } else if (parts[0] === 'element') {
            inVertex = parts[1] === 'vertex';
            if (inVertex) {
                vertexCount = parseInt(parts[2], 10) || 0;
            }
        } else if (parts[0] === 'property' && inVertex) {
            if (parts[1] === 'list') {
                continue; // vertex lists are not expected in splat PLY
            }
            const type = parts[1];
            const name = parts[2];
            const size = PLY_TYPE_SIZE[type] || 4;
            properties.push({ name, type, size, offset: stride });
            stride += size;
        }
    }

    return {
        vertexCount,
        properties,
        stride,
        binary,
        // +1 to skip the '\n' after 'end_header'
        dataStart: dataStart + 1,
    };
}

function _readScalar (view: DataView, offset: number, type: string): number {
    switch (type) {
    case 'char': case 'int8': return view.getInt8(offset);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'short': case 'int16': return view.getInt16(offset, true);
    case 'ushort': case 'uint16': return view.getUint16(offset, true);
    case 'int': case 'int32': return view.getInt32(offset, true);
    case 'uint': case 'uint32': return view.getUint32(offset, true);
    case 'double': case 'float64': return view.getFloat64(offset, true);
    case 'float': case 'float32': default: return view.getFloat32(offset, true);
    }
}

/**
 * @en Parse a 3DGS PLY buffer (binary_little_endian or ascii, scalar vertex properties only).
 * @zh 解析 3DGS 的 PLY 数据（支持小端二进制或 ASCII，顶点属性须为标量）。
 *
 * Supports both the standard 3DGS layout (x/y/z, f_dc_*, f_rest_*, opacity, scale_*, rot_0..3)
 * and a simple layout (x/y/z, red/green/blue, opacity, and optional scale/rotation).
 */
export function parseGaussianSplatPly (buffer: ArrayBuffer): GaussianSplatData | null {
    const fmt = _parseHeader(buffer);
    if (!fmt || fmt.vertexCount <= 0 || fmt.properties.length === 0 || !fmt.binary) {
        warn('[GaussianSplat] Unsupported PLY format: only binary little-endian scalar vertex properties are supported.');
        return null;
    }

    const propMap: Record<string, PlyProperty> = {};
    for (let i = 0; i < fmt.properties.length; i++) {
        propMap[fmt.properties[i].name] = fmt.properties[i];
    }

    const has = (name: string): boolean => !!propMap[name];
    const isSplatPly = has('f_dc_0') || has('scale_0') || has('rot_0');

    const data = GaussianSplatData.create(fmt.vertexCount);
    const view = new DataView(buffer);
    const base = fmt.dataStart;

    // NOTE: the per-vertex body is a standalone function rather than an inline loop with closures.
    // Some build pipelines (Babel _loop transform) fail to declare the loop index when a for-loop body
    // captures loop-local closures, which produced an undefined variable at runtime.
    const parseVertex = (i: number): void => {
        const row = base + i * fmt.stride;
        const value = (name: string, fallback = 0): number => {
            const p = propMap[name];
            return p ? _readScalar(view, row + p.offset, p.type) : fallback;
        };

        data.positions[i * 3] = value('x');
        data.positions[i * 3 + 1] = value('y');
        data.positions[i * 3 + 2] = value('z');

        if (isSplatPly) {
            // color: SH DC term (f_dc_0..2) -> linear rgb
            const f0 = value('f_dc_0');
            const f1 = value('f_dc_1');
            const f2 = value('f_dc_2');
            data.colors[i * 3] = Math.max(0, Math.min(1, SH_C0 * f0 + 0.5));
            data.colors[i * 3 + 1] = Math.max(0, Math.min(1, SH_C0 * f1 + 0.5));
            data.colors[i * 3 + 2] = Math.max(0, Math.min(1, SH_C0 * f2 + 0.5));

            // opacity: sigmoid(logit)
            data.opacities[i] = 1.0 / (1.0 + Math.exp(-value('opacity')));

            // covariance from scale + rotation quaternion: M = R * S, Sigma = M * M^T
            const sx = Math.exp(value('scale_0'));
            const sy = Math.exp(value('scale_1'));
            const sz = Math.exp(value('scale_2'));
            let qw = value('rot_0', 1);
            let qx = value('rot_1', 0);
            let qy = value('rot_2', 0);
            let qz = value('rot_3', 0);
            const qn = Math.hypot(qw, qx, qy, qz) || 1;
            qw /= qn; qx /= qn; qy /= qn; qz /= qn;
            const r00 = 1 - 2 * (qy * qy + qz * qz);
            const r10 = 2 * (qx * qy + qw * qz);
            const r20 = 2 * (qx * qz - qw * qy);
            const r01 = 2 * (qx * qy - qw * qz);
            const r11 = 1 - 2 * (qx * qx + qz * qz);
            const r21 = 2 * (qy * qz + qw * qx);
            const r02 = 2 * (qx * qz + qw * qy);
            const r12 = 2 * (qy * qz - qw * qx);
            const r22 = 1 - 2 * (qx * qx + qy * qy);
            const m00 = r00 * sx; const m10 = r10 * sx; const m20 = r20 * sx;
            const m01 = r01 * sy; const m11 = r11 * sy; const m21 = r21 * sy;
            const m02 = r02 * sz; const m12 = r12 * sz; const m22 = r22 * sz;
            const c = i * 6;
            data.covariances[c + 0] = m00 * m00 + m01 * m01 + m02 * m02; // xx
            data.covariances[c + 1] = m00 * m10 + m01 * m11 + m02 * m12; // xy
            data.covariances[c + 2] = m00 * m20 + m01 * m21 + m02 * m22; // xz
            data.covariances[c + 3] = m10 * m10 + m11 * m11 + m12 * m12; // yy
            data.covariances[c + 4] = m10 * m20 + m11 * m21 + m12 * m22; // yz
            data.covariances[c + 5] = m20 * m20 + m21 * m21 + m22 * m22; // zz
        } else {
            // plain point-cloud layout
            data.colors[i * 3] = Math.max(0, Math.min(1, value('red', 255) / 255));
            data.colors[i * 3 + 1] = Math.max(0, Math.min(1, value('green', 255) / 255));
            data.colors[i * 3 + 2] = Math.max(0, Math.min(1, value('blue', 255) / 255));
            data.opacities[i] = Math.max(0, Math.min(1, value('opacity', 255) / 255));
            const s = value('scale', 0.02);
            const c = i * 6;
            data.covariances[c + 0] = s * s;
            data.covariances[c + 1] = 0;
            data.covariances[c + 2] = 0;
            data.covariances[c + 3] = s * s;
            data.covariances[c + 4] = 0;
            data.covariances[c + 5] = s * s;
        }
    };
    for (let i = 0; i < fmt.vertexCount; i++) {
        parseVertex(i);
    }

    return data;
}

/* ------------------------------ procedural fallback ------------------------------ */

function _mulberry32 (seed: number): () => number {
    let a = seed >>> 0;
    return (): number => {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * @en Generate a procedural cube of gaussian splats, useful for demos and unit tests.
 * @zh 生成一个由高斯泼溅组成的程序化立方体，用于演示与单元测试。
 */
export function createProceduralGaussianSplats (options: ProceduralSplatOptions = {}): GaussianSplatData {
    const count = options.count ?? 512;
    const radius = options.radius ?? 0.5;
    const rnd = _mulberry32(20260101);
    const data = GaussianSplatData.create(count);

    for (let i = 0; i < count; i++) {
        // random point on a sphere shell with a little thickness, colored by direction
        const u = rnd() * 2 - 1;
        const theta = rnd() * Math.PI * 2;
        const r = Math.cbrt(rnd()) * radius;
        const sr = Math.sqrt(1 - u * u);
        const x = r * sr * Math.cos(theta);
        const y = r * u;
        const z = r * sr * Math.sin(theta);
        data.positions[i * 3] = x;
        data.positions[i * 3 + 1] = y;
        data.positions[i * 3 + 2] = z;

        const nx = x / (r || 1);
        const ny = y / (r || 1);
        const nz = z / (r || 1);
        data.colors[i * 3] = nx * 0.5 + 0.5;
        data.colors[i * 3 + 1] = ny * 0.5 + 0.5;
        data.colors[i * 3 + 2] = nz * 0.5 + 0.5;
        data.opacities[i] = 0.6 + rnd() * 0.35;

        const scale = (0.02 + rnd() * 0.02) * radius;
        const c = i * 6;
        data.covariances[c + 0] = scale * scale;
        data.covariances[c + 1] = 0;
        data.covariances[c + 2] = 0;
        data.covariances[c + 3] = scale * scale;
        data.covariances[c + 4] = 0;
        data.covariances[c + 5] = scale * scale;
    }
    return data;
}
