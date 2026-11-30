import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const engineRoot = resolve(here, '../..');
const [outputArg] = process.argv.slice(2);
if (!outputArg) throw new Error('Usage: node prepare.mjs <scratch web root>');
const output = resolve(outputArg);
mkdirSync(output, { recursive: true });
const require = createRequire(join(engineRoot, 'package.json'));
const { buildEngine } = require('@cocos/ccbuild');

// The bare test page has no Creator bundle. Use the repository's test Effect
// definitions, with this engine's UBO declarations and WebGL2 syntax.
const loadFixture = (name) => import(`data:text/javascript;base64,${readFileSync(join(engineRoot, `tests/fixtures/${name}.ts`)).toString('base64')}`);
const [{ effects: fixtureEffects }, { glsl4 }] = await Promise.all([loadFixture('builtin-effects'), loadFixture('builtin-glsl4')]);
const block = /uniform (CCGlobal|CCCamera|CCLocal)\s*\{[^}]+\};/g;
const uniformBlocks = new Map();
for (const name of ['cc-global', 'cc-local']) {
    const chunk = readFileSync(join(engineRoot, `editor/assets/chunks/builtin/uniforms/${name}.chunk`), 'utf8');
    for (const [declaration, id] of chunk.matchAll(block)) uniformBlocks.set(id, declaration);
}
function toWebGL2(source) {
    return source.replace(block, (_, id) => {
        const declaration = uniformBlocks.get(id);
        if (!declaration) throw new Error(`No current declaration for ${id}`);
        return declaration;
    }).replace(/layout\s*\([^)]*\)\s*/g, '').replace(/(\d+\.\d+)f\b/g, '$1');
}
const effects = fixtureEffects.flatMap((effect, i) => {
    if (!['builtin-graphics', 'builtin-sprite'].includes(effect.name)) return [];
    return [{ ...effect, shaders: effect.shaders.map((shader, j) => {
        const source = glsl4[i][j];
        return { ...shader, glsl3: { vert: toWebGL2(source.vert), frag: toWebGL2(source.frag) } };
    }) }];
});
const { exports } = await buildEngine({
    engine: engineRoot,
    out: join(output, 'engine'),
    moduleFormat: 'esm',
    mode: 'BUILD',
    platform: 'HTML5',
    targets: { chrome: '120' },
    features: ['base', 'gfx-webgl2', '2d', 'ui', 'graphics', 'legacy-pipeline'],
    compress: false,
    sourceMap: false,
});
if (exports.cc !== 'cc.js') throw new Error(`Unexpected engine entry: ${exports.cc}`);

const fixtureFiles = ['index.html', 'fixture.mjs', 'probe.mjs'];
for (const file of fixtureFiles) cpSync(join(here, file), join(output, file));
writeFileSync(join(output, 'effects.json'), JSON.stringify(effects));
const git = (args) => execFileSync('git', ['-C', engineRoot, ...args], { encoding: 'utf8' }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(join(output, file))).digest('hex');
writeFileSync(join(output, 'build.json'), JSON.stringify({
    engineCommit: git(['rev-parse', 'HEAD']),
    enginePackageVersion: JSON.parse(readFileSync(join(engineRoot, 'package.json'), 'utf8')).version,
    trackedEngineSourcesModified: Boolean(git(['status', '--short', '--', 'cocos', 'exports', 'cc.config.json', 'editor/assets/effects', 'editor/assets/chunks'])),
    ccbuild: JSON.parse(readFileSync(join(engineRoot, 'node_modules/@cocos/ccbuild/package.json'), 'utf8')).version,
    files: Object.fromEntries(['engine/cc.js', 'effects.json', ...fixtureFiles].map((file) => [file, sha256(file)])),
}, null, 2));
