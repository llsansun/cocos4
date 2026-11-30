/*
 Copyright (c) 2019-2023 Xiamen Yaji Software Co., Ltd.

 https://www.cocos.com/

 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights to
 use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 of the Software, and to permit persons to whom the Software is furnished to do so,
 subject to the following conditions:

 The above copyright notice and this permission notice shall be included in
 all copies or substantial portions of the Software.

 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 THE SOFTWARE.
*/

/** Optional, bounded CPU submission evidence. It never certifies GPU execution. */
export interface UIRenderTraceOptions {
    maxSubmissions?: number;
    maxBatches?: number;
}

export interface UIRenderTraceLabelMesh {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    vertexCount: number;
}

export interface UIRenderTraceSubmission {
    id: number;
    nodeUuid: string;
    componentUuid: string;
    type: string;
    screenUuid: string | null;
    accessorId: number | null;
    bufferId: number | null;
    firstIndex: number | null;
    indexCount: number | null;
    materialUuid: string | null;
    effect: string | null;
    textureUuid: string | null;
    stencilStage: number | null;
    batchIds: number[];
    coverage: 'indexed' | 'empty' | 'unlinked' | 'unsupported';
    reason?: string;
    labelMesh?: UIRenderTraceLabelMesh | null;
}

export interface UIRenderTraceBatch {
    id: number;
    screenUuid: string | null;
    kind: string;
    firstIndex: number | null;
    indexCount: number | null;
    visFlags: number;
    passCount: number;
    textureHash: number;
    submittedToScene: boolean;
    submissionIds: number[];
}

export interface UIRenderTraceSnapshot {
    schemaVersion: 1;
    requestId: number;
    frame: number;
    phase: 'batcher-update-complete';
    status: 'complete' | 'aborted' | 'unsupported';
    submissions: UIRenderTraceSubmission[];
    batches: UIRenderTraceBatch[];
    limits: { maxSubmissions: number; maxBatches: number };
    truncated: boolean;
    omittedSubmissions: number;
    omittedBatches: number;
    coverage: {
        scope: 'web-batcher2d-scene-submission';
        unsupported: string[];
        cameraDraws: false;
        gpuExecution: false;
        pixelOwnership: false;
    };
    reason?: string;
}

export function resolveUIRenderTraceOptions (options: UIRenderTraceOptions = {}): Required<UIRenderTraceOptions> {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Render trace options must be an object');
    const maxSubmissions = options.maxSubmissions ?? 256;
    const maxBatches = options.maxBatches ?? 256;
    for (const value of [maxSubmissions, maxBatches]) {
        if (!Number.isInteger(value) || value < 1 || value > 1024) throw new RangeError('Render trace limits must be integers between 1 and 1024');
    }
    return { maxSubmissions, maxBatches };
}

/** @engineInternal Allocated only by an explicit one-update trace request. */
export class UIRenderTraceRecorder {
    private _submissions: UIRenderTraceSubmission[] = [];
    private _batches: UIRenderTraceBatch[] = [];
    private _submissionBuffers = new Map<UIRenderTraceSubmission, object>();
    private _batchBuffers = new Map<UIRenderTraceBatch, object>();
    private _batchObjects = new Map<object, UIRenderTraceBatch>();
    private _omittedSubmissions = 0;
    private _omittedBatches = 0;
    private _reason: string | undefined;
    private _frame = -1;

    constructor (public readonly requestId: number, private _limits: Required<UIRenderTraceOptions>) {}

    public begin (frame: number): void { this._frame = frame; }

    public wantSubmission (): boolean {
        if (this._submissions.length < this._limits.maxSubmissions) return true;
        ++this._omittedSubmissions;
        return false;
    }

    public addSubmission (record: Omit<UIRenderTraceSubmission, 'id' | 'batchIds' | 'coverage'>, buffer: object | null): void {
        const row: UIRenderTraceSubmission = { ...record, id: this._submissions.length + 1, batchIds: [],
            coverage: record.reason ? 'unsupported' : record.indexCount === 0 ? 'empty' : 'unlinked' };
        this._submissions.push(row);
        if (buffer && !record.reason) this._submissionBuffers.set(row, buffer);
    }

    public wantBatch (): boolean {
        if (this._batches.length < this._limits.maxBatches) return true;
        ++this._omittedBatches;
        return false;
    }

    public addBatch (record: Omit<UIRenderTraceBatch, 'id' | 'submissionIds' | 'submittedToScene'>, batch: object, buffer: object | null): void {
        const row: UIRenderTraceBatch = { ...record, id: this._batches.length + 1, submissionIds: [], submittedToScene: false };
        this._batches.push(row);
        this._batchObjects.set(batch, row);
        if (buffer) this._batchBuffers.set(row, buffer);
    }

    public submitBatch (batch: object): void {
        const row = this._batchObjects.get(batch);
        if (row) row.submittedToScene = true;
    }

    public abort (reason: string): void { this._reason = reason; }

    public finish (status: UIRenderTraceSnapshot['status'], reason?: string): Readonly<UIRenderTraceSnapshot> {
        for (const submission of this._submissions) {
            const buffer = this._submissionBuffers.get(submission);
            if (buffer && submission.indexCount && submission.firstIndex !== null) {
                for (const batch of this._batches) {
                    if (!batch.submittedToScene || batch.screenUuid !== submission.screenUuid || this._batchBuffers.get(batch) !== buffer || batch.firstIndex === null || batch.indexCount === null) continue;
                    if (submission.firstIndex >= batch.firstIndex && submission.firstIndex + submission.indexCount <= batch.firstIndex + batch.indexCount) {
                        submission.batchIds.push(batch.id);
                        batch.submissionIds.push(submission.id);
                        submission.coverage = 'indexed';
                    }
                }
            }
            if (submission.labelMesh) {
                Object.freeze(submission.labelMesh.min); Object.freeze(submission.labelMesh.max); Object.freeze(submission.labelMesh);
            }
            Object.freeze(submission.batchIds); Object.freeze(submission);
        }
        for (const batch of this._batches) { Object.freeze(batch.submissionIds); Object.freeze(batch); }
        const coverage: UIRenderTraceSnapshot['coverage'] = { scope: 'web-batcher2d-scene-submission',
            unsupported: ['native', 'mesh-render-data', 'custom-ia', 'middleware', 'models', 'cached-static-batches', 'camera-filtering', 'gpu-completion', 'pixel-contribution'],
            cameraDraws: false, gpuExecution: false, pixelOwnership: false };
        Object.freeze(coverage.unsupported); Object.freeze(coverage); Object.freeze(this._limits);
        const snapshot: UIRenderTraceSnapshot = { schemaVersion: 1, requestId: this.requestId, frame: this._frame,
            phase: 'batcher-update-complete', status: this._reason ? 'aborted' : status, submissions: this._submissions, batches: this._batches,
            limits: this._limits, truncated: !!(this._omittedSubmissions || this._omittedBatches),
            omittedSubmissions: this._omittedSubmissions, omittedBatches: this._omittedBatches, coverage };
        if (reason || this._reason) snapshot.reason = this._reason || reason;
        Object.freeze(snapshot.submissions); Object.freeze(snapshot.batches);
        this._submissionBuffers.clear(); this._batchBuffers.clear(); this._batchObjects.clear();
        return Object.freeze(snapshot);
    }
}
