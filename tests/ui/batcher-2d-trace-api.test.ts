import { Batcher2D } from '../../cocos/2d/renderer/batcher-2d';
import { director } from '../../cocos/game/director';
import type { Root } from '../../cocos/root';

// API lifecycle against the real Batcher2D class; no GPU drawing is asserted.
const create = () => new Batcher2D(director.root as Root);

test('disabled updates create no trace and requested evidence survives normal batch reset', () => {
    const batcher = create();
    batcher.update();
    expect(batcher.readRenderTrace(1)).toBeNull();
    expect((batcher as any)._renderTrace).toBeNull();
    expect((batcher as any)._nextRenderTrace).toBeNull();
    const id = batcher.requestRenderTrace({});
    expect(batcher.readRenderTrace(id)).toBeNull();
    expect(() => batcher.requestRenderTrace()).toThrow(/pending/);
    const frame = director.getTotalFrames();
    batcher.update();
    const snapshot = batcher.readRenderTrace(id);
    expect(snapshot).toMatchObject({ requestId: id, frame, status: 'complete', submissions: [], batches: [] });
    batcher.reset();
    expect(batcher.readRenderTrace(id)).toBe(snapshot);
    const next = batcher.requestRenderTrace();
    expect(next).toBeGreaterThan(id);
    expect(batcher.readRenderTrace(id)).toBeNull();
    expect(batcher.readRenderTrace(next)).toBeNull();
});

test('rejects a new request during update without modifying the active request', () => {
    const batcher = create();
    const screen = { enabledInHierarchy: true, node: { uuid: 'screen', siblingIndex: 0 }, _getRenderScene: () => ({}) };
    batcher.addScreen(screen as any);
    const id = batcher.requestRenderTrace();
    batcher.walk = () => { expect(() => batcher.requestRenderTrace()).toThrow(/updating/); };
    batcher.update();
    expect(batcher.readRenderTrace(id)?.status).toBe('complete');
});

test('retains the original rendering exception and exposes an aborted update', () => {
    const batcher = create();
    const screen = { enabledInHierarchy: true, node: { uuid: 'screen', siblingIndex: 0 }, _getRenderScene: () => ({}) };
    batcher.addScreen(screen as any);
    const failure = new Error('original-render-failure');
    batcher.walk = () => { throw failure; };
    const id = batcher.requestRenderTrace();
    expect(() => batcher.update()).toThrow(failure);
    expect(batcher.readRenderTrace(id)).toMatchObject({ status: 'aborted', reason: 'batcher-update-threw' });
    expect(() => batcher.requestRenderTrace()).not.toThrow();
});
