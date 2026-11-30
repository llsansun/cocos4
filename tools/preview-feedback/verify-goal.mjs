import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

const START_TIMEOUT = 15000;
const STEP_TIMEOUT = 3000;
const OPERATORS = ['equals', 'approx', 'contains'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const inRange = (value, max) => Number.isInteger(value) && value > 0 && value <= max;
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 300;

function requireThat(condition, message) {
    if (!condition) throw new Error(message);
}

function checkKeys(obj, keys, section) {
    requireThat(isObject(obj) && Object.keys(obj).every((key) => keys.includes(key)), `${section}: object with keys ${keys.join(', ')} required`);
}

function pathSegments(path) {
    requireThat(nonempty(path), 'expect.path must be a non-empty string');
    if (path.startsWith('/')) {
        requireThat(!/~(?![01])/u.test(path), `invalid JSON Pointer: ${path}`);
        return path.slice(1).split('/').map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~'));
    }
    const segments = path.split('.');
    requireThat(segments.every(Boolean), `invalid dotted path: ${path}`);
    return segments;
}

function parseGoal(bytes) {
    requireThat(bytes.length <= 128 * 1024, 'goal JSON exceeds 128 KiB');
    const goal = JSON.parse(bytes.toString('utf8'));
    checkKeys(goal, ['schemaVersion', 'viewport', 'steps'], 'goal');
    requireThat(goal.schemaVersion === 1, 'goal.schemaVersion must be 1');
    checkKeys(goal.viewport, ['width', 'height'], 'viewport');
    requireThat(inRange(goal.viewport.width, 4096) && inRange(goal.viewport.height, 4096), 'viewport width/height must be integers in [1, 4096]');
    requireThat(Array.isArray(goal.steps) && inRange(goal.steps.length, 100), 'goal.steps must contain 1 to 100 steps');
    const ids = new Set();
    for (const step of goal.steps) {
        checkKeys(step, ['id', 'action', 'expect'], 'step');
        requireThat(nonempty(step.id) && !ids.has(step.id), 'step id must be non-empty and unique');
        ids.add(step.id);
        if (Object.hasOwn(step, 'action')) {
            checkKeys(step.action, ['type', 'target'], `${step.id}.action`);
            requireThat(step.action.type === 'click' && nonempty(step.action.target), `${step.id}.action requires click and a target`);
        }
        requireThat(Array.isArray(step.expect) && inRange(step.expect.length, 30), `${step.id}.expect must contain 1 to 30 checks`);
        for (const check of step.expect) {
            checkKeys(check, ['path', ...OPERATORS], `${step.id}.expect`);
            pathSegments(check.path);
            const ops = OPERATORS.filter((op) => Object.hasOwn(check, op));
            requireThat(ops.length === 1, `${step.id}: each expectation requires exactly one comparison`);
            if (ops[0] === 'approx') {
                checkKeys(check.approx, ['value', 'tolerance'], `${step.id}.approx`);
                requireThat(Number.isFinite(check.approx.value) && Number.isFinite(check.approx.tolerance) && check.approx.tolerance >= 0,
                    `${step.id}.approx requires finite value and non-negative tolerance`);
            } else if (ops[0] === 'contains') {
                requireThat(isObject(check.contains) && Object.keys(check.contains).length > 0,
                    `${step.id}.contains must be a non-empty partial array item`);
            }
        }
    }
    return goal;
}

function compare(state, check, afterSeq) {
    const keys = pathSegments(check.path);
    let actual = state;
    let found = true;
    for (const key of keys) {
        if (actual === null || typeof actual !== 'object' || !Object.hasOwn(actual, key)
          || (Array.isArray(actual) && !/^(0|[1-9]\d*)$/.test(key))) {
            found = false;
            actual = undefined;
            break;
        }
        actual = actual[key];
    }
    const op = OPERATORS.find((name) => Object.hasOwn(check, name));
    const expected = check[op];
    const scope = op === 'contains' && afterSeq !== undefined && keys.length === 1 && keys[0] === 'events'
        ? { afterSeq } : undefined;
    const visible = Array.isArray(actual) && scope ? actual.filter((event) => event.seq > scope.afterSeq) : actual;
    const matched = op === 'contains' && Array.isArray(visible) ? visible.find((item) => isObject(item) &&
        Object.entries(expected).every(([key, value]) => Object.hasOwn(item, key) && isDeepStrictEqual(item[key], value))) : undefined;
    const passed = found && (op === 'equals' ? isDeepStrictEqual(actual, expected) : op === 'approx'
        ? Number.isFinite(actual) && Math.abs(actual - expected.value) <= expected.tolerance : matched !== undefined);
    const fields = !found ? { missing: true } :
        (op === 'contains' && Array.isArray(visible) && visible.length > 20
            ? { actual: visible.slice(-20), actualTotal: visible.length } : { actual: visible });
    return { path: check.path, op, expected, ...fields, ...(scope ? { scope } : {}), ...(matched ? { matched } : {}), passed };
}

async function openChrome(report) {
    const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
        : process.platform === 'win32'
            ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
                .map((dir) => join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'))
            : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    let executable;
    for (const path of candidates) {
        if (await access(path).then(() => true, () => false)) { executable = path; break; }
    }
    requireThat(executable, 'Chrome executable not found: set CHROME_PATH');
    const profile = await mkdtemp(join(tmpdir(), 'cocos-goal-replay-'));
    const software = process.env.PREVIEW_SOFTWARE_GPU === '1';
    report.browserGraphics = software ? 'swiftshader-requested' : 'chrome-default';
    const child = spawn(executable, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
        '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-color-profile=srgb',
        ...(software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let tail = '';
    let spawnError;
    child.stderr.setEncoding('utf8').on('data', (chunk) => { tail = (tail + chunk).slice(-3000); });
    child.on('error', (error) => { spawnError = error; });
    let socket;
    const close = async () => {
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
        if (child.pid && child.exitCode === null && child.signalCode === null) {
            const exited = new Promise((done) => child.once('exit', () => done(true)));
            child.kill();
            if (!await Promise.race([exited, delay(1800, false, { ref: false })])) {
                child.kill('SIGKILL');
                await Promise.race([exited, delay(1800, false, { ref: false })]);
            }
        }
        await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    };
    try {
        const deadline = Date.now() + START_TIMEOUT;
        let port;
        while (Date.now() < deadline) {
            if (spawnError) throw spawnError;
            if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Chrome exited (${child.exitCode ?? child.signalCode})`);
            const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch((error) => {
                if (error.code === 'ENOENT') return '';
                throw error;
            });
            [port] = file.split('\n');
            if (/^\d+$/.test(port)) break;
            await delay(30);
        }
        requireThat(/^\d+$/.test(port), 'Chrome debugging port timed out');
        const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(START_TIMEOUT) });
        requireThat(response.ok, `could not open DevTools page: HTTP ${response.status}`);
        socket = new WebSocket((await response.json()).webSocketDebuggerUrl);
        await new Promise((done, fail) => {
            const timer = setTimeout(() => fail(new Error('DevTools connection timed out')), START_TIMEOUT);
            socket.addEventListener('open', () => { clearTimeout(timer); done(); }, { once: true });
            socket.addEventListener('error', () => { clearTimeout(timer); fail(new Error('DevTools WebSocket connection failed')); }, { once: true });
        });
        const pending = new Map();
        let id = 0;
        let diagnosticCount = 0;
        const recordDiagnostic = (domain, level, message) => {
            if (diagnosticCount++ < 30) report.diagnostics.push({ domain, level, message: String(message).slice(0, 1000) });
            else report.diagnosticsTruncated = true;
            if (level === 'error') report.browserErrorCount = (report.browserErrorCount ?? 0) + 1;
        };
        socket.addEventListener('close', () => {
            for (const request of pending.values()) {
                clearTimeout(request.timer);
                request.fail(new Error('Chrome DevTools connection closed'));
            }
            pending.clear();
        });
        socket.addEventListener('message', ({ data }) => {
            const msg = JSON.parse(data);
            const request = pending.get(msg.id);
            if (request) {
                clearTimeout(request.timer);
                pending.delete(msg.id);
                if (msg.error) request.fail(new Error(`${request.method}: ${msg.error.message}`));
                else request.done(msg.result);
            } else if (msg.method === 'Runtime.exceptionThrown') {
                const details = msg.params.exceptionDetails;
                recordDiagnostic('page', 'error', details.exception?.description ?? details.text);
            } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(msg.params.type)) {
                recordDiagnostic('console', msg.params.type === 'warning' ? 'warning' : 'error',
                    msg.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(' '));
            } else if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(msg.params.entry.level)) {
                const { source, level, text, url } = msg.params.entry;
                if (!(source === 'network' && /\/favicon\.ico(?:[?#]|$)/.test(url ?? ''))) {
                    recordDiagnostic(`browser:${source}`, source === 'rendering' && /GL_INVALID_|GL_OUT_OF_MEMORY/.test(text) ? 'error' : level, text);
                }
            }
        });
        return { close, send(method, params = {}) {
            const requestId = ++id;
            return new Promise((done, fail) => {
                const timer = setTimeout(() => { pending.delete(requestId); fail(new Error(`${method}: timed out`)); }, START_TIMEOUT);
                pending.set(requestId, { timer, method, done, fail });
                try { socket.send(JSON.stringify({ id: requestId, method, params })); }
                catch (error) { clearTimeout(timer); pending.delete(requestId); fail(error); }
            });
        } };
    } catch (error) {
        if (tail) report.browserStderrTail = tail;
        await close();
        throw error;
    }
}

async function evaluate(browser, expression) {
    const details = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    requireThat(!details.exceptionDetails, details.exceptionDetails?.exception?.description ?? details.exceptionDetails?.text);
    return details.result.value;
}

async function observe(browser, runId) {
    const value = await evaluate(browser, 'globalThis.previewFeedback.observe()');
    requireThat(isObject(value) && nonempty(value.runId) && Number.isInteger(value.frame) && value.frame >= 0 &&
        isObject(value.scene) && Number.isInteger(value.scene.generation) && Array.isArray(value.events) && isObject(value.render),
        'previewFeedback.observe() returned an invalid observation');
    requireThat(runId === undefined || value.runId === runId, 'preview execution changed during replay');
    for (const sample of Object.values(value.render.samples ?? {})) {
        requireThat(sample.frame === value.frame && sample.sceneGeneration === value.scene.generation,
            'preview render sample does not belong to the observed frame');
    }
    return value;
}

const marker = (state) => ({ runId: state.runId, frame: state.frame, sceneGeneration: state.scene.generation,
    lastEventSeq: state.events.reduce((max, event) => Math.max(max, Number.isSafeInteger(event?.seq) ? event.seq : 0), 0) });

async function click(browser, point) {
    const { x, y } = point;
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
}

async function replay(browser, url, goal, report) {
    await Promise.all([browser.send('Page.enable'), browser.send('Runtime.enable'), browser.send('Log.enable')]);
    await browser.send('Emulation.setDeviceMetricsOverride', { ...goal.viewport, deviceScaleFactor: 1, mobile: false });
    const page = await browser.send('Page.navigate', { url });
    requireThat(!page.errorText, `could not navigate to preview: ${page.errorText}`);
    const deadline = Date.now() + START_TIMEOUT;
    let ready;
    while (Date.now() < deadline) {
        try {
            ready = await evaluate(browser, `globalThis.previewFixtureReady === true &&
                typeof globalThis.previewFeedback?.observe === 'function' && typeof globalThis.previewFeedback?.target === 'function'`);
        } catch (error) {
            if (!/execution context was destroyed|cannot find (?:default )?execution context/i.test(error.message)) throw error;
        }
        if (ready) break;
        requireThat(!report.browserErrorCount, 'browser reported runtime or resource errors before preview readiness');
        await delay(50);
    }
    requireThat(ready, 'preview ready signal/observation API unavailable');
    const first = await observe(browser);
    const runId = first.runId;
    report.runId = runId;
    report.engineVersion = first.engineVersion;
    report.build = first.build;
    report.initial = marker(first);
    report.lastObservation = first;

    for (const step of goal.steps) {
        const row = { id: step.id, status: 'error', checks: [] };
        report.steps.push(row);
        const baseline = await observe(browser, runId);
        requireThat(!report.browserErrorCount, 'browser reported runtime or resource errors before this step');
        row.baseline = marker(baseline);
        let afterSeq;
        if (step.action) {
            afterSeq = row.baseline.lastEventSeq;
            const point = await evaluate(browser, `globalThis.previewFeedback.target(${JSON.stringify(step.action.target)})`);
            requireThat(point == null || (isObject(point) && Number.isFinite(point.x) && Number.isFinite(point.y)), 'invalid click target payload');
            row.action = { ...step.action, input: 'cdp-mouse', resolved: point ?? null };
            if (!point || point.x < 0 || point.x >= goal.viewport.width || point.y < 0 || point.y >= goal.viewport.height) {
                row.status = 'failed';
                row.failure = 'click target unavailable in the viewport';
                report.diffs = [{ step: step.id, path: '$action.target', expected: step.action.target, actual: point ?? null }];
                return false;
            }
            await click(browser, point);
        }

        const stepDeadline = Date.now() + STEP_TIMEOUT;
        let passingFrames = 0;
        let lastSeenFrame = baseline.frame;
        do {
            const value = await observe(browser, runId);
            requireThat(!report.browserErrorCount, 'browser reported runtime or resource errors during this step');
            if (value.frame > lastSeenFrame) {
                lastSeenFrame = value.frame;
                report.lastObservation = value;
                row.observation = marker(value);
                row.checks = step.expect.map((check) => compare(value, check, afterSeq));
                passingFrames = row.checks.every((check) => check.passed) ? passingFrames + 1 : 0;
                if (passingFrames >= 2) {
                    row.status = 'passed';
                    break;
                }
            }
            await delay(35);
        } while (Date.now() < stepDeadline);
        if (row.status !== 'passed') {
            requireThat(row.observation, `${step.id}: no completed frame after baseline`);
            row.status = 'failed';
            report.diffs = row.checks.filter((check) => !check.passed).map((diff) => ({ step: step.id, ...diff }));
            if (!report.diffs.length) report.diffs.push({ step: step.id, path: '$observation', expected: 'two passing observations', actual: passingFrames });
            return false;
        }
    }
    requireThat(!report.browserErrorCount, 'browser reported runtime or resource errors during replay');
    return true;
}

const [urlArg, goalArg, reportArg] = process.argv.slice(2);
if (!urlArg || !goalArg || !reportArg || resolve(goalArg) === resolve(reportArg)) {
    process.stderr.write('Usage: node verify-goal.mjs <URL> <GOAL_JSON> <REPORT_JSON>; goal and report must be distinct\n');
    process.exitCode = 2;
} else {
    const report = { schemaVersion: 1, status: 'error', url: urlArg, startedAt: new Date().toISOString(), steps: [], diffs: [], diagnostics: [] };
    let browser;
    try {
        const url = new URL(urlArg);
        requireThat(['http:', 'https:'].includes(url.protocol), 'preview URL must use HTTP(S)');
        const bytes = await readFile(goalArg);
        report.goalSha256 = createHash('sha256').update(bytes).digest('hex');
        const goal = parseGoal(bytes);
        report.viewport = goal.viewport;
        browser = await openChrome(report);
        report.status = await replay(browser, url.href, goal, report) ? 'passed' : 'failed';
    } catch (error) {
        report.failure = { message: error.message, step: report.steps.at(-1)?.id ?? null };
    } finally {
        try { await browser?.close(); }
        catch (error) { report.cleanupError = error.message; }
        report.finishedAt = new Date().toISOString();
        await mkdir(dirname(resolve(reportArg)), { recursive: true });
        await writeFile(reportArg, `${JSON.stringify(report, null, 2)}\n`);
    }
    process.stdout.write(`${report.status}: ${resolve(reportArg)}\n`);
    process.exitCode = { passed: 0, failed: 1, error: 2 }[report.status];
}
