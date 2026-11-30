import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

let round = 0;

// Adapts an external Agent to the same loop. The Agent only needs to respond
// with candidate JSON; it does not get a channel for supplying a pass result.
export async function repair({ candidate, feedback, goal }) {
    const dir = process.env.PREVIEW_REPAIR_MAILBOX;
    if (!dir || !isAbsolute(dir)) throw new Error('PREVIEW_REPAIR_MAILBOX must be an absolute path to a new, empty directory');
    const step = ++round;
    const requestId = randomUUID();
    const { runId, goalSha256, build, diffs, lastObservation } = feedback;
    const observation = lastObservation && {
        frame: lastObservation.frame, scene: lastObservation.scene.byId, gameplay: lastObservation.gameplay,
        events: lastObservation.events.slice(-12), render: lastObservation.render,
    };
    await writeFile(join(dir, `request-${step}.json`), JSON.stringify({
        schemaVersion: 1, requestId, candidate, goal, feedback: { runId, goalSha256, build, diffs, observation },
    }, null, 2), { flag: 'wx', mode: 0o600 });
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        let bytes;
        try { bytes = await readFile(join(dir, `response-${step}.json`)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (bytes) {
            if (bytes.length > 65536) throw new Error('Agent response exceeds 64 KiB');
            const response = JSON.parse(bytes);
            if (response.requestId !== requestId) throw new Error(`Response ${step} belongs to a different repair request`);
            if (response.candidate === null) return null;
            if (!response.candidate || typeof response.candidate !== 'object' || Array.isArray(response.candidate)) {
                throw new Error(`Response ${step} must contain a candidate JSON object`);
            }
            return response.candidate;
        }
        await delay(250);
    }
    return null;
}
