const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFile, mkdir, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { join, resolve, extname, relative, sep } = require('node:path');

const cli = resolve(process.env.COCOS_CLI_ROOT ?? join(__dirname, '../../../../cocos-cli'));
require(join(cli, 'node_modules/ts-node')).register({
    transpileOnly: true,
    skipProject: true,
    compilerOptions: { target: 'ES2022', module: 'CommonJS', moduleResolution: 'node' },
});
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const capability = 'cocos.scene-entity@1';
const cases = [
    { id: 'original', variant: 'original', goal: 'goal.json', status: 'passed' },
    { id: 'renamed-reparented', variant: 'refactored', goal: 'goal.json', status: 'passed' },
    { id: 'duplicate-click-denied', variant: 'duplicate', goal: 'goal.json', status: 'failed' },
    { id: 'missing-click-denied', variant: 'missing', goal: 'goal.json', status: 'failed' },
    { id: 'duplicate-scope-rejected', variant: 'duplicate', goal: 'lookup.goal.json', status: 'failed' },
    { id: 'missing-scope-rejected', variant: 'missing', goal: 'lookup.goal.json', status: 'failed' },
    { id: 'legacy-partial', variant: 'refactored', goal: 'smoke.goal.json', status: 'passed' },
];

const mime = {
    '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
};

function points(report) {
    return report.steps.flatMap(({ id, action }) => !action ? [] : [{
        step: id,
        target: action.target,
        resolved: action.resolved,
        dispatched: !!action.dispatch,
    }]);
}

function markedClicks(report) {
    return report.lastObservation?.events.filter(({ kind, detail }) => kind === 'ui-event'
        && detail.eventType === 'click' && typeof detail.authoredTargetId === 'string') ?? [];
}

function checkCase(report, row) {
    assert.equal(report.status, row.status, `${row.id}: ${JSON.stringify(report.failure ?? report.diffs)}`);
    assert.equal(report.browserErrorCount ?? 0, 0, row.id);
    assert.equal(report.lastObservation?.projectId, 'scoped-expedition-fixture', row.id);
    assert.equal(report.lastObservation.scene.truncated, true, row.id);
    assert.equal(report.lastObservation.evidence?.capabilities['cocos.scene@1']?.status, 'partial', row.id);
    if (row.goal === 'goal.json' && row.status === 'passed') {
        const receipts = points(report);
        assert.equal(receipts.length, 3, row.id);
        assert(receipts.every(({ target, resolved, dispatched }) => dispatched && resolved?.stableTarget === target), row.id);
        const clicks = markedClicks(report);
        assert.deepEqual(clicks.map(({ detail }) => detail.authoredTargetId), receipts.map(({ target }) => target), row.id);
        for (const [index, click] of clicks.entries()) {
            const { baseline, observation } = report.steps[index + 1];
            assert(click.seq > baseline.lastEventSeq && click.seq <= observation.lastEventSeq, row.id);
        }
        const evidence = report.lastObservation.evidence.scopes['target:expedition.rewards'][capability];
        assert.equal(evidence.status, 'available', row.id);
        const data = report.lastObservation.evidence.scopedData;
        assert.deepEqual(data['target:expedition.rewards'][capability], { text: 'Rewards: 0' }, row.id);
        assert.deepEqual(data['target:expedition.phase'][capability], { text: 'Phase: ready' }, row.id);
        const labels = Object.values(report.lastObservation.scene.byId).map(({ name }) => name);
        assert(!labels.includes(row.variant === 'original' ? 'RewardsLabel' : 'Treasure'), row.id);
    } else if (row.goal === 'goal.json') {
        assert.equal(report.steps.at(-1).id, 'enter', row.id);
        assert.equal(report.steps.at(-1).status, 'failed', row.id);
        assert.equal(points(report).length, 1, row.id);
        assert.equal(points(report)[0].dispatched, false, row.id);
        assert.equal(points(report)[0].resolved, null, row.id);
        assert.match(report.steps.at(-1).action.targetIssue, row.variant === 'duplicate' ? /duplicate|ambiguous/i : /missing|not-found/i, row.id);
        assert(!report.lastObservation.events.some(({ kind }) => kind === 'expedition-transition'), row.id);
    } else if (row.goal === 'lookup.goal.json') {
        const issue = report.diffs[0]?.capabilityIssue;
        assert.equal(issue?.status, 'unavailable', row.id);
        assert.match(issue.reason, row.variant === 'duplicate' ? /duplicate|ambiguous/i : /missing|not-found/i, row.id);
    }
}

(async () => {
    const [artifactDir, outputDir, selected] = process.argv.slice(2);
    assert(artifactDir && outputDir, 'verify.cjs <built UI World Web root> <new output dir> [case ID]');
    const root = __dirname;
    const artifacts = resolve(artifactDir);
    const browser = resolve(process.env.COCOS_PLAYTEST_BROWSER ?? join(cli, 'src/lib/playtest/browser.ts'));
    const { verifyGoal } = require(browser);
    const artifactManifest = JSON.parse(await readFile(join(artifacts, 'build.json'), 'utf8'));
    const files = [
        ...['index.html', 'fixture.mjs'].map((name) => [name, join(root, 'web', name)]),
        ...['effects.json', 'engine/cc.js'].map((name) => [name, join(artifacts, name)]),
        ...['goal.json', 'lookup.goal.json', 'smoke.goal.json'].map((name) => [name, join(root, name)]),
    ];
    const sources = Object.fromEntries(await Promise.all(files.map(async ([name, file]) => [name, await readFile(file)])));
    const engineSha256 = sha256(sources['engine/cc.js']);
    assert.equal(engineSha256, artifactManifest.files['engine/cc.js'], 'engine bytes changed since build');
    assert.equal(sha256(sources['effects.json']), artifactManifest.files['effects.json'], 'effects changed since build');
    const runtime = await readFile(resolve(process.env.COCOS_PLAYTEST_RUNTIME ?? join(cli, 'static/playtest/runtime.mjs')));
    const browserSha256 = sha256(await readFile(browser));
    const runtimeSha256 = sha256(runtime);
    const buildInputs = Object.fromEntries([
        ...['engine/cc.js', 'effects.json', 'fixture.mjs', 'index.html'].map((name) => [name, sha256(sources[name])]),
        ['runtime.mjs', runtimeSha256],
    ]);
    const buildId = sha256(JSON.stringify(buildInputs));
    const manifest = Buffer.from(JSON.stringify({ buildId, files: buildInputs }));
    const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://localhost');
        const file = resolve(root, `.${decodeURIComponent(url.pathname)}`);
        const name = relative(root, file);
        if (name === '..' || name.startsWith(`..${sep}`)) { response.writeHead(404).end(); return; }
        const bytes = name === 'runtime.mjs' ? runtime
            : name === 'build.json' ? manifest
                : Object.hasOwn(sources, name) ? sources[name] : undefined;
        if (!bytes) { response.writeHead(url.pathname === '/favicon.ico' ? 204 : 404).end(); return; }
        response.writeHead(200, { 'Content-Type': mime[extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        response.end(bytes);
    });
    const output = resolve(outputDir);
    await mkdir(output);
    const chosen = selected ? cases.filter(({ id }) => id === selected) : cases;
    assert(chosen.length, `unknown case ${selected}`);
    const results = [];
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    try {
        for (const row of chosen) {
            const caseOutput = join(output, row.id);
            const goalBytes = sources[row.goal];
            const report = await verifyGoal({
                url: `http://127.0.0.1:${server.address().port}/index.html?variant=${row.variant}`,
                goal: JSON.parse(goalBytes.toString('utf8')),
                outputDir: caseOutput,
                expectedBuildId: buildId,
                startupTimeoutMs: 30000,
                stepTimeoutMs: 3000,
            });
            const result = {
                case: row.id, variant: row.variant, status: report.status, expected: row.status,
                goalSha256: sha256(goalBytes), canonicalGoalSha256: report.goalSha256,
                buildId, runtimeSha256, browserSha256, engineSha256,
                engineSourceFingerprint: artifactManifest.engineSourceFingerprint,
                checks: report.steps.reduce((count, step) => count + step.checks.length, 0),
                legacyTruncated: report.lastObservation?.scene.truncated,
                scope: report.lastObservation?.evidence?.scopes,
                scopedFields: Object.fromEntries(Object.entries(report.lastObservation?.evidence?.scopedData ?? {}).map(([id, scopes]) =>
                    [id, Object.keys(scopes[capability] ?? {})])),
                lastSnapshotFrame: report.lastObservation?.frame,
                browserErrors: report.browserErrorCount ?? 0,
                resolvedTargets: points(report),
                markedClickEvents: markedClicks(report),
                transitions: report.lastObservation?.events.filter(({ kind }) => kind === 'expedition-transition'),
                diffs: report.diffs, failure: report.failure,
                report: join(caseOutput, 'report.json'),
            };
            await writeFile(join(caseOutput, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
            results.push(result);
            console.log(JSON.stringify({ case: row.id, status: result.status, checks: result.checks, goalSha256: result.goalSha256, diffs: result.diffs.map(({ path, capabilityIssue, actual }) => ({ path, capabilityIssue, actual })), failure: report.failure }));
            checkCase(report, row);
        }
    } finally { await new Promise((done) => server.close(done)); }
    if (!selected) {
        const [base, changed] = results;
        assert.equal(base.goalSha256, changed.goalSha256);
        assert.equal(base.canonicalGoalSha256, changed.canonicalGoalSha256);
        assert.equal(base.buildId, changed.buildId);
        assert.notEqual(base.resolvedTargets[0].resolved.y, changed.resolvedTargets[0].resolved.y);
        assert.notEqual(base.markedClickEvents[0].detail.nodeId, changed.markedClickEvents[0].detail.nodeId);
        assert.deepEqual(base.transitions.map(({ detail }) => detail), changed.transitions.map(({ detail }) => detail));
    }
    assert.equal(sha256(await readFile(browser)), browserSha256, 'browser driver changed while replaying');
    await writeFile(join(output, 'summary.json'), JSON.stringify({ status: 'passed', results }, null, 2) + '\n');
})().catch((error) => { console.error(error.stack ?? error); process.exitCode = 1; });
