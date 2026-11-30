import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = dirname(fileURLToPath(import.meta.url));
const [directory, mailbox = join(fixture, 'mailbox')] = process.argv.slice(2);
if (!directory) throw new Error('Usage: node verify.mjs <evidence directory> [mailbox directory]');

const evidence = resolve(directory);
const readJSON = async (file) => JSON.parse(await readFile(file, 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const contract = await readFile(join(fixture, 'settlement.effect.json'));
const locked = await readFile(join(evidence, 'effect.locked.json'));
assert.deepEqual(locked, contract, 'the accepted contract changed');

const iteration = await readJSON(join(evidence, 'iteration.json'));
const rounds = iteration.rounds;
assert.equal(iteration.status, 'passed');
assert.equal(iteration.effectSha256, digest(contract));
assert.deepEqual(rounds.map(({ status, effectStatus }) => [status, effectStatus]), [
    ['failed', 'failed'], ['failed', 'failed'], ['passed', 'passed'],
], 'the two distinct defects must fail separate rounds');
assert.equal(new Set(rounds.map(({ buildId }) => buildId)).size, 3);

const loadRound = async (round) => {
    const root = join(evidence, `round-${round}`);
    const [raw, semantic, sources] = await Promise.all(
        ['report.json', 'effect-report.json', 'sources.json'].map((file) => readJSON(join(root, file))),
    );
    return { raw, semantic, sources };
};
const reports = await Promise.all(rounds.map(({ round }) => loadRound(round)));
const step = (report, id) => report.steps.find((entry) => entry.id === id);
const outcome = (report, id, type) => step(report, id)?.assertions.find(({ expected }) => expected.type === type);

assert.equal(new Set(reports.map(({ raw }) => raw.runId)).size, 3);
for (const [index, { raw, semantic, sources }] of reports.entries()) {
    assert.equal(raw.browserErrorCount ?? 0, 0);
    assert.equal(semantic.effectSha256, digest(contract));
    assert.equal(raw.goalSha256, iteration.goalSha256);
    assert.equal(sources.buildId, rounds[index].buildId);
    const baseline = step(raw, 'initial');
    assert.equal(baseline.setup.scenario, 'settlement.ready');
    assert.equal(baseline.setup.status, 'ready');
    assert.equal(baseline.setup.runId, raw.runId);
    assert(baseline.observation.frame >= baseline.setup.frame);
    const open = step(raw, 'open-result');
    assert.equal(open.rhiTrace?.status, 'complete');
    assert.equal(open.rhiTrace.frameTag, open.observation.frame);
    assert.equal(open.rhiTrace.sceneGeneration, open.observation.sceneGeneration);
    assert.equal(step(semantic, 'open-result').rhi?.status, 'passed');
    assert.equal(sources.files['index.html'].sha256, reports[0].sources.files['index.html'].sha256);
    assert.equal(sources.files['build.mjs'].sha256, reports[0].sources.files['build.mjs'].sha256);
}

const first = reports[0].semantic;
assert.equal(outcome(first, 'open-result', 'screenRegionColor').status, 'failed');
assert.equal(outcome(first, 'open-result', 'screenRegionColor').actual.coverage, 0);
const second = reports[1].semantic;
assert.equal(outcome(second, 'open-result', 'screenRegionColor').status, 'passed');
assert.equal(outcome(second, 'block-background-click', 'activation').status, 'failed');
assert.deepEqual(outcome(second, 'block-background-click', 'activation').actual, { occurred: true });
assert.equal(outcome(second, 'block-background-click', 'text').actual, 'Score: 1');

const third = reports[2].semantic;
assert(third.steps.flatMap(({ assertions }) => assertions).every(({ status }) => status === 'passed'));
assert.deepEqual(outcome(third, 'block-background-click', 'activation').actual, { occurred: false });
assert.equal(outcome(third, 'restore-background-click', 'text').actual, 'Score: 1');

for (const round of [1, 2]) {
    const label = `${round}.json`;
    const request = await readJSON(join(mailbox, 'request-' + label));
    const response = await readJSON(join(mailbox, 'response-' + label));
    assert.equal(response.requestId, request.requestId);
    assert.deepEqual(response.edits.map(({ path }) => path), ['fixture.mjs']);
    assert.equal(response.edits[0].beforeSha256, reports[round - 1].sources.files['fixture.mjs'].sha256);
    assert.equal(digest(response.edits[0].content), reports[round].sources.files['fixture.mjs'].sha256);
}
console.log(JSON.stringify({
    status: 'verified', effectSha256: iteration.effectSha256,
    firstRoundCoverage: outcome(first, 'open-result', 'screenRegionColor').actual.coverage,
    finalCoverage: outcome(third, 'open-result', 'screenRegionColor').actual.coverage,
    rounds: rounds.map(({ round, status, metrics }) => ({ round, status, metrics })),
}, null, 2));
