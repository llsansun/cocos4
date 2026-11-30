const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { extname, join, resolve } = require('node:path');

const cli = resolve(process.env.COCOS_CLI_ROOT ?? join(__dirname, '../../../../cocos-cli'));
require(join(cli, 'node_modules/ts-node')).register({
    transpileOnly: true,
    skipProject: true,
    compilerOptions: { target: 'ES2022', module: 'CommonJS', moduleResolution: 'node' },
});

const cases = [
    { id: 'prefab', status: 'passed', implementation: 'prefab', mechanism: 'BlockInputEvents' },
    { id: 'direct', status: 'passed', implementation: 'programmatic', mechanism: 'node-listeners' },
    { id: 'covered', status: 'failed', implementation: 'programmatic', mechanism: 'node-listeners' },
    { id: 'leak', status: 'failed', implementation: 'programmatic', mechanism: 'unblocked' },
    { id: 'unobservable', status: 'insufficient-evidence', implementation: 'programmatic', mechanism: 'node-listeners' },
];

const mime = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json' };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readInputs = async (inputs) => Object.fromEntries(await Promise.all(Object.entries(inputs).map(async ([name, path]) => [name, await readFile(path)])));
const hashInputs = (inputs) => Object.fromEntries(Object.entries(inputs).map(([name, bytes]) => [name, sha256(bytes)]));
const findStep = (report, id) => report.steps.find((step) => step.id === id);

function checkExpectation(report, raw, row) {
    assert.equal(report.status, row.status, `${row.id}: ${JSON.stringify(raw.failure ?? raw.diffs)}`);
    assert.equal(raw.browserErrorCount ?? 0, 0, row.id);
    assert.equal(raw.lastObservation?.projectId, 'settlement-effect-fixture', row.id);
    const implementation = raw.lastObservation.events.find((entry) => entry.kind === 'fixture-implementation')?.detail;
    assert.deepEqual(implementation, { modal: row.implementation, mechanism: row.mechanism }, row.id);

    const opened = findStep(report, 'open-result');
    const openedRaw = findStep(raw, 'open-result');
    const activation = openedRaw.checks.find((check) => check.matched?.detail?.authoredTargetId === 'target:settlement.open');
    assert.equal(activation?.passed, true, row.id);
    assert.equal(openedRaw.checks.some((check) => check.passed && check.actual === 'Result open'), true, row.id);
    const composition = opened.assertions.filter((assertion) => assertion.expected.type === 'screenColor');
    assert.equal(composition.length, 2, row.id);
    if (row.status === 'passed') {
        assert.equal(raw.status, 'passed', row.id);
        assert.equal(report.steps.flatMap((step) => step.assertions).length, 16, row.id);
        assert(composition.every((assertion) => assertion.status === 'passed'));
        const blocked = findStep(report, 'block-background-click');
        const blockedRaw = findStep(raw, 'block-background-click');
        assert.deepEqual(blocked.assertions[0].actual, { occurred: false }, row.id);
        assert.equal(blockedRaw.inputEvidence?.historyIncomplete, false, row.id);
        const delivered = blockedRaw.checks.find((check) => check.matched?.kind === 'browser-pointer');
        assert.equal(delivered?.matched?.detail?.trusted, true, row.id);
        assert.equal(delivered?.matched?.detail?.onGameCanvas, true, row.id);
        assert.deepEqual(findStep(report, 'restore-background-click').assertions[0].actual, { occurred: true }, row.id);
        assert.equal(findStep(report, 'restore-background-click').assertions[1].actual, 'Score: 1', row.id);
    } else if (row.id === 'covered') {
        assert(composition.every((assertion) => assertion.status === 'failed'), row.id);
        assert(composition.every((assertion) => JSON.stringify(assertion.actual) === '[156,40,82,255]'), row.id);
        assert.equal(raw.steps.at(-1).id, 'open-result', row.id);
    } else if (row.id === 'leak') {
        assert(composition.every((assertion) => assertion.status === 'passed'), row.id);
        const blocked = findStep(report, 'block-background-click');
        assert.equal(blocked.assertions[0].status, 'failed', row.id);
        assert.deepEqual(blocked.assertions[0].actual, { occurred: true }, row.id);
        assert.equal(blocked.assertions[1].status, 'failed', row.id);
        assert.equal(blocked.assertions[1].actual, 'Score: 1', row.id);
    } else {
        assert(composition.every((assertion) => assertion.status === 'insufficient-evidence'), row.id);
        assert(composition.every((assertion) => assertion.actual === undefined), row.id);
        assert.equal(raw.steps.at(-1).id, 'open-result', row.id);
    }
}

(async () => {
    const [artifactDir, outputDir, selected] = process.argv.slice(2);
    assert(artifactDir && outputDir, 'verify.cjs <built UI World Web root> <new output dir> [case ID]');
    const artifacts = resolve(artifactDir);
    const output = resolve(outputDir);
    const browser = resolve(process.env.COCOS_PLAYTEST_BROWSER ?? join(cli, 'src/lib/playtest/browser.ts'));
    const effectAdapter = resolve(process.env.COCOS_PLAYTEST_EFFECT ?? join(cli, 'src/lib/playtest/effect.ts'));
    const runtime = resolve(process.env.COCOS_PLAYTEST_RUNTIME ?? join(cli, 'static/playtest/runtime.mjs'));
    const { verifyGoal } = require(browser);
    const { compileEffect, evaluateEffect } = require(effectAdapter);
    const [files, manifestBytes, effectBytes, browserBytes, adapterBytes] = await Promise.all([
        readInputs({
            'index.html': join(__dirname, 'web/index.html'),
            'fixture.mjs': join(__dirname, 'web/fixture.mjs'),
            'engine/cc.js': join(artifacts, 'engine/cc.js'),
            'effects.json': join(artifacts, 'effects.json'),
            'runtime.mjs': runtime,
        }),
        readFile(join(artifacts, 'build.json')),
        readFile(join(__dirname, 'settlement.effect.json')),
        readFile(browser),
        readFile(effectAdapter),
    ]);
    const artifactManifest = JSON.parse(manifestBytes);
    const buildInputs = hashInputs(files);
    for (const file of ['engine/cc.js', 'effects.json']) {
        assert.equal(buildInputs[file], artifactManifest.files[file], `${file} changed since build`);
    }
    const effectSha256 = sha256(effectBytes);
    const adapterSha256 = sha256(adapterBytes);
    const browserSha256 = sha256(browserBytes);
    const compiled = compileEffect(JSON.parse(effectBytes));
    const buildId = sha256(JSON.stringify(buildInputs));
    files['build.json'] = Buffer.from(JSON.stringify({ buildId, files: buildInputs }));
    await mkdir(output);
    const chosen = selected ? cases.filter(({ id }) => id === selected) : cases;
    assert(chosen.length, `unknown case ${selected}`);
    const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        const name = url.pathname.slice(1);
        if (!Object.hasOwn(files, name)) { response.writeHead(name === 'favicon.ico' ? 204 : 404).end(); return; }
        response.writeHead(200, { 'Content-Type': mime[extname(name)], 'Cache-Control': 'no-store' }).end(files[name]);
    });
    const results = [];
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    try {
        for (const row of chosen) {
            const caseOutput = join(output, row.id);
            const start = performance.now();
            const raw = await verifyGoal({
                url: `http://127.0.0.1:${server.address().port}/index.html?variant=${row.id}`,
                goal: compiled.goal, outputDir: caseOutput, expectedBuildId: buildId, startupTimeoutMs: 30000, stepTimeoutMs: 3000,
            });
            const replayMs = Math.round(performance.now() - start);
            const report = evaluateEffect(compiled, raw);
            const result = {
                case: row.id, status: report.status, expected: row.status, replayMs, browserStatus: raw.status,
                effectSha256, compiledGoalSha256: raw.goalSha256, buildId, adapterSha256, browserSha256,
                runtimeSha256: buildInputs['runtime.mjs'],
                engineSha256: buildInputs['engine/cc.js'], engineSourceFingerprint: artifactManifest.engineSourceFingerprint,
                observedSteps: raw.steps.length, effectChecksPassed: report.steps.flatMap((step) => step.assertions)
                    .filter((assertion) => assertion.status === 'passed').length,
                report: join(caseOutput, 'effect-report.json'), browserReport: join(caseOutput, 'report.json'),
            };
            await writeFile(result.report, JSON.stringify(report, null, 2) + '\n');
            await writeFile(join(caseOutput, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
            results.push(result);
            console.log(JSON.stringify(result));
            checkExpectation(report, raw, row);
        }
    } finally { await new Promise((done) => server.close(done)); }
    assert.equal(new Set(results.map(({ compiledGoalSha256 }) => compiledGoalSha256)).size, 1, 'Cocos adapter changed the compiled goal');
    assert.equal(sha256(await readFile(browser)), browserSha256, 'Browser driver changed during replay');
    assert.equal(sha256(await readFile(effectAdapter)), adapterSha256, 'Effect adapter changed during replay');
    assert.equal(sha256(await readFile(runtime)), buildInputs['runtime.mjs'], 'Runtime changed during replay');
    await writeFile(join(output, 'summary.json'), JSON.stringify({ status: 'passed', results }, null, 2) + '\n');
})().catch((error) => { console.error(error.stack ?? error); process.exitCode = 1; });
