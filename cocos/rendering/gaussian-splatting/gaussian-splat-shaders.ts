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
 * @en GLSL 300 es shader sources for the gaussian splatting renderer.
 * @zh 高斯泼溅渲染器的 GLSL 300 es 着色器源码。
 *
 * Every splat is drawn as one instanced quad (4 vertices / 2 triangles). The vertex shader:
 * 1. reads the i-th splat coordinate from the order texture (depth sorted permutation),
 * 2. samples the world position/covariance/color/opacity textures,
 * 3. projects the 3D covariance into screen space using the EWA splatting Jacobian,
 * 4. expands the quad to the projected gaussian extent (eigen-decomposition of the 2D covariance).
 * The fragment shader evaluates the gaussian falloff and outputs premultiplied alpha.
 *
 * Global camera state is bound through the built-in CCGlobal/CCCamera UBOs (set 0);
 * the splat attributes are bound as textures (set 1), splat transform/params as a uniform block (set 2).
 * The sources are compiled with the lower-level GFX API, so the layout declarations below must match
 * the descriptor set layouts created in gaussian-splat-renderer.ts.
 */

/** Fragment shader: evaluates the gaussian falloff and premultiplies color by alpha. */
export const GAUSSIAN_SPLAT_FS = `#version 300 es
precision highp float;
precision highp int;

in vec4 v_color;
in vec2 v_local; // quad-local coordinate in [-1, 1]
in float v_alpha;
in float v_fade;

layout(location = 0) out vec4 fragColor;

void main () {
    // gaussian falloff in quad-local space: the quad spans +/- sigma, so local = 1 at the 1-sigma radius
    float r2 = dot(v_local, v_local);
    float weight = exp(-2.0 * r2);
    float alpha = clamp(v_alpha * weight * v_fade, 0.0, 1.0);
    if (alpha < 0.002) {
        discard;
    }
    // premultiplied alpha output: src * alpha + dst * (1 - alpha)
    fragColor = vec4(v_color.rgb * alpha, alpha);
}
`;

/** Global UBO declarations shared by the vertex shader. */
export const GAUSSIAN_SPLAT_VS_GLOBALS = `
precision highp float;
precision highp int;

layout(std140, set = 0, binding = 0) uniform CCGlobal {
    highp vec4 cc_time;
    mediump vec4 cc_screenSize; // xy: screen size in pixels, zw: inverse screen size
    mediump vec4 cc_nativeSize;
    mediump vec4 cc_probeInfo;
    mediump vec4 cc_debug_view_mode;
};

layout(std140, set = 0, binding = 1) uniform CCCamera {
    highp mat4 cc_matView;
    highp mat4 cc_matViewInv;
    highp mat4 cc_matProj;
    highp mat4 cc_matProjInv;
    highp mat4 cc_matViewProj;
    highp mat4 cc_matViewProjInv;
    highp vec4 cc_cameraPos;
    mediump vec4 cc_surfaceTransform;
    mediump vec4 cc_screenScale;
    mediump vec4 cc_exposure;
    mediump vec4 cc_mainLitDir;
    mediump vec4 cc_mainLitColor;
    mediump vec4 cc_ambientSky;
    mediump vec4 cc_ambientGround;
    mediump vec4 cc_fogColor;
    mediump vec4 cc_fogBase;
    mediump vec4 cc_fogAdd;
    mediump vec4 cc_nearFar;
    mediump vec4 cc_viewPort;
};

layout(std140, set = 2, binding = 0) uniform SplatUBO {
    mat4 gs_modelWorld; // object to world transform (also used to place the splat set)
    vec4 gs_params;     // x: filter scale, y: max sigma (px), z: opacity scale, w: unused
};
`;

/** Vertex shader: EWA covariance projection and instanced quad expansion. */
export const GAUSSIAN_SPLAT_VS = `#version 300 es
${GAUSSIAN_SPLAT_VS_GLOBALS}

layout(set = 1, binding = 0) uniform highp sampler2D gs_positionsTexture;
layout(set = 1, binding = 1) uniform highp sampler2D gs_covariancesTexture;
layout(set = 1, binding = 2) uniform highp sampler2D gs_colorsTexture;
layout(set = 1, binding = 3) uniform highp sampler2D gs_orderTexture;

layout(location = 0) in vec3 a_position; // quad corner (-1..1, z = 0)
layout(location = 1) in vec2 a_local;    // quad local coordinate (-1..1)
layout(location = 2) in vec2 a_texcoord; // quad uv (0..1)

out vec4 v_color;
out vec2 v_local;
out float v_alpha;
out float v_fade;

vec4 readTexel (sampler2D tex, ivec2 texel) {
    return texelFetch(tex, texel, 0);
}

void main () {
    int splatIndex = gl_InstanceID;

    // order texture: texel (splatIndex % w, splatIndex / w) holds the source texel coord of the splat to draw
    ivec2 orderSize = textureSize(gs_orderTexture, 0);
    ivec2 orderTexel = ivec2(splatIndex % orderSize.x, splatIndex / orderSize.x);
    vec4 order = readTexel(gs_orderTexture, orderTexel);
    // order.x/y: source texel coordinate of the splat to draw, order.z: 1 = visible
    if (order.z < 0.5) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_color = vec4(0.0);
        v_local = vec2(2.0);
        v_alpha = 0.0;
        v_fade = 0.0;
        return;
    }
    ivec2 splatTexel = ivec2(order.x + 0.5, order.y + 0.5);

    vec4 pos = readTexel(gs_positionsTexture, splatTexel);
    vec3 worldPos = (gs_modelWorld * vec4(pos.xyz, 1.0)).xyz;

    vec4 covA = readTexel(gs_covariancesTexture, splatTexel);
    vec4 covB = readTexel(gs_covariancesTexture, splatTexel + ivec2(1, 0));
    vec3 color = readTexel(gs_colorsTexture, splatTexel).rgb;

    mat3 worldCov = mat3(
        covA.x, covA.y, covA.z,
        covA.y, covA.w, covB.x,
        covA.z, covB.x, covB.y
    );

    vec4 viewPos = cc_matView * vec4(worldPos, 1.0);
    if (viewPos.z > -0.01) {
        // behind the camera: cull
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_color = vec4(0.0);
        v_local = vec2(2.0);
        v_alpha = 0.0;
        v_fade = 0.0;
        return;
    }

    // EWA splatting: J = d(ndc)/d(viewPos) (ndc units: [-1, 1]), cov2D = J * R * Sigma * R^T * J^T
    float fx = cc_matProj[0][0];
    float fy = cc_matProj[1][1];
    float tX = -fx * viewPos.x / (viewPos.z * viewPos.z);
    float tY = -fy * viewPos.y / (viewPos.z * viewPos.z);
    mat3 jacobian = mat3(
        fx / viewPos.z, 0.0, tX,
        0.0, fy / viewPos.z, tY,
        0.0, 0.0, 0.0
    );
    mat3 viewCov = mat3(cc_matView) * worldCov * mat3(cc_matViewInv);
    mat3 cov2D = jacobian * viewCov * transpose(jacobian);

    // covariance is in ndc^2 units: convert to pixel^2 by multiplying with (screenSize/2)^2
    vec2 pixelScale = 0.5 * cc_screenSize.xy;
    float a = cov2D[0][0] * pixelScale.x * pixelScale.x + 0.3 * gs_params.x;
    float b = cov2D[0][1] * pixelScale.x * pixelScale.y;
    float c = cov2D[1][1] * pixelScale.y * pixelScale.y + 0.3 * gs_params.x;

    // symmetric 2x2 eigen decomposition: eigenvalues = sigma^2 in pixels
    float mid = 0.5 * (a + c);
    float diff = 0.5 * (a - c);
    float radius = sqrt(max(1e-10, diff * diff + b * b));
    float lambda1 = mid + radius;
    float lambda2 = mid - radius;

    float maxSigma = gs_params.y;
    float sigma1 = min(maxSigma, sqrt(max(0.0, lambda1)));
    float sigma2 = min(maxSigma, sqrt(max(0.0, lambda2)));

    // eigen vector of lambda1
    vec2 eigenVec = (abs(b) > 1e-10)
        ? normalize(vec2(b, lambda1 - a))
        : ((a >= c) ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    vec2 eigenVec2 = vec2(-eigenVec.y, eigenVec.x);

    // quad corner offset in pixels -> convert to ndc = 2 * pixel / screenSize
    vec2 ndcPerPixel = 2.0 / cc_screenSize.xy;
    vec2 offset = eigenVec * (a_position.x * sigma1) + eigenVec2 * (a_position.y * sigma2);

    vec4 clip = cc_matProj * viewPos;
    clip.xy += offset * ndcPerPixel * clip.w;
    gl_Position = clip;

    // fade out splats that are clamped to the max sigma and very near splats to avoid popping
    float largest = sqrt(max(0.0, lambda1));
    float fade = 1.0;
    if (largest > maxSigma) {
        fade = maxSigma / largest;
    }
    fade *= clamp(-viewPos.z / 0.2, 0.0, 1.0);

    v_color = color;
    v_alpha = clamp(pos.w * gs_params.z, 0.0, 1.0);
    v_local = a_local;
    v_fade = fade;
}
`;
