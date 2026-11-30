import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const [assetDir] = process.argv.slice(2);
const runtime = process.env.COCOS_PLAYTEST_RUNTIME;
const buildId = process.env.COCOS_PLAYTEST_BUILD_ID;
if (!assetDir || !runtime || !buildId) throw new Error('Cocos engine artifacts and playtest build identity are required');

const project = process.cwd();
const output = join(project, 'web-build');
const manifest = JSON.parse(await readFile(join(assetDir, 'build.json'), 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
for (const asset of ['effects.json', 'engine/cc.js']) {
    const file = join(assetDir, asset);
    if (sha256(await readFile(file)) !== manifest.files[asset]) throw new Error(`Engine artifact changed since the Cocos build: ${asset}`);
}
await mkdir(join(output, 'engine'), { recursive: true });
await Promise.all([
    ...['index.html', 'fixture.mjs'].map((file) => copyFile(join(project, file), join(output, file))),
    ...['effects.json', 'engine/cc.js'].map((file) => copyFile(join(assetDir, file), join(output, file))),
    copyFile(runtime, join(output, 'runtime.mjs')),
    ...['pixel-trace.mjs', 'rhi-trace.mjs', 'region-evidence.mjs'].map((file) => copyFile(join(dirname(runtime), file), join(output, file))),
]);
await writeFile(join(output, 'build.json'), JSON.stringify({
    buildId, engineSha256: manifest.files['engine/cc.js'], effectSha256: manifest.files['effects.json'],
}) + '\n');
