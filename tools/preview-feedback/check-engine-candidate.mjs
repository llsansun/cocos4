import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, sep } from 'node:path';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

function requireEvidence(condition, message) {
    if (!condition) throw new Error(message);
}

function checkPassed(report, goal, name) {
    const valid = report.status === 'passed' && !(report.browserErrorCount > 0)
        && Array.isArray(report.diffs) && report.diffs.length === 0
        && goal.steps.length > 0 && report.steps?.length === goal.steps.length
        && goal.steps.every((step, index) => {
            const result = report.steps[index];
            return step.id === result.id && result.status === 'passed'
                && step.expect.length > 0 && result.checks?.length === step.expect.length
                && result.checks.every(({ passed, path, capability, evidenceScope }, checkIndex) => passed === true && path === step.expect[checkIndex].path
                    && capability === step.expect[checkIndex].capability && evidenceScope === step.expect[checkIndex].scope);
        });
    requireEvidence(valid, `${name}: expected every frozen browser step and check to pass`);
    return report.steps.reduce((count, step) => count + step.checks.length, 0);
}

/** Check local trial artifacts, including immutable goals and independent application replays. */
async function checkEngineCandidate(path) {
    const trial = await readJson(path);
    const artifacts = Object.entries(trial.artifacts ?? {});
    requireEvidence(trial.schemaVersion === 1 && artifacts.length > 0, 'Expected a versioned trial with pinned artifacts');
    for (const [file, digest] of artifacts) {
        requireEvidence(hash(await readFile(file)) === digest, `Artifact changed: ${file}`);
    }
    const pinnedJson = async (file) => {
        requireEvidence(Object.hasOwn(trial.artifacts, file), `Missing artifact pin: ${file}`);
        const bytes = await readFile(file);
        requireEvidence(hash(bytes) === trial.artifacts[file], `Artifact changed: ${file}`);
        return JSON.parse(bytes.toString('utf8'));
    };
    const tests = await pinnedJson(trial.engineTests);
    requireEvidence(tests.success === true && tests.numPassedTests > 0 && tests.numFailedTests === 0
        && tests.numFailedTestSuites === 0, 'Engine tests did not pass');

    const feature = trial.feature;
    const featureGoal = await pinnedJson(feature.goal);
    const [before, after] = await Promise.all([pinnedJson(feature.before), pinnedJson(feature.after)]);
    requireEvidence(feature.goalDigest === undefined || feature.goalDigest === 'raw', 'Unknown feature goal digest format');
    const featureGoalHash = feature.goalDigest === 'raw' ? trial.artifacts[feature.goal] : hash(JSON.stringify(featureGoal));
    requireEvidence(before.goalSha256 === featureGoalHash && after.goalSha256 === featureGoalHash, 'Feature reports used different goals');
    requireEvidence(before.status === 'failed' && !(before.browserErrorCount > 0)
        && before.diffs?.some(({ step, path, capability, evidenceScope }) => step === feature.expectedFailure.step && path === feature.expectedFailure.path
            && capability === feature.expectedFailure.capability && evidenceScope === feature.expectedFailure.scope),
    'Baseline did not reproduce the expected feature gap');
    const failedStep = before.steps.at(-1);
    requireEvidence(failedStep?.id === feature.expectedFailure.step && failedStep.status === 'failed'
        && before.steps.slice(0, -1).every(({ status }) => status === 'passed'), 'Earlier baseline steps must pass');
    requireEvidence(before.build?.buildId && after.build?.buildId && before.build.buildId !== after.build.buildId,
        'Feature reports need distinct baseline and candidate build identities');
    const featureChecks = checkPassed(after, featureGoal, 'Candidate feature');

    requireEvidence(Array.isArray(trial.games) && trial.games.length >= 2
        && new Set(trial.games.map(({ name }) => name)).size === trial.games.length, 'Need two or more distinct game replays');
    const games = [];
    const projectIdentities = new Set();
    for (const game of trial.games) {
        const goal = await pinnedJson(game.goal);
        const [baseline, report, build] = await Promise.all([
            pinnedJson(game.before), pinnedJson(game.after), pinnedJson(game.candidateBuild),
        ]);
        const goalHash = trial.artifacts[game.goal];
        requireEvidence(baseline.goalSha256 === goalHash && report.goalSha256 === goalHash, `${game.name}: goal changed`);
        checkPassed(baseline, goal, `${game.name} baseline`);
        const checks = checkPassed(report, goal, `${game.name} candidate`);
        const projectId = report.lastObservation?.projectId;
        requireEvidence(typeof projectId === 'string' && projectId === baseline.lastObservation?.projectId
            && !projectIdentities.has(projectId), `${game.name}: project identity changed or repeated`);
        projectIdentities.add(projectId);
        requireEvidence(build.engineFingerprint && report.sourceBuildId
            && baseline.sourceBuildId === report.sourceBuildId && build.buildId === report.sourceBuildId
            && report.build?.buildId === report.sourceBuildId, `${game.name}: project source or candidate build identity mismatched`);
        requireEvidence(report.lastObservation?.render?.uiTrace?.status === 'complete'
            && report.lastObservation.render.uiTrace.frame === report.lastObservation.frame, `${game.name}: no matching-frame candidate engine trace`);
        requireEvidence(Object.hasOwn(trial.artifacts, game.engineBundle), `${game.name}: candidate engine bundle is unpinned`);
        const bundlePath = relative(dirname(game.candidateBuild), game.engineBundle);
        requireEvidence(bundlePath && bundlePath !== '..' && !bundlePath.startsWith(`..${sep}`) && !isAbsolute(bundlePath),
            `${game.name}: candidate engine bundle is outside the Web build`);
        const builtHash = build.outputFiles?.[bundlePath.split(sep).join('/')];
        requireEvidence(builtHash === undefined || builtHash === trial.artifacts[game.engineBundle],
            `${game.name}: bundle bytes differ from the build manifest`);
        games.push({ name: game.name, projectId, checks, engineFingerprint: build.engineFingerprint });
    }
    return { status: 'passed', engineTests: tests.numPassedTests, featureChecks, games };
}

const manifest = process.argv[2];
if (!manifest) {
    console.error('Usage: node check-engine-candidate.mjs <trial.json>');
    process.exitCode = 2;
} else {
    try {
        console.log(JSON.stringify(await checkEngineCandidate(manifest), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
