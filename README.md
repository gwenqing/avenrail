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

在 Docker 中执行任务时，使用[容器启动参数和离线隔离检查](docs/platforms.md#docker-cli-执行端)。Docker 默认 seccomp 会拦截 Codex 建立任务沙箱所需的用户命名空间。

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

`examples/opencode-deepseek.json` 让 OpenCode 通过 ACP 实施，Codex 负责调度、验证和复核。两个 CLI 均使用注入的 `DEEPSEEK_API_KEY` 调用 `deepseek-flash`。该示例允许复核角色与实施角色使用同一模型提供方。OpenCode 通过 Avenrail 的命令工具读写候选并运行测试。

```sh
docker build -t avenrail:local -f runtime/Dockerfile .
docker build -t avenrail:opencode -f runtime/opencode.Dockerfile .
```

在按现有 Linux 隔离配置启动的容器中，挂载任务和策略后执行 `node /opt/avenrail/lib/cli/cli.js run --task /workspace/sum.md --role-policy /workspace/opencode-deepseek.json --data-dir /state/opencode`。

要把 Claude Code 加入同一个 Linux 镜像，执行 `docker build -t avenrail:three-cli -f runtime/claude-code.Dockerfile .`。该层基于上面构建的 `avenrail:opencode`。挂载 `examples/claude-deepseek.json`，并在相同的运行命令中指定该策略。Claude Code 负责实施，通过 DeepSeek 的 Anthropic 兼容地址 `https://api.deepseek.com/anthropic` 调用模型。Codex 继续负责调度、验收和复核。

要在三种 CLI 的镜像上再安装 CodeBuddy，构建 `docker build -t avenrail:four-cli -f runtime/codebuddy.Dockerfile .`，并挂载 `examples/codebuddy-deepseek.json` 作为运行策略。基础镜像需包含当前版本的 Avenrail。CodeBuddy 通过无头命令行调用 DeepSeek 的 Chat Completions 接口，使用私有临时配置，模型密钥由 `DEEPSEEK_API_KEY` 注入。它只通过 Avenrail 的命令工具操作候选源码。Codex 负责调度和复核。

原有的 `examples/role-policy.json` 由 Codex 实施、Claude 生成验收计划并复核候选。后端数组按优先顺序排列，绑定允许指定 `model`。开启 `independentReview` 后，参与改动源码的后端不能复核该候选。当所有可用复核绑定的提供方都参与了实施，严格复核会阻塞。`supervisor-diagnosis`、`supervisor-repair` 和 `supervisor-review` 可单独配置。监督器修复复核由 `independentRepairReview` 控制。

`allow` 按提供方授权数据类别。任务调用需要 `source` 和 `task-evidence`，含环境变量的任务还需显式授权 `task-environment`。Supervisor 另需 `runtime-diagnostics`。CLI 按角色限制可写目录。策略中的 `maxCalls` 和 `maxSwitches` 是 Worker 与 Supervisor 共用的整次任务限额。可选 `maxCostUsd` 均分到最大调用次数，由支持原生美元上限的 Claude CLI 执行；指定美元上限的策略只选择具备此能力的绑定。

网络与额度故障在确认停止后按顺序尝试备用。写入已改变候选时先保留现场，交还 Controller。质量切换使用 delegate 的 `nextExecutor`、当前失败引用、理由和预期改善。故障和质量切换都保留独立会话、工作区检查点和旧证据。候选被结构复核或有证据的语义复核拒绝后，交付需要修正候选；缺少验收覆盖可补做检查。

Executor 的工作目录就是候选源码根目录。新建和修改文件使用同一套相对路径，调用临时文件放在源码目录之外。

已有仓库的正式 `change.patch` 由 CLI 从输入基线和固定候选生成。新项目默认交付源码。需求明确要求补丁时，CLI 以空目录为基线生成并验证补丁。验收和最终放行分别核对补丁与候选、原始基线的关系。项目自身的补丁导出功能仍属于产品源码。

Verifier 写计划前，CLI 在任务命令沙箱中探测常见解释器能否启动。实际可用命令记录在对应验收目录的 `interpreters.json`。需要 uv 环境时，CLI 根据候选锁文件准备环境并再次核实解释器。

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

### 运行中取证与验收重试

分批生成验收计划时，每次 Verifier 调用只收到当前组的需求指令。每组确认并通过预检后立即运行。正式验收将同一次尝试中绑定候选、契约和运行环境的组回执存入 `verifications/<id>/groups/`，按封存完整计划汇总实际检查结果。交付前独立复核完整覆盖，Supervisor 重新核对组回执摘要、检查定义和正式报告。显式重放仍重新执行检查。

本地浏览器无法启动时，Executor 可以在完成候选写入后提交浏览器交接标记。运行器确认该角色的进程已退出后封存候选，后续依照已授权的流程使用受管验收。这条交接记录只描述 Executor 报告的环境问题。

Codex 原生调用报告最后一次网络重连后，运行器给该连接 30 秒恢复时间。如果模型重新产出内容或完成本轮，恢复计时解除。明确的终止性网络错误会立即触发清理。进程确认停止后，Supervisor 收到 `NETWORK` 失败及原始调用记录，并沿用原有的候选保全和恢复规则。

受监督的 Worker 为每次角色调用记录实际时限。一次限时调用过半仍没有新的任务结果时，Supervisor 可以在角色运行期间发起只读诊断。角色调用失败并确认进程已停止后，Worker 会保存失败记录，在重试、切换后端或拆分工作前等待 Supervisor 裁决。Supervisor 可以放行现有恢复策略，也可以要求重新规划。运行记录中的 `calls[].recoveryDecision` 指向本次裁决的证据。如果裁决中断，恢复任务时先处理同一次失败。

Supervisor 或 Controller 可以在一次 `verify` 的 `verificationRequirementIds` 中指定本次要核查的需求 ID。运行器将这些需求交给 Verifier，在密封候选上执行检查，将实测结果和未检查的需求记入 `diagnostics/<id>/report.json`。同一候选、契约和运行环境下，已由 Verifier 明确提交的检查定义经摘要和范围校验后可直接重新执行。局部诊断完成后返回 Controller。最终交付需要另行取得覆盖完整契约的正式验收报告。

最终覆盖审查遇到模型接口拒绝请求格式时，Worker 保存具体字段、请求摘要、候选和验收报告。Supervisor 使用同一任务检查点恢复，让同一复核角色以基础格式返回结果。CLI 按原始格式约束逐项校验回复，再执行覆盖和交付检查。接收方可在原调用目录核对原始回复，正式交付保留对应的需求原文。

同一任务追加需求后，历史检查失败继续参与复核。对于未变化的需求，CLI 从运行目录核对原始契约、候选、两次检查的执行环境、原始失败和替代证据，独立纠错回执同时标记原契约与当前契约。

Controller 的 `inspect` 每次读取一个候选内的相对文件路径。CLI 已列出项目清单和自动发现的文件；同一版本已经读过的文件继续使用原始记录，文件内容变化后可以再读。空项目完成范围审查后，首个实施动作可以直接进入 Executor。

浏览器计划可以用 `captureText` 记录选择器命中的节点文本。用 `value` 命名这次采样，在实际输入前后各采一次。后续 `command` 检查在 `dependsOn` 列出浏览器检查 ID，并将 `{browserEvidence:ID}` 作为独立的 `argv` 参数。CLI 会传入本次运行的只读 JSON 路径，包含有序操作、实际观察值和命名采样。复跑会重新采集这些数据。命令可以根据真实前态计算预期结果，验收结论仍由原契约和独立复核决定。

离线页面已有测试接口时，`setupFixture` 可调用候选自己公开的 `__namespace.method`。把接口名放在 `selector`，把 JSON 参数数组放在 `value`，`expected` 留空。准备完状态后，在同一页面执行真实用户输入并记录结果。单独要求交付的脚本仍需通过其公开入口验证。

### 交付后的复核

新生成的 Next 成功交付可整体移动。打开交付根目录的 `review.html`，选择需求、检查和操作，查看当次断言、观测以及已收录的截图与日志。当前检查和历史失败分别标注候选及验收编号。首页只载入需求索引，操作记录按需打开。根目录 `report.json` 是机器入口，详细记录位于 `review/`。运行目录仍保留原始审计材料。旧交付继续支持原有 inspect 报告。

```sh
avenrail replay ./delivery --list
avenrail replay ./delivery --check check-id --out ./recheck-01
avenrail replay ./delivery --all --out ./recheck-02
```

源码环境使用 `node lib/cli/cli.js` 调用同一命令。接收方需要兼容的 Avenrail、命令隔离环境、相应浏览器或离线镜像。先核对包内的 `review/plan.json`、依赖锁文件和环境要求。复跑会校验候选、契约、计划和附件的摘要，在新目录执行原检查及已登记的前置项，保留各项新证据。摘要用于核对内容一致性。对新交付执行 inspect --report 时，HTML 和同名 .assets 目录一起导出，移动查看时请保留两者。外部服务和数据由接收方按原条件准备，凭据通过 `--env-file` 提供；依赖下载需要显式传入 `--install-dependencies`。终端只返回复跑结果和报告位置。退出码 0 表示所选机器检查通过或列举成功，2 表示有断言失败，3 表示阻塞或需要人工复核，4 表示调用或包校验错误。语义评审可按证据人工复核。

若交付复核报告 `coverage-environment-blocked`，查看摘要中 `evidence.failure` 指向的阻塞记录。任务已确认停止后，可用 `avenrail resume RUN_ID --data-dir DIR --recovery-verification VERIFICATION_ID` 选择历史失败对应的源码快照。CLI 校验快照与原执行环境，保留原契约、候选与历史报告，并重新运行完整验收及独立复核。若原时限已过，使用 `--additional-seconds` 延长本次恢复预算。

Next 的 `run` 和 `resume` 在 stdout 返回一条 JSON 摘要。成功时 `review` 指向交付阅读入口。失败和取消时，摘要给出状态、简短原因和已有的证据路径。通过 `evidence.run` 查看运行记录，通过 `evidence.supervision` 查看监督记录，通过 `evidence.failure` 定位具体失败。启动前报错可能尚无证据文件。需要完整运行状态时传 `--full-result`。

Supervisor 首次处理失败后，如果同一候选、契约和运行环境再次得到相同失败，且没有新的可核对证据，任务以 `NEEDS_ATTENTION` 停在 `no-new-evidence`。监督记录中的 `noProgress.previous` 和 `noProgress.current` 指向两次证据。相同条件下再次 `resume` 会保留该状态。新的外部诊断可通过 `--observation-file` 提供，恢复后仍须执行原验收。

新候选的源码清单绑定文件内容以及所有者、组和其他用户的可执行权限。只改执行权限也会改变候选 ID；交付复核会检查这些权限。已有交付按原清单格式复核，旧的未完成任务恢复时会升级清单并重新验收。

Verifier 可以在一次调用中逐项保存检查。每个 `item-*.json` 存一项定义，最后在 `plan.json` 的 `checks` 中用 `{"checkFile":"item-first.json"}` 等引用指定执行顺序。CLI 把清单展开成完整计划，按原契约检查依赖、覆盖范围和断言。内联计划也可继续使用。

如果角色进程已确认停止，清单尚未完成，CLI 会保存可读的检查项和独立脚本。如果草稿与当前候选、契约、环境和需求分组相符，覆盖全部指定需求且依赖可排序，CLI 会预填待审清单，由下一位 Verifier 复核后明确提交。其余可读片段仍可用于补齐检查。因角色时限中断时，同一规划配置最多自动续写一次，受监督任务须先得到 Supervisor 放行。报告中的验收结果来自封存后的实际执行和独立复核。

多行命令检查可将脚本原文保存在本次调用的临时目录，并在计划中使用 `["node", "-e", {"sourceFile":"check-example.js"}]` 或对应解释器的参数。CLI 在封存时读取原文，把它计入计划摘要。交付后的 `replay` 从封存计划取回相同内容，接收方可以独立复跑。
