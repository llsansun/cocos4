# 结算弹窗区域验收试点

同一份效果契约验证具名白盒准备、标题区域颜色覆盖率、失败帧的 WebGL2 绘制证据、背景按钮拦截、确认关闭及交互恢复。夹具故意让装饰条挡住标题的一部分，并让弹窗打开时背景按钮仍能收到真实点击。白盒场景把旧弹窗关闭并将分数从 7 重置为 0。

在 Cocos4 根目录用 Node.js 22+ 构建真实 Web 引擎，再启动测试。启动器把夹具复制到新的运行目录。外部 Agent 从该目录的 `mailbox` 读取请求和报告，再提交与版本匹配的源码修改。每轮只有 `fixture.mjs` 可编辑。

```sh
node tools/preview-feedback/ui-world/prepare.mjs /private/tmp/cocos-effect-web
node tools/preview-feedback/ui-effect/pilot/run.mjs /private/tmp/cocos-effect-web /private/tmp/cocos-settlement-run
node tools/preview-feedback/ui-effect/pilot/verify.mjs /private/tmp/cocos-settlement-run/evidence /private/tmp/cocos-settlement-run/mailbox
```

默认使用相邻的 cocos-cli 工作区，`COCOS_CLI_ROOT` 可选择其他 checkout。所有输出目录使用新路径。运行需要本地 Chrome 和回环 HTTP。独立校验器针对两次分别修复的试点，核对区域失败、交互失败和最终成功的三个报告、同帧取证及补丁摘要。Agent 一次同时修完两个缺陷时，可以直接查看每轮效果报告和 `iteration.json`。
