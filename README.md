# Avenrail

Avenrail 是独立 CLI 执行工具，未来由独立 B/S 管理端调度容器中的 CLI。当前不内置管理网页或 HTTP API。

Avenrail 将任务执行、需求追踪、独立验收、故障恢复和源码交付连接起来，支持 Codex 与 Claude 后端。

当前版本：`0.2.0-dev.3-unified.20261109`。正式源码和启动入口均在本目录。两个会话的统一修复已保留；目录整理不代表复杂标注系统已完成验收。

## 安装

需要 Node.js 22 或更新版本、Python 3、Git。macOS 与 Ubuntu 24.04 ARM64 已通过回归验证，Linux 另通过真实隔离、HTTP/浏览器与崩溃恢复检查，Windows 本次采用 WSL2 内直接运行 Linux CLI，详见 [平台测试](docs/platforms.md)。原生 Windows 执行尚未实现。进程所有权与权限隔离需按平台实测；Codex 或 Claude CLI 需自行安装并登录。

```sh
npm ci
npm run build
npm start -- version
```

需要浏览器验收时安装对应浏览器：`npx playwright install chromium`。

## 使用

```sh
npm start -- run --task examples/sum.md --data-dir runtime-data/example
# 查看当前阶段、验收结果及证据路径
npm start -- inspect <运行编号> --summary --data-dir runtime-data/example
# 将现场复现结果排入任务队列，供 Controller 在决策边界读取。验收仍由 CLI 独立执行
npm start -- observe <运行编号> --observation-file diagnosis.txt --data-dir runtime-data/example
# 使用相同数据目录恢复已有任务
npm start -- resume <运行编号> --data-dir runtime-data/example
```


开发入口：`npm run dev -- version`。运行记录、日志和交付物写入 `runtime-data/`，不属于源码。不要让两个运行器同时接管同一任务，也不要将旧运行记录直接切换到新目录。

## Agent 接口

CLI 使用 Agent Client Protocol v1 调用 Codex 和 Claude。Controller、Executor、Verifier、Reviewer 和 Supervisor 共用同一个 ACP 客户端。每次角色调用先协商协议版本、创建会话，再通过 `session/prompt` 提交任务，从 `session/update` 收集输出。调用目录中的 `acp.json` 可核对协议版本、会话、结束原因和进程停止状态。

内置适配器通过官方 TypeScript SDK 在 Worker 进程内连接。模型认证、结构化输出约束、文件权限、额度和子进程清理仍由原生执行器负责。每次调用使用独立 ACP 会话，获准续接的实施任务继续使用原有提供方的原生会话。开发其他绑定时，`AcpRoleBinding.open` 可提供 SDK 的 `AgentApp` 或 ACP 消息流，并通过 `stop` 返回宿主核实的停止回执。

### 指定模型 API 和密钥

单后端任务可以直接指定 API 地址和**密钥所在的环境变量名**。先在启动 CLI 的宿主环境或密钥管理器中设置相应变量。Codex 使用 Responses 兼容接口，地址通常以 `/v1` 结尾；Claude 使用 Anthropic Messages 兼容接口，地址通常是网关根路径。

```sh
npm start -- run --task examples/sum.md --executor codex --model MODEL_ID --api-base-url https://responses.example.com/v1 --api-key-env TEAM_CODEX_KEY
npm start -- run --task examples/sum.md --executor claude --model MODEL_ID --api-base-url https://messages.example.com --api-key-env TEAM_CLAUDE_KEY
```

多角色任务在 `--role-policy` 文件顶层添加 `connections`，再在任一角色的后端绑定中引用连接名。例如，以下片段可以加入现有策略：

```json
"connections": {
  "team-codex": {"provider":"openai","baseUrl":"https://responses.example.com/v1","apiKeyEnv":"TEAM_CODEX_KEY"},
  "team-claude": {"provider":"anthropic","baseUrl":"https://messages.example.com","apiKeyEnv":"TEAM_CLAUDE_KEY"}
}
```

将 `roles.executor` 配为 `[{"backend":"codex","connection":"team-codex","model":"MODEL_ID"}]`，将 `roles.reviewer` 配为 `[{"backend":"claude","connection":"team-claude","model":"MODEL_ID"}]`。Supervisor 及其诊断、修复、复核也支持相同字段。独立复核依据绑定的 Agent 和维护者声明的实际模型提供方校验；经过同一上游的连接应填写相同的 `provider`。任务恢复沿用创建时的地址和变量名，每次调用重新从环境获取密钥，支持密钥轮换。`--env-file` 用于任务自身所需的环境变量，模型密钥单独提供。

## 角色路由与复核

`npm start -- run --task examples/sum.md --role-policy examples/role-policy.json` 按任务固定五个角色的后端、模型和权限。恢复时沿用原策略。旧任务继续使用原有的 `--executor` 和 `--model`。

示例由 Codex 实施、Claude 生成验收计划并复核候选。后端数组按优先顺序排列，绑定允许指定 `model`。开启 `independentReview` 后，参与改动源码的后端不能复核该候选。当前支持两个提供方，如果两者都参与了实施，严格复核会阻塞。`supervisor-diagnosis`、`supervisor-repair` 和 `supervisor-review` 可单独配置。监督器修复复核由 `independentRepairReview` 控制。

`allow` 按提供方授权数据类别。任务调用需要 `source` 和 `task-evidence`，含环境变量的任务还需显式授权 `task-environment`。Supervisor 另需 `runtime-diagnostics`。CLI 按角色限制可写目录。策略中的 `maxCalls` 和 `maxSwitches` 是 Worker 与 Supervisor 共用的整次任务限额。可选 `maxCostUsd` 均分到最大调用次数，由支持原生美元上限的 Claude CLI 执行；指定美元上限的策略只选择具备此能力的绑定。

网络与额度故障在确认停止后按顺序尝试备用。写入已改变候选时先保留现场，交还 Controller。质量切换使用 delegate 的 `nextExecutor`、当前失败引用、理由和预期改善。故障和质量切换都保留独立会话、工作区检查点和旧证据。候选被结构复核或有证据的语义复核拒绝后，交付需要修正候选；缺少验收覆盖可补做检查。

交付目录的 `review.html` 提供按需求、检查和角色调用浏览的入口。运行期间的路由预算回执位于任务目录的 `role-routing/`，每个原生调用的身份保存在对应调用目录。回执中的模型配置与后端用量分别记录。

## 目录

- `src/`：cli、orchestration、agents、backends、acceptance、verification、runtime、workspace、delivery、state。
- `tests/unit/`：模块规则；`tests/integration/`：编排和协作；`tests/native/`：真实 CLI、隔离与浏览器检查；`tests/fixtures/`：可重复素材。
- `scripts/`：开发和发布工具；`examples/`：精简任务示例。
- `docs/`：架构、开发、配置及架构决策。
- `web-ui-mock/`：按要求完整保留的独立项目。

详见 [架构](docs/architecture.md)、[开发与测试](docs/development.md)、[配置](docs/configuration.md)。目录迁移逐文件对应表在 `docs/decisions/layout-migration.json`。旧规划、备份、归档版本和独立任务产物已按要求删除。旧网页控制台已按要求停止，`pr-review-20261102/` 已删除。正式版本从本项目根目录启动。本机凭据文件不随发布打包。

CLI 命令见 `npm start -- --help`。任务进度写 stderr，最终结果写 stdout（JSON）；状态可通过 `inspect` 查询。架构边界与容器适配缺口见 [执行端边界](docs/decisions/cli-worker-boundary.md)。

### 环境快检和离线验收报告

`doctor --check-only` 检查 Node、Git、Python、进程管理器、指定后端的版本及数据目录权限。结果中的 `untested` 列出仍需实测的能力。环境快检成功返回 0，发现缺项返回 3。原有 `doctor` 执行真实 Codex 探测，可能消耗模型额度。

```sh
node lib/cli/cli.js doctor --check-only --executor claude --data-dir runtime-data
node lib/cli/cli.js inspect RUN_ID --summary --data-dir runtime-data
node lib/cli/cli.js inspect RUN_ID --report acceptance.html --data-dir runtime-data
```

报告保存到指定的新 HTML 文件，可离线查看。每条需求列出当前覆盖结论，以及按候选和验收编号区分的检查记录。原始日志和截图保存在运行目录。执行中的任务也可导出当时的快照。历史任务缺少逐项证据时，报告显示可用范围。

### 离线文件与画面验收

本机有 Docker Engine 时，可先构建可选的离线浏览器镜像：

```sh
docker build -t avenrail-offline-browser:1 -f runtime/offline-browser.Dockerfile runtime
```

浏览器计划可用 `service: {"file":"相对入口文件"}`。CLI 将本轮候选快照只读挂载到无网络容器，以非 root 身份通过 Chromium 沙箱打开真实的文件地址。执行检查时仅使用已安装的本地镜像。容器通过管道连接，无需映射端口。镜像内容 ID、隔离设置和观察结果进入本轮记录。Docker 套接字只由可信 CLI 使用，不挂入候选容器。

`capturePixels` 保存元素截图，用 `value` 命名基准。其 `expected` 可留空以保存整张元素截图，也可填 JSON 字符串，包含 `color` 和可选的 RGB 通道容差 `tolerance`、归一化区域 `region: [left, top, width, height]`。`assertPixels` 按断言指定的颜色和区域，对同一元素的基准图和当前图比较像素数或质心位置，使用 `minCount`、`maxCount` 或相对于基准的 `minDeltaX`、`maxDeltaY` 等界限。像素质心按 CSS 像素计。独立的原生回归可通过 `node --import tsx tests/native/offline-browser.ts` 运行。

容器 seccomp 配置来自 [Playwright 的 Chromium 用户命名空间配置](https://github.com/microsoft/playwright/blob/v1.64.1/utils/docker/seccomp_profile.json)。

### 交付后的复核

新生成的 Next 成功交付可整体移动。打开交付根目录的 `review.html`，选择需求、检查和操作，查看当次断言、观测以及已收录的截图与日志。当前检查和历史失败分别标注候选及验收编号。首页只载入需求索引，操作记录按需打开。根目录 `report.json` 是机器入口，详细记录位于 `review/`。运行目录仍保留原始审计材料。旧交付继续支持原有 inspect 报告。

```sh
avenrail replay ./delivery --list
avenrail replay ./delivery --check check-id --out ./recheck-01
avenrail replay ./delivery --all --out ./recheck-02
```

源码环境使用 `node lib/cli/cli.js` 调用同一命令。接收方需要兼容的 Avenrail、命令隔离环境、相应浏览器或离线镜像。先核对包内的 `review/plan.json`、依赖锁文件和环境要求。复跑会校验候选、契约、计划和附件的摘要，在新目录执行原检查及已登记的前置项，保留各项新证据。摘要用于核对内容一致性。对新交付执行 inspect --report 时，HTML 和同名 .assets 目录一起导出，移动查看时请保留两者。外部服务和数据由接收方按原条件准备，凭据通过 `--env-file` 提供；依赖下载需要显式传入 `--install-dependencies`。终端只返回复跑结果和报告位置。退出码 0 表示所选机器检查通过或列举成功，2 表示有断言失败，3 表示阻塞或需要人工复核，4 表示调用或包校验错误。语义评审可按证据人工复核。

Next 成功交付在 stdout 返回简短索引，其中 `review` 指向阅读入口。需要完整运行状态的已有调用方可传 `--full-result`。
