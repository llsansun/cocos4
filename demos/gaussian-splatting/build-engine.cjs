/* eslint-disable @typescript-eslint/no-var-requires */
/**
 * Builds the Cocos4 engine (with the 3DGS module) as an ESM bundle for the browser demo.
 * Usage: node demos/gaussian-splatting/build-engine.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildEngine } = require('@cocos/ccbuild');

const engine = path.resolve(__dirname, '../..');
const output = path.join(__dirname, 'dist', 'engine');

async function build() {
    const scriptOptions = { cwd: engine, stdio: 'inherit' };
    if (!fs.existsSync(path.join(engine, 'pal'))) {
        execFileSync(process.execPath, ['scripts/spread-pal.cjs'], scriptOptions);
    }
    execFileSync(process.execPath, ['scripts/build-debug-infos.js'], scriptOptions);

    await buildEngine({
        engine,
        out: output,
        mode: 'BUILD',
        platform: 'HTML5',
        moduleFormat: 'esm',
        features: ['base', '3d', 'primitive', 'legacy-pipeline', 'gfx-webgl2'],
        mangleProperties: false,
        compress: false,
    });
    console.log(`Cocos 3DGS demo engine ready at ${path.relative(engine, output)}`);
}

build().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
