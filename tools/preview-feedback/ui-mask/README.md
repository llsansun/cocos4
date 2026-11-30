# Rotated rounded mask browser regression

This is an engine API fixture, not an imported game or evidence of game completion. It uses a genuine Cocos Scene, Camera, Mask, multiline Label, child Button and custom Component. The generic playtest runtime discovers its scene/state/targets and samples the real WebGL2 default framebuffer. It never substitutes game methods for physical input and never takes screenshots.

The Mask is 300×200 with radius 60 and rotation 25°. The Button is 120×100 at Mask-local (110,60), parented under a Label. Both tested points are inside the Button rectangle:

| Input | Button-local | Mask-local | Expected business clicks |
| --- | --- | --- | --- |
| Inside arc | (-20,-15) | (90,45) | 1 |
| Outside rounded corner | (30,30) | (140,90) | 1 |

The two physical CDP clicks must yield exactly one actual Cocos Button `click` and one counter increment. Automatically discovered rendered witness nodes sample green inside and background outside. These are composited point samples, not isolated node pixels. Input hit-shape evidence and sampled stencil coverage are separate observations.

`cli.goal.json` freezes four steps and 40 checks. Before the additive engine APIs exist, scene/input/pixel steps pass and only the last engine-evidence step fails. The local baseline and candidate reports record their engine identities and results. Keep the generated Web files and reports together in scratch directories.

The Label uses TTF rendering. Its submitted assembler mesh may be a single bitmap quad; this is not a claim of tight per-glyph bounds or measured glyph pixels. The trace is a Batcher2D submission observation, not GPU execution proof.

Build the changed engine once its source changes are ready:

```sh
COCOS_ENGINE_ROOT=/path/to/cocos4 node prepare.mjs /tmp/mask-fresh-web /path/to/runtime.mjs
```

The source fingerprint includes new untracked files under engine source roots. The build records real output hashes and uses the repository's genuine fixture effect definitions with the current engine UBO declarations.

Run the frozen goal using the matching browser driver:

```sh
COCOS_PLAYTEST_DRIVER=/path/to/browser.ts node verify.cjs /tmp/mask-fresh-web /tmp/mask-fresh-web/engine/cc.js /tmp/mask-report passed
```

The verifier reuses cocos-cli's `verifyGoal` driver. It resolves ts-node and the driver from the sibling cocos-cli checkout; set `COCOS_CLI_ROOT` for another checkout. Set `COCOS_PLAYTEST_DRIVER` only to select a staged driver. Its small static server supports the explicit engine-file override needed for the baseline. Chrome and the server close after each replay. Full observations, input receipts and diagnostics are retained in `report.json`; compact evidence is in `summary.json`.

The separate candidate gate checks the saved feature comparison, an engine Jest JSON receipt, and frozen replays from at least two distinct projects:

```sh
node ../check-engine-candidate.mjs /tmp/engine-candidate-trial.json
```

The trial JSON uses `schemaVersion: 1`, `engineTests` (path to the Jest receipt), and `feature: {goal, before, after, expectedFailure: {step, path}}`. Each entry in `games` gives `name, goal, before, after, candidateBuild, engineBundle`. Map all supplied paths to their SHA-256 values in `artifacts`; engine sources and other underlying artifacts can also be pinned there. Use a separate output for every build. Replay the original game goals with the candidate engine and verify that the project sources and goal bytes retain their original identities.

This gate verifies local receipts. It requires the baseline to fail only at the nominated feature step after passing earlier steps, the candidate feature to pass, and each game's original and candidate reports to pass the same frozen goal. It checks the fresh candidate trace, build identity, and engine bundle pin. It does not generate or apply engine patches.
