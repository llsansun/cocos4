// Fixture-only repair adapter. Production can replace this with an agent that
// edits a candidate; the verifier and its locked goals stay independent.
export function repair({ candidate, feedback, goal }) {
    const diff = (path) => feedback.diffs.find((row) => row.path === path);
    const layout = diff('/scene/byId/menu.start/screenBounds/left');
    if (layout && typeof layout.actual === 'number' && typeof layout.expected?.value === 'number') {
        return { ...candidate, startOffsetX: candidate.startOffsetX + layout.expected.value - layout.actual };
    }
    const gate = diff('/gameplay/doorOpen');
    if (gate?.expected === false && gate.actual === true) {
        const openStep = goal.steps.find((step) => step.expect.some(({ path, equals }) => path === '/gameplay/doorOpen' && equals === true));
        const after = openStep?.expect.find(({ path }) => path === '/gameplay/collected')?.equals;
        if (Number.isInteger(after)) return { ...candidate, unlockAfter: after };
    }
    const rgba = diff('/render/samples/door/rgba');
    if (Array.isArray(rgba?.actual) && Array.isArray(rgba.expected) && rgba.expected.length === 4
        && feedback.steps.at(-1)?.id === 'third-cell') {
        return { ...candidate, openColor: rgba.expected.slice(0, 3) };
    }
    return null;
}
