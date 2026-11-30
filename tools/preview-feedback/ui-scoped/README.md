# Stable target and scoped observation replay

This fixture runs three Cocos Button actions, Enter, Collect and Reset. The frozen goal follows the resulting phase and reward labels through `cocos.scene-entity@1` and checks the transition events produced after each input. It measures real browser input and structured engine observations.

Both layouts add more than 256 scenery nodes before the marked controls. The second layout also renames the labels and buttons, nests the controls under 17 additional groups, and changes their sibling order. The previous Enter location contains a different button. Each marked control keeps its authored `targetId`. The fixture declares that property with the Cocos class decorator and checks its value through actual Cocos deserialization.

From the Cocos4 checkout, build a Web engine and its fixture effects with Node 22 and run the CLI browser verifier:

```sh
node tools/preview-feedback/ui-world/prepare.mjs /tmp/cocos-scoped-web
PREVIEW_SOFTWARE_GPU=1 node tools/preview-feedback/ui-scoped/verify.cjs \
  /tmp/cocos-scoped-web /tmp/cocos-scoped-report
```

Use a fresh report directory. The verifier reads the engine bundle and effects from the build and checks their hashes. The scoped fixture supplies its own page and reads the runtime and browser verifier from the sibling `cocos-cli` checkout. `COCOS_CLI_ROOT` selects a different checkout. `COCOS_PLAYTEST_RUNTIME` and `COCOS_PLAYTEST_BROWSER` can select staged files.

The normal and refactored layouts use the same `goal.json` and must pass all 15 checks. The duplicate-ID and missing-ID variants use the same goal to confirm the click is rejected before dispatch. Two additional runs use `lookup.goal.json` to verify that the corresponding scoped evidence carries an unavailable reason. The legacy observation still reports its original scene limit. Each run writes the raw browser report and a short summary under the report directory.
