import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { copyFile, cp, mkdir, readdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(import.meta.url);
const exec = promisify(execFile);
const hash = (data) => createHash('sha256').update(data).digest('hex');
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const directories = ['cocos', 'editor', 'exports', 'external', 'extensions', 'pal', 'vendor', 'tests', 'scripts', '@types', 'platforms', 'templates'];
const rootFiles = ['package.json', 'package-lock.json', 'cc.config.json', 'cc.config.schema.json', 'predefine.ts',
    'tsconfig.json', 'typedoc-index.ts', 'DebugInfos.json', 'DebugInfos.d.ts', 'EngineErrorMap.md', 'jest.config.js', 'babel.config.js'];
const fixtures = ['prepare.mjs', 'web/index.html', 'web/fixture.mjs'];
const cliRuntimeFiles = ['runtime.mjs', 'pixel-trace.mjs'];
const excludedDirectories = new Set(['node_modules', '.cache', '.git']);

function requireThat(condition, message) {
    if (!condition) throw new Error(message);
}

async function inventory(root, subpath) {
    const files = [];
    for (const entry of await readdir(join(root, subpath), { withFileTypes: true })) {
        if (excludedDirectories.has(entry.name)) continue;
        const path = join(subpath, entry.name);
        requireThat(!entry.isSymbolicLink(), `Source snapshot contains a symlink: ${path}`);
        if (entry.isDirectory()) files.push(...await inventory(root, path));
        else if (entry.isFile()) files.push(path.split(sep).join('/'));
        else throw new Error(`Unsupported source entry: ${path}`);
    }
    return files;
}

async function digestFiles(root, files) {
    const hashes = {};
    for (const file of files) hashes[file] = hash(await readFile(join(root, file)));
    return hashes;
}

async function sourceInventory(root) {
    const files = [];
    for (const directory of directories) {
        requireThat(await realpath(join(root, directory)) === join(root, directory), `Engine directory is not a local source root: ${directory}`);
        files.push(...await inventory(root, directory));
    }
    for (const file of rootFiles) {
        const full = await realpath(join(root, file)).catch((error) => {
            if (error.code === 'ENOENT') return null;
            throw error;
        });
        if (!full) continue;
        requireThat(full === join(root, file) && (await stat(full)).isFile(), `Engine source is not a regular local file: ${file}`);
        files.push(file);
    }
    return files.sort();
}

function engineSourcePath(file) {
    return typeof file === 'string' && /^cocos\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.ts$/.test(file)
        && !file.split('/').some((part) => part === '.' || part === '..');
}

async function runFixtureBuild(engine, cli, runtimeDir) {
    const sourceBuildId = process.env.COCOS_PLAYTEST_BUILD_ID;
    const runtime = runtimeDir ? join(runtimeDir, 'runtime.mjs') : process.env.COCOS_PLAYTEST_RUNTIME;
    requireThat(/^[a-f0-9]{64}$/.test(sourceBuildId ?? '') && runtime && isAbsolute(runtime), 'Run the fixture build through cocos playtest');
    const web = join(engine, 'repair-web', sourceBuildId);
    const command = await exec(process.execPath, [join(engine, 'repair-fixture/prepare.mjs'), web, runtime], {
        cwd: engine, env: { ...process.env, COCOS_ENGINE_ROOT: engine, COCOS_CLI_ROOT: cli }, timeout: 300000, maxBuffer: 8 * 1024 * 1024,
    });
    const path = join(web, 'build.json');
    if (runtimeDir) await copyFile(join(runtimeDir, 'pixel-trace.mjs'), join(web, 'pixel-trace.mjs'));
    const build = await readJson(path);
    requireThat(build.engine === engine && build.engineSourceFingerprint && build.files?.['engine/cc.js'], 'Fixture build lacks engine provenance');
    requireThat(hash(await readFile(join(web, 'engine/cc.js'))) === build.files['engine/cc.js'], 'Fixture engine bundle changed');
    // Keep each compiled fixture beside its source identity. The stable entry
    // directory receives a copy for the driver's project-local HTTP server.
    const provenance = { ...build, fixtureBuildId: build.buildId, buildId: sourceBuildId,
        ...(runtimeDir && { observationRuntime: await digestFiles(runtimeDir, cliRuntimeFiles) }) };
    await writeFile(path, JSON.stringify(provenance, null, 2) + '\n');
    await cp(web, join(engine, 'repair-current'), { recursive: true, force: true });
    console.log(JSON.stringify({ output: web, buildId: sourceBuildId, engineSourceFingerprint: build.engineSourceFingerprint }));
    if (command.stderr) console.error(command.stderr);
}

async function runRepair(specPath) {
    const spec = await readJson(specPath);
    requireThat(spec.schemaVersion === 1 && typeof spec.engine === 'string' && typeof spec.cliRoot === 'string'
        && typeof spec.output === 'string' && typeof spec.fixture === 'string' && typeof spec.goal === 'string', 'Expected engine repair spec version 1');
    requireThat(Array.isArray(spec.editableFiles) && spec.editableFiles.length > 0 && spec.editableFiles.length <= 20
        && new Set(spec.editableFiles).size === spec.editableFiles.length && spec.editableFiles.every(engineSourcePath),
    'Editable files must be individually listed existing TypeScript sources under cocos/');
    const { step, path, capability, scope } = spec.repairGate ?? {};
    requireThat(typeof step === 'string' && step && typeof path === 'string', 'A frozen step and failing engine assertion are required');
    const engine = await realpath(spec.engine);
    const cli = await realpath(spec.cliRoot);
    const fixture = await realpath(spec.fixture);
    const output = resolve(spec.output);
    requireThat(relative(engine, output).startsWith(`..${sep}`), 'Run the repair outside the original engine checkout');
    const originalHead = (await exec('git', ['-C', engine, 'rev-parse', 'HEAD'])).stdout.trim();
    const roots = await sourceInventory(engine);
    requireThat(spec.editableFiles.every((file) => roots.includes(file)), 'Every editable file must exist in the source snapshot');
    const goal = await readFile(spec.goal);
    const plannedStep = JSON.parse(goal.toString('utf8')).steps?.find((candidate) => candidate.id === step);
    const legacyEnginePath = path.startsWith('render.') || path.startsWith('/render/')
        || (path.startsWith('/scene/byId/') && path.includes('/meshGeometry/'));
    const engineEvidence = capability === undefined ? legacyEnginePath
        : typeof capability === 'string' && capability.length <= 80 && /^cocos(?:\.[a-z][a-z0-9-]*)+@[1-9][0-9]{0,5}$/.test(capability);
    requireThat(plannedStep?.expect?.some((check) => check.path === path && check.capability === capability && check.scope === scope) && engineEvidence,
        'Repair gate must target a Cocos capability or a legacy render or mesh geometry assertion in the frozen goal');
    const workspace = join(output, 'candidate');
    const mailbox = join(output, 'agent-mailbox');
    await mkdir(output, { mode: 0o700 });
    await mkdir(mailbox, { mode: 0o700 });
    await exec('git', ['clone', '--shared', '--no-checkout', '--', engine, workspace]);
    await exec('git', ['-C', workspace, 'read-tree', originalHead]);
    requireThat((await exec('git', ['-C', workspace, 'rev-parse', 'HEAD'])).stdout.trim() === originalHead, 'Engine HEAD moved during snapshot');
    for (const directory of directories) await cp(join(engine, directory), join(workspace, directory), {
        recursive: true, force: false, errorOnExist: true, filter: (path) => !excludedDirectories.has(basename(path)),
    });
    for (const file of rootFiles.filter((file) => roots.includes(file))) await copyFile(join(engine, file), join(workspace, file));
    // Large installed dependencies are shared. Engine source and generated
    // output paths are separate. Child commands and the agent are trusted.
    for (const directory of ['node_modules', 'native']) await symlink(join(engine, directory), join(workspace, directory), 'dir');
    const originalHashes = await digestFiles(engine, roots);
    const copied = await digestFiles(workspace, roots);
    requireThat(JSON.stringify(await sourceInventory(workspace)) === JSON.stringify(roots)
        && roots.every((file) => originalHashes[file] === copied[file]), 'Original engine changed during snapshot');
    for (const file of fixtures) {
        requireThat((await stat(join(fixture, file))).isFile(), `Missing fixture file: ${file}`);
        const target = join(workspace, 'repair-fixture', file);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(fixture, file), target);
    }
    const runtimeDir = join(workspace, 'repair-runtime');
    const cliStatic = join(cli, 'static/playtest');
    const cliRuntimeHashes = await digestFiles(cliStatic, cliRuntimeFiles);
    await mkdir(runtimeDir);
    for (const file of cliRuntimeFiles) await copyFile(join(cliStatic, file), join(runtimeDir, file));
    requireThat(JSON.stringify(await digestFiles(runtimeDir, cliRuntimeFiles)) === JSON.stringify(cliRuntimeHashes), 'CLI runtime changed during snapshot');
    const protectedFiles = [...fixtures.map((path) => `repair-fixture/${path}`), ...cliRuntimeFiles.map((path) => `repair-runtime/${path}`)];
    const sourceFiles = [...roots, ...protectedFiles].sort();
    const configPath = join(output, 'playtest.config.json');
    const goalPath = join(output, 'goal.json');
    const acceptPath = join(output, 'attempts');
    await writeFile(goalPath, goal, { flag: 'wx', mode: 0o600 });
    const config = {
        schemaVersion: 1, webRoot: 'repair-current', sourceFiles, editableFiles: spec.editableFiles,
        repairGate: { owner: 'engine', step, path, ...(capability !== undefined && { capability }), ...(scope !== undefined && { scope }) },
        build: { command: process.execPath, args: [script, '--build', workspace, cli, runtimeDir], timeoutMs: 360000 },
        ...(spec.repair && { repair: spec.repair }),
    };
    await writeJson(configPath, config);
    const fixtureHashes = await digestFiles(workspace, protectedFiles);
    await writeJson(join(output, 'snapshot.json'), { schemaVersion: 1, engine, originalHead, originalHashes, workspace,
        goalSha256: hash(goal), fixtureSha256: fixtureHashes,
        editableFiles: spec.editableFiles });
    console.log(JSON.stringify({ status: 'snapshot-ready', workspace, mailbox, goal: goalPath, scope: 'engine' }));
    const exit = await new Promise((done, fail) => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'playtest', '--project', workspace,
            '--playtest-config', configPath, '--goal', goalPath, '--output', acceptPath, '--iterate', '--mailbox', mailbox,
            '--max-rounds', String(spec.maxRounds ?? 4)], { cwd: cli, stdio: 'inherit' });
        child.once('error', fail);
        child.once('exit', (code, signal) => {
            if (signal) fail(new Error(`Candidate playtest was interrupted: ${signal}`));
            else done(code);
        });
    });
    const after = await digestFiles(engine, roots);
    requireThat(JSON.stringify(await sourceInventory(engine)) === JSON.stringify(roots)
        && roots.every((file) => after[file] === originalHashes[file]), 'Original engine snapshot changed during repair');
    requireThat(JSON.stringify(await sourceInventory(workspace)) === JSON.stringify(roots), 'Candidate source inventory changed');
    requireThat(JSON.stringify(await digestFiles(workspace, protectedFiles)) === JSON.stringify(fixtureHashes), 'Candidate fixture or observation runtime changed');
    const candidateHashes = await digestFiles(workspace, roots);
    const modified = roots.filter((file) => candidateHashes[file] !== originalHashes[file]);
    requireThat(modified.every((file) => spec.editableFiles.includes(file)), 'Candidate modified files outside the declared scope');
    const candidate = await readJson(join(acceptPath, 'iteration.json'));
    requireThat(candidate.goalSha256 === hash(goal) && hash(await readFile(goalPath)) === hash(goal), 'Candidate goal changed');
    const accepted = exit === 0 && candidate.status === 'passed' && modified.length > 0;
    const status = accepted ? 'target-passed' : candidate.status === 'passed' ? 'not-reproduced' : candidate.status;
    await writeJson(join(output, 'repair-result.json'), { status,
        workspace, originalHead, originalEngineUnchanged: true, modified, candidateHashes, goalSha256: hash(goal),
        rounds: candidate.rounds, verification: 'Rebuild and replay independent games before accepting this engine candidate.' });
    requireThat(accepted, 'Candidate has not passed the targeted repair round');
}

try {
    const [arg, engine, cli, runtimeDir] = process.argv.slice(2);
    if (arg === '--build') await runFixtureBuild(engine, cli, runtimeDir);
    else if (arg) await runRepair(resolve(arg));
    else throw new Error('Usage: node run-engine-repair.mjs <spec.json>');
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
