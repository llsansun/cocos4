import { spawn } from 'node:child_process';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = dirname(fileURLToPath(import.meta.url));
const [artifactPath, runPath] = process.argv.slice(2);
if (!artifactPath || !runPath) throw new Error('Usage: node run.mjs <built UI World Web root> <new run directory>');

const cli = resolve(process.env.COCOS_CLI_ROOT ?? join(fixture, '../../../../../cocos-cli'));
const run = resolve(runPath);
const project = join(run, 'project');
const configPath = join(run, 'project.config.json');
const mailbox = join(run, 'mailbox');
await mkdir(run, { mode: 0o700 });
await cp(join(fixture, 'project'), project, { recursive: true });
await mkdir(mailbox, { mode: 0o700 });
await writeFile(configPath, JSON.stringify({
    schemaVersion: 1,
    webRoot: 'web-build',
    entry: 'index.html',
    sourceFiles: ['build.mjs', 'index.html', 'fixture.mjs'],
    editableFiles: ['fixture.mjs'],
    build: { command: process.execPath, args: [join(project, 'build.mjs'), resolve(artifactPath)] },
}, null, 2) + '\n');
console.log(`Agent mailbox: ${mailbox}`);
const runner = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'playtest',
    '--project', project, '--playtest-config', configPath, '--effect', join(fixture, 'settlement.effect.json'),
    '--output', join(run, 'evidence'), '--iterate', '--max-rounds', '3', '--repair-context', 'focused', '--mailbox', mailbox,
], { cwd: cli, stdio: 'inherit', env: { ...process.env, PREVIEW_SOFTWARE_GPU: process.env.PREVIEW_SOFTWARE_GPU ?? '1' } });
process.exitCode = await new Promise((done, fail) => {
    runner.once('error', fail);
    runner.once('close', (code, signal) => signal ? fail(new Error(`Playtest ended with ${signal}`)) : done(code ?? 1));
});
