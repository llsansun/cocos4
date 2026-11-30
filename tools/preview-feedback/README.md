# Cocos4 preview feedback experiment

This development-only Web fixture exercises the Cocos game, input, UI and WebGL2 render paths from the **current engine checkout**. It does not require an old CLI distribution or the private PinK preview host. The fixture uses repository test Effect definitions and a programmatically authored 2D scene to bootstrap without a Creator project. Nothing is exported as a public engine API or added to a shipped game.

The browser driver sends mouse input to the running canvas. The runtime probe reads the actual scene tree, screen bounds, selected component properties, gameplay state, interaction events and WebGL draw statistics. The structured goal runner verifies these values and numeric framebuffer samples without generating screenshots.

## Structured goal and repair loop (no screenshots)

`portal.goal.json` specifies an ordered replay and its expectations. A check reads a JSON Pointer (e.g. `/scene/byId/menu.start/screenBounds/left`) or a simple dotted path. Checks can require exact equality, a numeric tolerance, or an event matching declared fields. Event checks after an action only consider newly observed events. Each step must satisfy the checks on two successive observations.

`previewFeedback.observe()` waits for a newly rendered frame and returns a read-only snapshot:

| Data | Examples | What it proves |
| --- | --- | --- |
| `scene.tree`, `scene.byId` | Activation, component types, label text, whether a button is interactable, CSS-pixel bounds | The engine's scene and projected layout. Bounds alone do not prove visibility or successful hit testing. |
| `gameplay`, `events` | Energy count, door state, actual button hits and game events | What happened after real browser input. Business state is exported explicitly by the project. |
| `render` | Backend, canvas size, draw counters and declared color samples | The exact RGBA8 at the sampled points in the WebGL2 game canvas. It is not a screenshot or a reading of the authored material color. |

The probe reads the game canvas's default framebuffer on demand in the post-draw hook, before yielding to the browser, and restores the GL read and pack bindings. Each sample carries a frame number and scene generation. If a sample is unavailable, it has no RGBA value and cannot satisfy an RGBA check. This measures the declared points, not every screen pixel, HTML overlays, artistic intent, or the output of a different graphics backend.

```sh
node tools/preview-feedback/prepare.mjs /tmp/cocos-goal-web
PREVIEW_SOFTWARE_GPU=1 node tools/preview-feedback/iterate-goal.mjs \
  /tmp/cocos-goal-web \
  tools/preview-feedback/portal.goal.json \
  tools/preview-feedback/portal.initial.json \
  tools/preview-feedback/portal-repair.mjs \
  /tmp/cocos-goal-results 6
```

The output directory must be new. The runner starts a local server, tests each candidate in a fresh browser session, and records the locked goal, candidate files, diffs, and `iteration.json`. It stops on success, an infrastructure failure, a repeated candidate, a missing repair, or its iteration budget. It checks both the goal hash and the identity of the candidate actually loaded by the preview.

The included repair module is deliberately fixture-specific: it adjusts the start button offset, the required cell count and the rendered open color in response to observed diffs. To let a real Agent propose candidates instead, set `PREVIEW_REPAIR_MAILBOX` to a fresh private directory and use `mailbox-repair.mjs` in place of `portal-repair.mjs`. The Agent reads `request-N.json` and writes `response-N.json` atomically (write to a temporary file, then rename) with `{ "requestId": "<copied request ID>", "candidate": { ... } }`. Returning a null candidate or timing out stops the loop without claiming success. The Agent cannot mark the result as passed; only the frozen goal and browser verification determine that. The demo does not invoke a model by itself or edit arbitrary game source.

Independent use of `verify-goal.mjs URL GOAL_JSON REPORT_JSON` accepts a compatible running preview and writes per-step expected/observed values, the latest structured scene, and diagnostics without creating images.

## Isolated Cocos4 source candidates

`run-engine-repair.mjs` runs the same CLI observation and edit protocol against a copy of the current Cocos4 source, including local changes. A baseline must fail at the named render assertion after passing every earlier step. Only then does the CLI send the evidence and the allowed source files to the Agent. The following spec reproduces the Label geometry gap with fixture paths relative to the engine checkout. Use a new output path for each run.

```json
{
  "schemaVersion": 1,
  "engine": ".",
  "cliRoot": "../cocos-cli",
  "fixture": "tools/preview-feedback/ui-world",
  "goal": "tools/preview-feedback/ui-world/cli.goal.json",
  "output": "/tmp/cocos-label-repair-01",
  "editableFiles": ["cocos/2d/renderer/batcher-2d.ts", "cocos/2d/renderer/batcher-2d-trace.ts"],
  "repairGate": {
    "step": "submitted-label-world-geometry",
    "path": "/scene/byId/path:~1Canvas~1LateTransformLabel/components/1/meshGeometry/worldBounds/min/x"
  },
  "maxRounds": 4
}
```

Run `PREVIEW_SOFTWARE_GPU=1 node tools/preview-feedback/run-engine-repair.mjs /tmp/engine-repair-spec.json` from the engine checkout with Node.js 22, installed engine and CLI dependencies, and Chrome. The wrapper archives the fixture, observation runtime and original goal, then keeps per-round Web bundles and reports. Installed dependencies and native files remain linked from the local checkout. Use trusted build commands and Agents with this development workflow.

For a versioned goal check, include the same `capability` in the check and in `repairGate`, then use a path relative to that capability. With `cocos.scene@1`, the relative path for this example begins `/byId/`. For a target-scoped goal, include its `scope` in the gate as well. The candidate checker accepts these same fields in `feature.expectedFailure`.

The Agent reads `agent-mailbox/request-N.json` and atomically publishes `response-N.json` with the copied `requestId` and `edits` entries containing `path`, `beforeSha256`, and replacement `content`. A model integration can also supply `repair.command` and `repair.args` in the spec using the CLI repair process protocol. `repair-result.json` reports `target-passed` once the source candidate satisfies the original assertion. The engine checkout stays intact. Rebuild independent games from the candidate and run the engine tests before reviewing the patch. `check-engine-candidate.mjs` checks the pinned reports, immutable goals, and candidate build evidence. For feature reports emitted by the CLI iteration, set `feature.goalDigest` to `raw` in the evidence manifest.

## Optional screenshot smoke test (previous experiment)

Requirements: existing Cocos engine dependencies, Node.js 22+, Python 3 (for the local static server), and Chrome/Chromium. Set `CHROME_PATH` if auto-detection does not match your installation. Use a fresh scratch directory for each source version and each evidence run. This optional runner captures Chrome compositor images; its observed frame range brackets the screenshot without asserting image-to-engine-frame equality.

```sh
# From the Cocos engine checkout
node tools/preview-feedback/prepare.mjs /tmp/cocos-preview-feedback-web
python3 -m http.server 8765 --bind 127.0.0.1 --directory /tmp/cocos-preview-feedback-web
```

In a second terminal, open `http://127.0.0.1:8765/` manually or run:

```sh
node tools/preview-feedback/smoke.mjs http://127.0.0.1:8765/ /tmp/cocos-preview-feedback-pass
```

`PREVIEW_SOFTWARE_GPU=1` requests Chrome's SwiftShader path for reproducible local WebGL rendering. This software run does not verify performance on a hardware GPU.

The runner writes a compact `feedback.json`, the full `evidence.json` with scene trees, and PNGs. These include expected and actual color samples, gameplay assertions, input locations, and browser diagnostics. It exits nonzero on failure. To verify that feedback can distinguish failure modes, run the same assertions against these two fault injections:

| URL suffix | Expected failure |
| --- | --- |
| `?fault=interaction` | A Cocos overlay blocks the start button. The scene tree and input journal explain why the game stays in `menu`. |
| `?fault=visual` | Three clicks open the gate in gameplay, but the gate pixels stay dark. The gameplay assertion succeeds and the separate screenshot assertion fails. |

For an Agent, give it the requested behavior and the run's `feedback.json` plus relevant PNGs. It can read `evidence.json` for the scene tree and the state at each step. Ask it to distinguish input/missing event, state transition and drawing failures; make the smallest source change; rebuild; then run the unchanged test on the new revision. Do not edit the test expectation to make a fix pass. Pixel assertions are deliberately specific to this fixture; visual models can inspect the PNGs for broader issues but are not the authority on business state.

The next integration point is the actual project preview host: start from a saved project or a uniquely identified unsaved snapshot, register project-defined semantic targets and state, and use the same test/evidence protocol. This prototype does not register tools with PinK/MCP or run native or minigame targets.
