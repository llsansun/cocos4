import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';

const VIEWPORT = { width: 960, height: 640, deviceScaleFactor: 1, mobile: false };
const TIMEOUT_MS = 15000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const DOOR_RGB = { closed: [54, 65, 85], open: [51, 232, 207] };
const DOOR_COLOR_TOLERANCE = 12;

async function findChrome() {
    const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] :
        process.platform === 'darwin' ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ] : process.platform === 'win32' ? [
            ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
                .filter(Boolean).map((base) => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')),
        ] : [
            '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
        ];
    for (const candidate of candidates) {
        try {
            await access(candidate, constants.X_OK);
            return candidate;
        } catch { /* Try the next installed browser. */ }
    }
    throw new Error('Chrome was not found. Set CHROME_PATH to the executable.');
}

function waitForSocket(ws) {
    return new Promise((resolveOpen, rejectOpen) => {
        const timer = setTimeout(() => rejectOpen(new Error('Chrome DevTools connection timed out')), TIMEOUT_MS);
        ws.addEventListener('open', () => {
            clearTimeout(timer);
            resolveOpen();
        }, { once: true });
        ws.addEventListener('error', (event) => {
            clearTimeout(timer);
            rejectOpen(new Error(`Chrome DevTools connection failed: ${event.message ?? 'WebSocket error'}`));
        }, { once: true });
    });
}

class DevTools {
    #socket;
    #pending = new Map();
    #id = 0;

    constructor(url, onEvent) {
        const socket = new WebSocket(url);
        this.#socket = socket;
        this.ready = waitForSocket(socket);
        socket.addEventListener('message', ({ data }) => {
            const packet = JSON.parse(data);
            if (packet.id !== undefined) {
                const request = this.#pending.get(packet.id);
                if (!request) return;
                clearTimeout(request.timer);
                this.#pending.delete(packet.id);
                if (packet.error) request.reject(new Error(`${request.method}: ${packet.error.message}`));
                else request.resolve(packet.result);
            } else {
                onEvent(packet.method, packet.params);
            }
        });
        socket.addEventListener('close', () => this.#rejectPending('Chrome DevTools closed'));
        socket.addEventListener('error', () => this.#rejectPending('Chrome DevTools connection failed'));
    }

    #rejectPending(reason) {
        for (const request of this.#pending.values()) {
            clearTimeout(request.timer);
            request.reject(new Error(`${request.method}: ${reason}`));
        }
        this.#pending.clear();
    }

    async send(method, params = {}) {
        await this.ready;
        const id = ++this.#id;
        return new Promise((resolveRequest, rejectRequest) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                rejectRequest(new Error(`${method}: timed out`));
            }, TIMEOUT_MS);
            this.#pending.set(id, { method, timer, resolve: resolveRequest, reject: rejectRequest });
            try {
                this.#socket.send(JSON.stringify({ id, method, params }));
            } catch (error) {
                clearTimeout(timer);
                this.#pending.delete(id);
                rejectRequest(error);
            }
        });
    }

    close() {
        this.#socket.close();
        this.#rejectPending('browser is closing');
    }
}

async function waitFor(description, probe) {
    const deadline = Date.now() + TIMEOUT_MS;
    do {
        const result = await probe();
        if (result !== null && result !== undefined && result !== false) return result;
        await delay(35);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${description}`);
}

async function devToolsPort(profile, child, spawnProblem) {
    return waitFor('Chrome debugging port', async () => {
        if (spawnProblem()) throw spawnProblem();
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`Chrome exited at startup (${child.exitCode ?? child.signalCode})`);
        }
        try {
            const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
            return /^\d+$/.test(port) ? Number(port) : null;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            return null;
        }
    });
}

async function stopChrome(child) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolveExit) => child.once('exit', () => resolveExit(true)));
    child.kill();
    if (await Promise.race([exited, delay(2000, false, { ref: false })])) return;
    child.kill('SIGKILL');
    await Promise.race([exited, delay(2000, false, { ref: false })]);
}

async function evaluate(cdp, expression) {
    const evaluation = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (evaluation.exceptionDetails) {
        const exception = evaluation.exceptionDetails;
        throw new Error(exception.exception?.description ?? exception.text);
    }
    return evaluation.result.value;
}

function snapshot(cdp) {
    return evaluate(cdp, 'globalThis.previewFeedback.inspect()');
}

const gameplayEquals = (state, phase, collected, doorOpen) =>
    state.gameplay.phase === phase && state.gameplay.collected === collected && state.gameplay.doorOpen === doorOpen;

function checkSnapshot(snap, runId) {
    assert(snap && typeof snap === 'object', 'runtime inspect did not return a snapshot');
    assert.equal(typeof snap.runId, 'string', 'snapshot must carry a runId');
    assert(snap.runId.length > 0, 'snapshot runId must be non-empty');
    if (runId !== undefined) assert.equal(snap.runId, runId, 'runtime was replaced during this replay');
    assert(Number.isInteger(snap.frame) && snap.frame >= 0, 'invalid frame counter');
    assert(snap.scene != null && snap.gameplay && snap.events != null && snap.render != null,
        'runtime inspect is missing scene/gameplay/events/render');
    return snap;
}

function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Chrome emits non-interlaced, 8-bit RGB/RGBA PNGs. Decode samples from the actual
// screenshot, never the game's authored paint values or a second render target.
function pngSample(png, x, y) {
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const colorType = png[25];
    const bytesPerPixel = colorType === 2 ? 3 : colorType === 6 ? 4 : 0;
    assert(png[24] === 8 && bytesPerPixel && png[28] === 0, 'unsupported Chrome PNG encoding');
    assert(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < width && y >= 0 && y < height,
        `visual probe outside screenshot: (${x}, ${y})`);
    const idats = [];
    for (let offset = 8; offset + 12 <= png.length;) {
        const length = png.readUInt32BE(offset);
        const type = png.toString('ascii', offset + 4, offset + 8);
        const next = offset + length + 12;
        assert(next <= png.length, 'truncated Chrome PNG chunk');
        if (type === 'IDAT') idats.push(png.subarray(offset + 8, next - 4));
        offset = next;
        if (type === 'IEND') break;
    }
    const stride = width * bytesPerPixel;
    const filtered = inflateSync(Buffer.concat(idats), { maxOutputLength: (stride + 1) * height });
    assert.equal(filtered.length, (stride + 1) * height, 'invalid Chrome PNG scanline length');
    let previous = Buffer.alloc(stride);
    let current = Buffer.alloc(stride);
    for (let row = 0; row <= y; row++) {
        const offset = row * (stride + 1);
        const filter = filtered[offset];
        assert(filter <= 4, 'invalid Chrome PNG scanline filter');
        for (let i = 0; i < stride; i++) {
            const left = i >= bytesPerPixel ? current[i - bytesPerPixel] : 0;
            const up = previous[i];
            const upperLeft = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;
            const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up :
                filter === 3 ? (left + up) >>> 1 : paeth(left, up, upperLeft);
            current[i] = filtered[offset + i + 1] + predictor;
        }
        [current, previous] = [previous, current];
    }
    return Array.from(previous.subarray(x * bytesPerPixel, x * bytesPerPixel + 3));
}

async function run(url, outputDir) {
    await mkdir(outputDir, { recursive: true });
    const evidence = {
        version: 1, url, startedAt: new Date().toISOString(), viewport: VIEWPORT,
        status: 'failed', assertions: [], screenshots: [], inputs: [], visualAssertions: [], diagnostics: [],
    };
    let profile;
    let child;
    let cdp;
    let spawnError;
    let stderrTail = '';
    let runId;
    let activeStep = 'startup';

    function recordDiagnostic(domain, level, text) {
        if (evidence.diagnostics.length < 200) {
            evidence.diagnostics.push({ domain, level, text, step: activeStep });
        } else {
            evidence.diagnosticsTruncated = true;
        }
        if (level === 'error') evidence.errorCount = (evidence.errorCount ?? 0) + 1;
    }

    function onEvent(method, params) {
        if (method === 'Runtime.exceptionThrown') {
            const details = params.exceptionDetails;
            recordDiagnostic('page', 'error', details.exception?.description ?? details.text);
        } else if (method === 'Runtime.consoleAPICalled' && ['warning', 'error', 'assert'].includes(params.type)) {
            recordDiagnostic('console', params.type === 'warning' ? 'warning' : 'error', params.args.map((arg) =>
                String(arg.value ?? arg.description ?? arg.unserializableValue ?? arg.type)).join(' '));
        } else if (method === 'Log.entryAdded' && ['warning', 'error'].includes(params.entry.level)) {
            const { source, level, text, url: logUrl } = params.entry;
            if (source === 'network' && /\/favicon\.ico(?:[?#]|$)/.test(logUrl ?? '')) return;
            recordDiagnostic(`browser:${source}`, source === 'rendering' && /GL_INVALID_|GL_OUT_OF_MEMORY/.test(text) ? 'error' : level, text);
        }
    }

    const assertion = (name, state) => {
        evidence.assertions.push({ name, frame: state.frame, state });
        return state;
    };

    async function click(id) {
        const before = checkSnapshot(await snapshot(cdp), runId);
        const point = await evaluate(cdp, `globalThis.previewFeedback.target(${JSON.stringify(id)})`);
        assert(point && Number.isFinite(point.x) && Number.isFinite(point.y), `runtime target unavailable: ${id}`);
        const { x, y } = point;
        assert(x >= 0 && x < VIEWPORT.width && y >= 0 && y < VIEWPORT.height, `target is outside viewport: ${id}`);
        evidence.inputs.push({ id, x, y, mode: 'cdp-mouse', runId, frameBefore: before.frame });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse' });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'mouse' });
        return before.frame;
    }

    async function expectState(label, minFrame, phase, collected, doorOpen) {
        let last;
        try {
            const state = await waitFor(label, async () => {
                last = checkSnapshot(await snapshot(cdp), runId);
                return last.frame > minFrame && gameplayEquals(last, phase, collected, doorOpen) ? last : null;
            });
            return assertion(label, state);
        } catch (error) {
            if (last) evidence.lastSnapshot = last;
            evidence.expectedState = { phase, collected, doorOpen };
            throw error;
        }
    }

    async function screenshot(label, expected) {
        await evaluate(cdp, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        const before = checkSnapshot(await snapshot(cdp), runId);
        const { phase, collected, doorOpen } = expected.gameplay;
        assert(gameplayEquals(before, phase, collected, doorOpen), `${label} changed before screenshot`);
        const response = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
        const png = Buffer.from(response.data, 'base64');
        assert(png.subarray(0, 8).equals(PNG_SIGNATURE), 'Chrome capture is not a PNG');
        const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        assert.deepEqual(size, { width: VIEWPORT.width, height: VIEWPORT.height }, 'capture size differs from viewport');
        const file = `${label}.png`;
        await writeFile(join(outputDir, file), png);
        const after = checkSnapshot(await snapshot(cdp), runId);
        assert(after.frame >= before.frame && gameplayEquals(after, phase, collected, doorOpen), `${label} changed during screenshot`);
        assert.equal(after.scene.generation, before.scene.generation, `${label} changed scene during screenshot`);
        evidence.screenshots.push({ file, ...size, runId, sceneGeneration: before.scene.generation,
            source: 'chrome-compositor', frameBefore: before.frame, frameAfter: after.frame,
            sha256: createHash('sha256').update(png).digest('hex') });
        return { png, state: after, receipt: evidence.screenshots.at(-1) };
    }

    function checkDoorColor(capture, door) {
        const point = capture.state.render.regions?.door;
        assert(point && Number.isFinite(point.x) && Number.isFinite(point.y), 'snapshot omitted door sample coordinates');
        const x = Math.floor(point.x);
        const y = Math.floor(point.y);
        const actual = pngSample(capture.png, x, y);
        const expected = DOOR_RGB[door];
        const passed = expected.every((channel, index) => Math.abs(channel - actual[index]) <= DOOR_COLOR_TOLERANCE);
        const screenshot = capture.receipt.file;
        evidence.visualAssertions.push({ name: `door is visually ${door}`, screenshot, x, y, expected, actual,
            tolerancePerChannel: DOOR_COLOR_TOLERANCE, passed });
        assert(passed, `${screenshot}: expected ${door} door RGB ${expected}; observed ${actual}`);
    }

    try {
        const chrome = await findChrome();
        profile = await mkdtemp(join(tmpdir(), 'cocos-preview-feedback-'));
        const softwareGpu = process.env.PREVIEW_SOFTWARE_GPU === '1';
        evidence.browserGraphics = softwareGpu ? 'swiftshader-requested' : 'chrome-default';
        child = spawn(chrome, [
            '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
            '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
            '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
            '--force-color-profile=srgb',
            `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
            ...(softwareGpu ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
            'about:blank',
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        child.on('error', (error) => { spawnError = error; });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-5000); });
        const port = await devToolsPort(profile, child, () => spawnError);
        const endpoint = `http://127.0.0.1:${port}`;
        const browserInfo = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        assert(browserInfo.ok, `Chrome version request failed: ${browserInfo.status}`);
        evidence.browser = (await browserInfo.json()).Browser;
        const openTarget = await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(TIMEOUT_MS) });
        assert(openTarget.ok, `Chrome target request failed: ${openTarget.status}`);
        cdp = new DevTools((await openTarget.json()).webSocketDebuggerUrl, onEvent);
        await Promise.all([cdp.send('Page.enable'), cdp.send('Runtime.enable'), cdp.send('Log.enable')]);
        await cdp.send('Emulation.setDeviceMetricsOverride', VIEWPORT);

        activeStep = 'menu';
        const navigation = await cdp.send('Page.navigate', { url });
        assert(!navigation.errorText, `navigation failed: ${navigation.errorText}`);
        await waitFor('fixture ready', () => {
            const failure = evidence.diagnostics.find(({ domain, level }) => domain === 'page' && level === 'error');
            if (failure) throw new Error(`Preview startup failed: ${failure.text}`);
            return evaluate(cdp,
                'globalThis.previewFixtureReady === true && !!globalThis.previewFeedback && !!document.querySelector("#GameCanvas")');
        });
        const first = checkSnapshot(await snapshot(cdp));
        runId = first.runId;
        evidence.runId = runId;
        evidence.engine = { version: first.engineVersion, build: first.build, renderer: first.render.backend };
        assert.equal(first.render.backend, 'WEBGL2', 'fixture must run with WebGL2');
        const menu = await expectState('menu ready', -1, 'menu', 0, false);
        await screenshot('menu', menu);

        activeStep = 'start';
        const started = await expectState('start opens gameplay', await click('menu.start'), 'playing', 0, false);
        const playing = await screenshot('playing', started);
        checkDoorColor(playing, 'closed');

        activeStep = 'collect';
        await expectState('first collect keeps door closed', await click('game.collect'), 'playing', 1, false);
        await expectState('second collect keeps door closed', await click('game.collect'), 'playing', 2, false);
        const won = await expectState('third collect opens door and wins', await click('game.collect'), 'won', 3, true);
        const victory = await screenshot('won', won);
        assert.notEqual(victory.receipt.sha256, playing.receipt.sha256, 'playing and won browser frames are identical');
        checkDoorColor(victory, 'open');

        activeStep = 'restart';
        const restarted = await expectState('restart resets collection and closes the door', await click('game.restart'), 'playing', 0, false);
        checkDoorColor(await screenshot('restart', restarted), 'closed');
        const businessKinds = new Set(['round-started', 'energy-collected', 'portal-opened', 'round-reset']);
        const recorded = restarted.events.filter((event) => businessKinds.has(event.kind));
        assert.deepEqual(recorded.map(({ kind, collected }) => [kind, collected ?? null]), [
            ['round-started', null], ['energy-collected', 1], ['energy-collected', 2],
            ['energy-collected', 3], ['portal-opened', 3], ['round-reset', null],
        ], 'gameplay event stream does not match the replay');
        evidence.gameplayEvents = recorded;
        assert.equal(evidence.errorCount ?? 0, 0, 'browser reported errors; see evidence.json diagnostics');
        evidence.status = 'passed';
    } catch (error) {
        evidence.failure = { step: activeStep, message: error.message };
        if (evidence.lastSnapshot && cdp) {
            try { await screenshot('failure', evidence.lastSnapshot); }
            catch (captureError) { evidence.failure.capture = captureError.message; }
        }
        if (stderrTail) evidence.browserStderrTail = stderrTail;
        throw error;
    } finally {
        try {
            cdp?.close();
            await stopChrome(child);
            if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        } finally {
            evidence.finishedAt = new Date().toISOString();
            await writeFile(join(outputDir, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
            const last = evidence.lastSnapshot ?? evidence.assertions.at(-1)?.state;
            const lastVisual = evidence.visualAssertions.at(-1);
            const feedback = {
                schemaVersion: 1,
                status: evidence.status, runId: evidence.runId, engine: evidence.engine,
                failure: evidence.failure && {
                    ...evidence.failure,
                    kind: lastVisual?.passed === false ? 'image-assertion' : evidence.expectedState
                        ? 'gameplay-assertion' : 'preview-or-tool-error',
                },
                gameplay: last && { expected: evidence.expectedState, observed: last.gameplay,
                    passedChecks: evidence.assertions.map(({ name }) => name) },
                scene: last && { name: last.scene.tree?.name, generation: last.scene.generation, tree: 'evidence.json' },
                lastInput: evidence.inputs.at(-1), recentEvents: last?.events.slice(-8),
                render: last?.render, visuals: evidence.visualAssertions, screenshots: evidence.screenshots,
                errors: evidence.diagnostics.filter(({ level }) => level === 'error').slice(0, 8),
                details: 'evidence.json',
            };
            await writeFile(join(outputDir, 'feedback.json'), `${JSON.stringify(feedback, null, 2)}\n`);
        }
    }
    return evidence;
}

try {
    const [rawUrl, output] = process.argv.slice(2);
    assert(rawUrl && output, 'Usage: node smoke.mjs <http(s)://fixture-url> <evidence-directory>');
    const url = new URL(rawUrl);
    assert(['http:', 'https:'].includes(url.protocol), 'fixture URL must use HTTP or HTTPS');
    const evidence = await run(url.href, resolve(output));
    process.stdout.write(`${evidence.status}: ${join(resolve(output), 'evidence.json')}\n`);
} catch (error) {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
}
