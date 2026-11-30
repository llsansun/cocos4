# Submission-time Label world geometry

This engine test extends the independent `ui-mask` fixture; its original four steps and 40 checks are unchanged. It is not a game project.

The extra `LateTransformLabel` restores x=-260 before each draw and moves to x=-210 in `Director.EVENT_AFTER_RENDER`, after its vertices were submitted. Its current UI rectangle begins at CSS x=190, while the real framebuffer point (164.5,280.5) remains text-colored. A fully transparent witness supplies that fixed automatic sample point. The label submission should therefore report world bounds min(-340,0,0), max(-180,80,0), rather than bounds recomputed from the later transform.

`cli.goal.json` freezes six steps and 59 checks: the original 40, twelve checks characterizing the real transform/pixel discrepancy, and seven checks for submitted world bounds plus `worldGeometrySource: 'submitted-static-vb-positions'`. The P1 engine passes the first 52 checks and fails only the last seven missing-field checks.

From this folder, build into a scratch directory:

```sh
node prepare.mjs /tmp/cocos-ui-world-web
```

The default engine is this repository and the default runtime is the sibling cocos-cli checkout. Set `COCOS_ENGINE_ROOT` and `COCOS_CLI_ROOT` for another checkout, or pass the runtime as the second argument. New untracked source helpers are included in the engine fingerprint; source changes during compilation invalidate the build.

Reuse the existing verifier with this goal:

```sh
COCOS_PLAYTEST_GOAL="$PWD/cli.goal.json" node ../ui-mask/verify.cjs /tmp/cocos-ui-world-web /tmp/cocos-ui-world-web/engine/cc.js /tmp/cocos-ui-world-report passed
```

Set `COCOS_PLAYTEST_DRIVER` to select a staged CLI browser driver. For an expected baseline failure, replace the final `passed` argument with `failed`. Reports retain actual observations and physical input receipts. The verifier also checks the original mask clicks and same-frame Label/submission/batch identities.

The world bounds describe submitted static vertex-buffer positions. A composited framebuffer point independently demonstrates the transform discrepancy; it does not certify isolated glyph coverage or GPU execution of every traced batch. No screenshots are used.
