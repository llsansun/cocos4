import { UIRenderTraceRecorder, resolveUIRenderTraceOptions } from '../../cocos/2d/renderer/batcher-2d-trace';
import type { UIRenderTraceSubmission } from '../../cocos/2d/renderer/batcher-2d-trace';

// CPU trace contracts only: these do not simulate GPU visibility or completion.
function submission (firstIndex: number, name = 'label'): Omit<UIRenderTraceSubmission, 'id' | 'batchIds' | 'coverage'> {
    return { nodeUuid: `node-${name}`, componentUuid: `comp-${name}`, type: 'cc.Label', screenUuid: 'canvas',
        accessorId: 1, bufferId: 0, firstIndex, indexCount: 6, materialUuid: 'material', effect: 'builtin-sprite',
        textureUuid: 'font', stencilStage: 0, labelMesh: { min: { x: -10, y: -5, z: 0 }, max: { x: 10, y: 5, z: 0 }, vertexCount: 4 } };
}
const batch = (firstIndex: number, indexCount: number, screenUuid = 'canvas') => ({ screenUuid, kind: 'static-vb', firstIndex, indexCount,
    visFlags: 1, passCount: 1, textureHash: 10 });

test('links actual component ranges to a scene-submitted aggregate batch and preserves immutable same-update Label geometry', () => {
    const trace = new UIRenderTraceRecorder(3, resolveUIRenderTraceOptions());
    trace.begin(42);
    const buffer = {}, actualBatch = {};
    expect(trace.wantSubmission()).toBe(true); trace.addSubmission(submission(0, 'first'), buffer);
    expect(trace.wantSubmission()).toBe(true); trace.addSubmission(submission(6, 'second'), buffer);
    expect(trace.wantBatch()).toBe(true); trace.addBatch(batch(0, 12), actualBatch, buffer);
    trace.submitBatch(actualBatch);
    const result = trace.finish('complete');
    expect(result).toMatchObject({ requestId: 3, frame: 42, phase: 'batcher-update-complete', status: 'complete', truncated: false });
    expect(result.submissions.map(row => [row.componentUuid, row.firstIndex, row.indexCount, row.coverage, row.batchIds]))
        .toEqual([['comp-first', 0, 6, 'indexed', [1]], ['comp-second', 6, 6, 'indexed', [1]]]);
    expect(result.batches[0]).toMatchObject({ firstIndex: 0, indexCount: 12, submittedToScene: true, submissionIds: [1, 2] });
    expect(result.submissions[0].labelMesh).toEqual({ min: { x: -10, y: -5, z: 0 }, max: { x: 10, y: 5, z: 0 }, vertexCount: 4 });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.submissions[0].labelMesh!.min)).toBe(true);
    expect(result.coverage).toMatchObject({ gpuExecution: false, pixelOwnership: false, cameraDraws: false });
});

test('never attributes by numerical offsets alone across buffers, screens or a batch not submitted to the scene', () => {
    const trace = new UIRenderTraceRecorder(1, resolveUIRenderTraceOptions()); trace.begin(9);
    const buffer = {}, unsubmitted = {}, otherBuffer = {}, otherScreen = {};
    trace.addSubmission(submission(0), buffer);
    trace.addBatch(batch(0, 6), unsubmitted, buffer);
    trace.addBatch(batch(0, 6), otherBuffer, {}); trace.submitBatch(otherBuffer);
    trace.addBatch(batch(0, 6, 'other-canvas'), otherScreen, buffer); trace.submitBatch(otherScreen);
    const result = trace.finish('complete');
    expect(result.submissions[0]).toMatchObject({ coverage: 'unlinked', batchIds: [] });
    expect(result.batches.every(row => !row.submissionIds.length)).toBe(true);
});

test('keeps unsupported and empty paths distinct from a captured submitted range', () => {
    const trace = new UIRenderTraceRecorder(1, resolveUIRenderTraceOptions()); trace.begin(10);
    const buffer = {}, b = {};
    trace.addSubmission({ ...submission(0), reason: 'mesh-render-data' }, buffer);
    trace.addSubmission({ ...submission(6), indexCount: 0 }, buffer);
    trace.addBatch(batch(0, 12), b, buffer); trace.submitBatch(b);
    const result = trace.finish('complete');
    expect(result.submissions.map(row => row.coverage)).toEqual(['unsupported', 'empty']);
    expect(result.submissions[0].batchIds).toEqual([]);
});

test('applies explicit bounded capture limits without claiming omitted submissions or batches', () => {
    const trace = new UIRenderTraceRecorder(1, resolveUIRenderTraceOptions({ maxSubmissions: 1, maxBatches: 1 })); trace.begin(11);
    if (trace.wantSubmission()) trace.addSubmission(submission(0), {});
    expect(trace.wantSubmission()).toBe(false);
    if (trace.wantBatch()) trace.addBatch(batch(0, 6), {}, {});
    expect(trace.wantBatch()).toBe(false);
    const result = trace.finish('complete');
    expect(result).toMatchObject({ truncated: true, omittedSubmissions: 1, omittedBatches: 1 });
    expect(result.submissions).toHaveLength(1); expect(result.batches).toHaveLength(1);
});

test('validates empty/default and unsafe/null limits before starting capture', () => {
    expect(resolveUIRenderTraceOptions()).toEqual({ maxSubmissions: 256, maxBatches: 256 });
    expect(resolveUIRenderTraceOptions({})).toEqual({ maxSubmissions: 256, maxBatches: 256 });
    for (const options of [null, [], { maxSubmissions: 0 }, { maxBatches: -1 }, { maxBatches: 1025 }, { maxSubmissions: NaN }, { maxSubmissions: Infinity }, { maxSubmissions: 1.5 }]) {
        expect(() => resolveUIRenderTraceOptions(options as any)).toThrow();
    }
});

test('reports aborted instrumentation and native unsupported requests without certifying drawing', () => {
    const trace = new UIRenderTraceRecorder(1, resolveUIRenderTraceOptions()); trace.begin(12); trace.abort('reentrant-batcher-update');
    expect(trace.finish('complete')).toMatchObject({ frame: 12, status: 'aborted', reason: 'reentrant-batcher-update' });
    const native = new UIRenderTraceRecorder(2, resolveUIRenderTraceOptions()); native.begin(13);
    expect(native.finish('unsupported', 'native-batcher-not-instrumented')).toMatchObject({ status: 'unsupported', submissions: [], batches: [] });
});
