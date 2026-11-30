# Settlement effect replay

The single `settlement.effect.json` contract describes the result shown after a
player opens a settlement modal. It checks actual browser input, activation of
authored controls, the score and result text, and composite framebuffer colors
at two specified CSS-pixel locations. The background reward button must stay
inactive while the modal is open. The same tap must claim a reward after the
player confirms and closes the modal.

| Variant | Behavior | Expected verdict |
| --- | --- | --- |
| `prefab` | Instantiates a Cocos Prefab that uses `BlockInputEvents`. | `passed` |
| `direct` | Builds separate Cocos nodes for the panel, input surface and content. Uses node event listeners. | `passed` |
| `covered` | Draws another surface over the open modal. The opener and result state still work. | `failed` |
| `leak` | Draws the modal while allowing the physical tap to reach the background reward button. | `failed` |
| `unobservable` | Runs the direct implementation and withholds screen readback from the diagnostic adapter. | `insufficient-evidence` |

The runner uses the same effect bytes and Cocos adapter in every case. It checks
that the obscured samples have the cover color and that the leaking click
changes both activation and score. The unavailable case keeps the actual input
and text evidence. The two screen samples cover the chosen locations.

From the Cocos4 checkout, build the Web engine and its fixture effects with Node
22. Then run the browser verifier using a fresh output directory.

```sh
node tools/preview-feedback/ui-world/prepare.mjs /tmp/cocos-effect-web
PREVIEW_SOFTWARE_GPU=1 node tools/preview-feedback/ui-effect/verify.cjs \
  /tmp/cocos-effect-web /tmp/cocos-effect-report
```

The runner uses the adjacent `cocos-cli` source checkout by default.
`COCOS_CLI_ROOT` selects a different checkout. For a single case, append the
variant name. The output includes the semantic report, raw browser evidence,
replay times and artifact hashes. The fixture exercises WebGL2 in Chrome.
