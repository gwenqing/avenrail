# 首轮控制器超时修复（2026-11-03）

## 真实现象

本机运行 `next-2026-11-03T15-07-08-093Z` 约 90.5 秒后 BLOCKED：仅调用一次 Controller，0 次有效决策、0 次实现，工作目录为空。总任务预算 7200 秒没有提高控制器原本的 90 秒限制。原始记录保留，未恢复或重启这个标注系统任务。

Codex CLI 0.163.0 / gpt-6.1-sol / high 配置的 stderr 同时出现模型目录刷新超时。最小原生结构化连接探测在相同配置和只读隔离下约 49.7 秒返回完整 GENERATED，停止确认，通过 {ok:true} 输出；探测未实施项目、未访问数据库。探测期间仍有相同目录刷新警告，因此不能把目录警告直接当成推理完全不可用的证明，也不能由一次探测宣称网络故障永久解决。

## 改动

- 新任务默认控制器/实现器/验收时限从 90/600/180 改为 300/600/300 秒。CLI run/resume 提供 --controller-seconds、--executor-seconds、--verifier-seconds，可按角色覆盖。
- 拒绝缺值、重复、非正数、非有限数。传入值实际控制原生请求 deadline，且始终被原始任务总截止时间截断。
- 旧检查点未指定覆盖时保留原角色限制；显式覆盖在 limitChanges 中记录前后值和原因，保留原开始/截止时间、计数、调用、候选与失败历史。
- 原生调用开始、结束打印角色、时限和证据路径。角色超时与总预算用尽分别标为 ROLE_TIMEOUT / TASK_DEADLINE；错误给出对应参数和原始记录位置，避免将整段原生 argv 当作唯一错误说明。
- 保留模型、认证、权限、验收 gate 和原生诊断，不自动重放用户任务或未知副作用。

## 验证

构建与完整 208 项自动化回归在 Node v24.22.0、用户实际采用的 Node v22.22.2 上均通过；新测试覆盖 CLI 到 run/resume 的接线、参数拒绝、旧限制兼容、恢复不重置截止时间及历史、原生请求 deadline 的实际计算和截断，以及超时分类。CLI/主循环 fixture 明确使用替身，不冒充真实模型任务。Node 22 首轮 4 项 Claude 协议替身测试因 shebang 使用 PATH 中的 Node 24，而父测试期望 Node 22 路径而失败；改为使用父测试同一解释器启动测试 CLI 后，两版本均 208/208。该修正仅涉及测试夹具，不是用户首轮控制器超时的原因。

最小连接探测是单独的原生证据，不是标注系统的实现或验收结果。用户仍负责启动正式任务。

## 依据

官方配置文档将模型服务的 stream_idle_timeout_ms 等连接参数与模型/推理选择分别列出；它们不能替代调用方自己施加的角色 deadline。本次修复的是 Avenrail 的调用方时限，没有修改用户的全局 Codex 配置。

- [OpenAI Docs：Configuration Reference](https://learn.chatgpt.com/docs/config-file/config-reference)
- [OpenAI Docs：Advanced Configuration](https://learn.chatgpt.com/docs/config-file/config-advanced)
