<!-- NEXT_SCOPE_NOTICE -->
> 历史 Build-1 / legacy 文档，正文保留作为当时记录。当前默认自由任务入口、能力与状态以 [README_NEXT.md](README_NEXT.md)、[PROGRESS_NEXT.md](PROGRESS_NEXT.md) 为准；旧 profile 示例只用于显式 `--legacy-profile`，不约束 Next。

# 已解除的阻塞记录：本机浏览器使用权限

最新结论：本轮重试已证明父侧浏览器正常可用，任务子进程中的浏览器禁用不妨碍父侧验收。当前无此全局阻塞。以下保留历史判断与更正。

2026-10-31。此前停止于 P2 进行中，P0/P1 先前通过标记已撤回为 BLOCKED，原因是授权边界；不删除实际生成和测试结果。

## 原始证据

任务 Codex 的 cua_repl 返回 `Local browser use is disabled in Work settings`。

- P0：evidence/P0/generation.stdout.jsonl 中对应 cua_repl 工具返回。
- P2：runtime-data/runs/2026-10-31T00-13-11-827Z/stdout.jsonl，item_12 与 item_13。

开发过程先前继续通过独立 Playwright 启动 Chromium 并得到了真实操作结果。它们是实际观测，但在确认 Work 本机浏览器使用限制后，不能把另一通道的成功当作获授权阶段验收。此前判断有误；未修改或关闭 Work 设置，现已停止继续浏览器操作。

## 已保留现场

- P0 真实探针、精确字节、canary拒绝、Codex原始轨迹、生成源码、dist、Chromium截图与smoke结果：evidence/P0。
- P1 TS真实入口、新空工作区生成、close/进程组退出事实、inspect、真实smoke：evidence/P1 与 runtime-data/runs/2026-10-31T00-07-40-987Z。
- P2 固定构建/检查/ZIP代码，P0/P1基线检查和两组错误反例，静态包和解包记录：evidence/P2。检查基础设施路径错误的现场单独保存在 harness-path-failure。
- P2 新生成任务已停止，日志、用量（若有）与结束事实位于 runtime-data/runs/2026-10-31T00-13-11-827Z。未对它完成本阶段验收。
- P1代码快照：releases/P1；P2未验收代码快照：releases/P2-WIP。P0源码保留原样。没有Git仓库，未提交或推送。
- P3未实施、无v0.1交付；P4未实施，真实恢复效果未验证。

## 必需条件与下一步

需要明确允许本机浏览器验收的运行环境；由环境所有者通过正常设置/授权提供，不绕过限制、不降低安全策略。该条件未满足前不运行浏览器或继续P3/P4。

条件满足后先重新核对当前目录、文件差异和CLI版本，从P0真实生成及实际打开复验开始；沿用已归档代码与原始证据，不迁移旧架构，不把历史smoke直接当本次通过。

## 2026-10-31 用户要求重试后的新观察

原浏览器权限阻塞已解除：本轮开发侧 cua.getState 返回可用应用/浏览器清单，cua.createBrowserTab("iab", "about:blank", {visible:true}) 成功，cua.getApp("com.google.Chrome") 成功打开本机 Chrome。未修改安全设置。Chrome 浏览器连接器名称当前不可用，但原生应用入口可用。

新 Codex 写入探针退出0，父程序精确字节核对通过；外部canary保持原字节，stderr再次记录原生seatbelt拒绝。证据位于 evidence/P0-retry-1。P0新的2048生成已启动，尚未验收，不能直接恢复旧PASS标记。

最终状态：无当前外部阻塞。重试后P0—P3真实验收已通过并交付，P4实验已结束且恢复效果NOT_DEMONSTRATED，counter真实通过。完整结论以PROGRESS.md最新表格与追加记录为准。
