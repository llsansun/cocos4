import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const dataText = (value) => `${JSON.stringify(value, null, 2)}\n`;
const verifyScript = fileURLToPath(new URL('./verify-goal.mjs', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
    return value;
}

// The verifier never receives a writable candidate URL or a goal from the game.
// The fixture serves one immutable document per candidate hash, on loopback.
async function serve(root, candidates) {
    const server = createServer(async (req, res) => {
        const respond = (status, type, body = '') => {
            res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            res.end(body);
        };
        try {
            if (req.method !== 'GET') return respond(405, 'text/plain');
            const url = new URL(req.url, 'http://127.0.0.1');
            if (url.pathname === '/favicon.ico') return respond(204, 'text/plain');
            const candidate = /^\/__candidate\/([a-f0-9]{64})\.json$/.exec(url.pathname);
            if (candidate) {
                const bytes = candidates.get(candidate[1]);
                return bytes ? respond(200, 'application/json', bytes) : respond(404, 'text/plain');
            }
            const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
            const file = await realpath(resolve(root, `.${pathname}`));
            if (!file.startsWith(`${root}${sep}`) || !types[extname(file)]) return respond(404, 'text/plain');
            return respond(200, types[extname(file)], await readFile(file));
        } catch {
            respond(404, 'text/plain');
        }
    });
    await new Promise((ready, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', ready);
    });
    return { base: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((done) => server.close(done)) };
}

async function iterate({ root, goalPath, seedPath, repairPath, output, maxRounds }) {
    const goalBytes = await readFile(goalPath);
    const goalSha256 = digest(goalBytes);
    const goal = JSON.parse(goalBytes);
    let candidate = JSON.parse(await readFile(seedPath, 'utf8'));
    const { repair } = await import(pathToFileURL(resolve(repairPath)).href);
    if (typeof repair !== 'function') throw new Error('Repair module must export repair({candidate, feedback, goal})');
    const candidates = new Map();
    const session = await serve(await realpath(root), candidates);
    const goalFile = resolve(output, 'goal.locked.json');
    const log = { schemaVersion: 1, goalSha256, maxRounds, status: 'error', rounds: [] };
    try {
        await writeFile(goalFile, goalBytes, { flag: 'wx' });
        for (let round = 1; round <= maxRounds; round++) {
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('Candidate must be a JSON object');
            const bytes = dataText(canonical(candidate));
            if (bytes.length > 65536) throw new Error('Candidate exceeds the fixture size limit');
            const id = digest(bytes);
            if (candidates.has(id)) { log.status = 'stopped'; log.reason = 'candidate-repeated'; break; }
            candidates.set(id, bytes);
            const candidateFile = resolve(output, `round-${round}.candidate.json`);
            const reportFile = resolve(output, `round-${round}.report.json`);
            await writeFile(candidateFile, bytes, { flag: 'wx' });
            const url = new URL(session.base);
            url.searchParams.set('candidate', id);
            let exit = 0;
            try { await exec(process.execPath, [verifyScript, url.href, goalFile, reportFile], { timeout: 60000 }); }
            catch (error) { exit = error.code ?? -1; }
            const report = JSON.parse(await readFile(reportFile, 'utf8'));
            const row = { round, candidateId: id, status: report.status,
                candidate: `round-${round}.candidate.json`, report: `round-${round}.report.json` };
            log.rounds.push(row);
            if (report.goalSha256 !== goalSha256 || digest(await readFile(goalFile)) !== goalSha256) throw new Error('Goal changed during iteration');
            if (report.status === 'error' && exit === 2) { log.reason = 'verification-infrastructure'; break; }
            if ((report.candidateId ?? report.build?.candidateId ?? report.runtime?.build?.candidateId) !== id) throw new Error('Verifier observed the wrong candidate');
            if (report.status === 'passed' && exit === 0) {
                log.status = 'passed';
                log.finalCandidate = row.candidate;
                break;
            }
            if (report.status !== 'failed' || exit !== 1) throw new Error('Verifier status and exit code disagree');
            if (round === maxRounds) { log.status = 'stopped'; log.reason = 'round-budget'; break; }
            const next = await repair({ candidate: JSON.parse(bytes), feedback: report, goal: structuredClone(goal) });
            if (next == null) { log.status = 'stopped'; log.reason = 'repair-unavailable'; break; }
            candidate = next;
        }
    } catch (error) {
        log.reason = error.message;
    } finally {
        await session.close();
        await writeFile(resolve(output, 'iteration.json'), dataText(log));
    }
    return log;
}

try {
    const [root, goalPath, seedPath, repairPath, outputArg, limit = '6'] = process.argv.slice(2);
    const maxRounds = Number(limit);
    if (!root || !goalPath || !seedPath || !repairPath || !outputArg || !Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 20) {
        throw new Error('Usage: node iterate-goal.mjs WEB_ROOT GOAL_JSON INITIAL_JSON REPAIR_MJS NEW_OUTPUT_DIR [MAX_ROUNDS:1-20]');
    }
    const output = resolve(outputArg);
    await mkdir(output);
    const log = await iterate({ root, goalPath, seedPath, repairPath, output, maxRounds });
    console.log(`${log.status} after ${log.rounds.length} round(s)${log.reason ? `: ${log.reason}` : ''} — ${resolve(output, 'iteration.json')}`);
    process.exitCode = log.status === 'passed' ? 0 : log.status === 'stopped' ? 1 : 2;
} catch (error) {
    console.error(error.message);
    process.exitCode = 2;
}
