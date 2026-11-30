# Avenrail CLI 任务配置手册

本手册以标准受监督任务（Next）的启动和恢复为主，同时列出原地执行、独立截图和旧版示例的专用参数。命令从 Avenrail 项目根目录执行，使用已构建的 CLI。先用 `node lib/cli/cli.js version` 确认实际项目根目录、版本和默认数据目录。下面的文件路径需换成自己的任务文件或配置文件路径。参数和值用空格分开。

[启动](#start) · [角色路由](#routing) · [模型连接](#connections) · [预算](#budgets) · [查看与恢复](#operations) · [运行环境](#environment) · [原地执行](#in-place) · [报告与重放](#review)

| 配置放在哪里 | 何时使用 | 示例 |
|---|---|---|
| CLI 参数 | 配置本次任务的输入、时间和执行模式 | `run --task examples/sum.md --max-seconds 1200` |
| 角色策略 JSON | 为不同角色指定模型、备用绑定、数据权限与额度 | `run --task examples/sum.md --role-policy ./role-policy.json` |
| 启动进程环境 | 定位可执行文件，向模型后端提供凭据 | `AVENRAIL_PYTHON_PATH`，或 `--api-key-env` 指定的变量 |
| 任务环境文件 | 让业务命令和受管服务取得任务所需的配置 | `--env-file /absolute/task.env` |
| 持久化数据目录 | 查询结果、保留证据、按原任务编号恢复 | `--data-dir`；默认值可用 `version` 查看 |

<a id="start"></a>

## 1. 启动一个任务

所有角色共用执行后端时，最短命令是：

```sh
node lib/cli/cli.js run --task examples/sum.md
```

例如在已有项目上工作，可追加 `--repo /absolute/project`。运行数据沿用现有数据目录；该目录必须位于输入项目及系统临时目录之外。如果要让协调、实施和验收分别使用不同后端或模型，将第 2 节的 JSON 保存为 `role-policy.json`，这样启动：

```sh
node lib/cli/cli.js run --task examples/sum.md --role-policy ./role-policy.json
```

| 参数 | 新任务默认值及作用 |
|---|---|
| `--task FILE`、`--prompt TEXT` | 至少提供一份非空需求。非空的 `--prompt` 优先，否则按 UTF-8 读取文件。 |
| `--repo DIR` | 可选的本地输入项目。CLI 记录基线，在任务工作目录中实施并验收。 |
| `--data-dir DIR` | 默认正式项目根目录下的 `runtime-data`。运行记录位于其 `runs/<运行编号>/` 下。 |
| `--env-file FILE` | 业务环境变量，如任务数据库设置。使用绝对路径，凭据配置见第 3 节。 |
| `--observation-file FILE` | 附上操作者的现场说明，如已观察到的错误。运行时单独记录来源，说明本身不能充当验收通过证据。 |
| `--install-dependencies` | 默认按锁文件离线准备依赖。启用后允许安装步骤访问支持的软件包仓库，详见[运行环境](#environment)。 |
| `--plan-group-size N` | 验收计划每组处理的需求数，默认 16，整数 1–16。减小分组可缩短单次规划的输入。 |
| `--no-follow-ups` | 关闭工作流自动安排的后续动作，默认开启。 |
| `--no-supervisor` | 直接运行内层任务。默认启用外层监督、诊断及受控修复。 |
| `--full-result` | stdout 输出完整 JSON，默认输出任务摘要；监督进度写 stderr。 |

<a id="routing"></a>

## 2. 给每个角色选择执行器和模型

简单模式用 `--executor codex|claude|opencode|codebuddy` 选择共用后端（默认 codex），用 `--model ID` 指定模型。`--model default` 请求后端默认模型。Supervisor 默认跟随任务模型，也可以用 `--supervisor-model ID` 单独指定。

角色策略模式下，五个基础角色都必须填写。每个角色至少有一个、最多有两个绑定。绑定中 `backend` 必填，`model` 可选，省略表示交给后端选择。填写模型时使用该后端账号实际可调用的模型 ID。两个绑定可以使用同一后端的不同模型，但不能完全相同。普通受监督任务中，角色策略与全局 `--executor`、`--model`、`--supervisor-model` 及全局 API 连接参数互斥。

| 策略键 | 负责的调用 |
|---|---|
| `controller` | 安排下一步动作，也处理协调器输出格式。 |
| `executor` | 在授权工作目录中实施任务。 |
| `verifier` | 制订验收计划、核实语义及引用。 |
| `reviewer` | 审查需求覆盖、范围、候选就绪情况及检查器。 |
| `supervisor` | 监督器的默认绑定。可额外设置 `supervisor-diagnosis`、`supervisor-repair`、`supervisor-review`，分别覆盖诊断、修复和修复复核。 |

### 四个执行器共用 DeepSeek

仓库的 [mixed-deepseek.json](../examples/mixed-deepseek.json) 是可直接传给 `--role-policy` 的完整策略。已在 Docker 普通受监督任务中验证以下分工。配置的模型均为 `deepseek-flash`，连接使用同一个 `DEEPSEEK_API_KEY`。

| 角色 | 该策略中的绑定顺序 | 实际职责 |
|---|---|---|
| 协调 | OpenCode | 决定下一步动作 |
| 实施 | Codex → CodeBuddy | 修改任务工作区 |
| 验证 | Claude Code | 生成独立验收计划，由 CLI 对候选执行检查 |
| 评审 | CodeBuddy → Claude Code | 审查范围、候选就绪情况和验收覆盖 |
| 监督 | OpenCode → Codex | 监督调用需要 `runtime-diagnostics`；本例中 OpenCode 缺少该授权，发生监督模型调用时路由选择 Codex。修复复核单独绑定 Claude Code |

本机已安装四个后端时，在项目根目录运行：

```sh
node lib/cli/cli.js run --task examples/sum.md --role-policy examples/mixed-deepseek.json
```

用 `runtime/Dockerfile` 构建一次即可安装全部四个执行器。Docker 使用镜像内路径 `/opt/avenrail/examples/mixed-deepseek.json` 和 `--data-dir /state`。自定义策略可只读挂载，再将容器内路径传给 `--role-policy`。[Docker 构建与运行](../README.md#docker-中用四个执行器接-deepseek)

所有绑定都使用 DeepSeek 时，将 `independentReview` 和 `independentRepairReview` 设为 `false`。这两项控制跨后端、跨提供方的独立性要求。验证角色仍执行候选验收，评审角色仍核对覆盖，交付仍需通过两者。运行时先按顺序筛选符合条件的绑定；一次成功运行可能没有主动改派。查看各次调用的 `route.json` 可核对实际绑定，`routeChanges` 记录显式切换。

### 使用不同提供方进行独立复核

下面的完整策略假设任务无需业务环境变量，Codex 和 Claude 均已配置。实施交给 Claude，验收和复核交给 Codex。监督修复使用 Codex，修复复核独立使用 Claude。示例省略模型 ID 以便使用已配置的默认模型。要单独指定某个角色，例如将实施绑定改成 `{"backend":"claude","model":"sonnet"}`（前提是该账号支持此模型）。

```json
{
  "version": 1,
  "maxCalls": 80,
  "maxSwitches": 0,
  "independentReview": true,
  "independentRepairReview": true,
  "roles": {
    "controller": [{"backend": "codex"}],
    "executor": [{"backend": "claude"}],
    "verifier": [{"backend": "codex"}],
    "reviewer": [{"backend": "codex"}],
    "supervisor": [{"backend": "codex"}],
    "supervisor-review": [{"backend": "claude"}]
  },
  "allow": {
    "codex": ["source", "task-evidence", "runtime-diagnostics"],
    "claude": ["source", "task-evidence", "runtime-diagnostics"]
  }
}
```

| 策略字段 | 实际约束 |
|---|---|
| `version`、`roles`、`allow` | 必填。版本为 1。权限按后端授予；普通调用要求 `source` 与 `task-evidence`，监督调用还要求 `runtime-diagnostics`。任务载入业务变量时，相关路由还须允许 `task-environment`。空的 `allow` 会阻止调用。 |
| `independentReview` | 必填布尔值。开启后，Verifier 和 Reviewer 的后端及模型提供方都必须与已写入候选的执行方分开。同后端只换模型不满足独立要求。 |
| `independentRepairReview` | 必填布尔值。开启后，监督修复与对应复核也须使用不同后端和提供方。 |
| `maxCalls`、`maxSwitches` | 必填整数，分别至少为 1 和 0。工作进程与监督器共享调用及切换额度，重启也沿用。切换指同一角色改用备用绑定；各角色各用自己的首选不会消耗切换额度。 |
| `maxCostUsd` | 可选正数。当前有美元上限时仅 Claude 绑定可被选中。每次调用额度为 `maxCostUsd / maxCalls`；混合后端策略可能因此无可用路由。 |
| `connections` | 可选的命名连接表。角色绑定通过 `connection` 引用表中的名字；多个角色可共享一个连接。 |

### 运行时由协调器选择下一次实施的执行器

启用角色策略后，Controller 在 `delegate` 动作的 `action.nextExecutor` 中可以指定 `roles.executor` 里已授权的后端，留空则沿用当前绑定。要允许从 Codex 切到 Claude，可将 `roles.executor` 配为 `[{"backend":"codex"},{"backend":"claude"}]`，并预留至少一次 `maxSwitches`。这两个字段只是策略片段：还须给后端授权，并为独立验收保留合格的后端和提供方。如果两者都写过候选，开启独立验收后，两者都会被排除。

协调器提出选择时必须在 `evidenceRefs` 引用当前质量失败证据，以 `reason` 说明改派理由，并用 `expectedObservation` 描述下一步预期看到的结果。CLI 确认上次执行已停止、核对候选检查点和切换预算后记录变更，清除原实施会话。新绑定从这次委派开始生效，后续沿用；模型取自所选绑定。

协调器还可以在决策顶层填写 `nextBinding`，选择任一预配置角色的完整绑定。例如 `"nextBinding":"verifier:1"` 选择 Verifier 的第二项，`"nextBinding":"controller:1"` 对下一次协调调用生效。序号从 0 开始，空字符串沿用当前绑定；每次决策最多选一个，不能同时填写非空的 `action.nextExecutor`。两个模型可以使用相同后端，切换模型也占一次共享切换额度。按模型选择时使用 `nextBinding`。独立复核仍检查实际写入方的后端和提供方，仅换模型无法满足独立要求。

Supervisor 三个子角色可选择各自已配置的覆盖项，没有覆盖项的调用跟随 `supervisor`。已经发出的调用继续执行，下一次调用读取新的绑定并重新校验权限与独立性。选择发生实际变化时须提供与实施改派相同的证据和理由。遇到符合条件的网络或配额故障，由运行时检查后切换备用。可在运行记录的 `routeChanges` 核对切换原因、证据及前后绑定，再用 `calls` 核对实际调用。[决策字段](../src/orchestration/decision-schema.ts) · [委派校验](../src/orchestration/project-actions.ts) · [路由集成用例](../tests/integration/role-routing.test.ts)

<a id="connections"></a>

## 3. API、凭据与执行器

全局连接必须同时提供 `--api-base-url URL --api-key-env NAME`。NAME 是启动 CLI 的进程环境中已有的变量名。角色策略中使用同样的连接信息，例如将以下对象的 `connections` 字段合并到第 2 节策略的顶层。

```json
{
  "connections": {
    "ds": {
      "provider": "deepseek",
      "baseUrl": "https://api.deepseek.com",
      "apiKeyEnv": "DEEPSEEK_API_KEY"
    }
  }
}
```

对应角色可写成 `{"backend":"opencode","model":"deepseek-flash","connection":"ds"}`，同时在 `allow.opencode` 中声明所需范围。填写真实的提供方标识，独立复核会核对此值。URL 使用 HTTPS；回环地址可使用 HTTP。URL 中禁止附带凭据、查询参数或片段。Codex 自定义连接要求 Responses API，Claude 连接需兼容其原生客户端。

每个绑定分别填写 `backend`、`connection` 和 `model`。不同角色可使用不同密钥环境变量，同一个执行器在两个角色中也可选不同模型。模型 ID 由对应 API 提供方决定。以下是四后端示例中的连接地址。

| 执行器 | DeepSeek 的 `baseUrl` | 自定义 API 的要求 |
|---|---|---|
| Codex CLI | `https://api.deepseek.com` | 兼容 Responses API；使用显式 API 连接即可运行，无需 OpenAI 登录 |
| Claude Code | `https://api.deepseek.com/anthropic` | 兼容 Anthropic API |
| OpenCode、CodeBuddy | `https://api.deepseek.com/v1` | 当前适配器接受 DeepSeek 根地址及其 `/v1` 地址 |

仅需一种后端时，可直接运行下面的命令。先通过已有凭据管理方式将 `DEEPSEEK_API_KEY` 注入启动进程。

```sh
node lib/cli/cli.js run --task examples/sum.md --executor opencode \
  --api-base-url https://api.deepseek.com/v1 --api-key-env DEEPSEEK_API_KEY
```

当前适配器检查 OpenCode 版本 1.19.6、CodeBuddy 版本 2.185.0。这两个后端都要求显式 DeepSeek 连接，接受 `https://api.deepseek.com` 或其 `/v1` 地址，省略模型时使用 `deepseek-flash`。两者默认提供方相同，仅在它们之间切换不足以实现提供方独立复核。

<a id="budgets"></a>

## 4. 预算和停滞判断

| 参数 | 默认值 | 控制内容 |
|---|---:|---|
| `--max-seconds N` | 1200 秒 | 整个新任务的时间预算，要求有限正数。 |
| `--max-decisions N` | 24 | 协调决策数。一次决策可能需要多次模型调用。 |
| `--max-work-segments N` | 12 | 可委派的实施工作段数。 |
| `--controller-seconds N` | 300 秒 | 单次协调调用时限。 |
| `--executor-seconds N` | 600 秒 | 单次实施调用时限。 |
| `--verifier-seconds N` | 300 秒 | 单次验证调用时限，内层复核调用也归入此档。三个角色时限都要求有限正数。 |
| `--stall-seconds N` | 900 秒 | 监督器执行停滞阈值，至少 30 秒。 |
| `--milestone-seconds N` | 停滞阈值的 3 倍 | 成果停滞阈值，不能小于停滞阈值。 |
| `--unlimited` | 关闭 | 允许持续执行，放开常规总时长和决策、工作段预算。与显式总时长、角色时限、恢复时追加秒数互斥。路由额度、停滞监督和修复次数仍约束运行。 |

<a id="operations"></a>

## 5. 启动前检查、查看结果与恢复

```sh
node lib/cli/cli.js doctor --check-only --executor codex
node lib/cli/cli.js doctor --check-only --executor claude
node lib/cli/cli.js inspect RUN_ID --summary
node lib/cli/cli.js resume RUN_ID --additional-seconds 600
```

把 RUN_ID 替换成实际编号。如果启动时指定了 `--data-dir`，查看和恢复时都带上原目录。环境检查只针对所选后端。确认某次调用实际选择了什么，可查看运行目录内工作调用的 `calls/<序号>-<调用类型>/route.json`，核对角色、后端、模型、绑定序号和策略摘要。未显式指定模型时，回执的模型字段可为空。新任务退出码 0 表示 SUCCESS，2 表示 VERIFIED_CANDIDATE，其余正常返回的任务状态为 3。

恢复沿用原角色策略及 API 连接，改动绑定后恢复会被拒绝。停稳后可用 `--additional-seconds` 追加时间，也可用 `--plan-group-size` 调整后续规划。运行中要补充现场信息，可用 `observe RUN_ID --observation-file FILE`。已成功的任务不能继续恢复。

| 现象 | 核对位置 |
|---|---|
| `ROLE_ROUTE_BLOCKED` | 查看详细原因。无可用绑定时检查权限、独立复核要求、美元预算和候选绑定；额度用尽时检查调用数或切换数。 |
| `Role policy defines all model bindings` | 角色策略已指定模型绑定，移除冲突的全局后端和模型参数。 |
| `Missing model API key environment variable` | 检查启动进程是否获得了命名变量，业务 `--env-file` 不能代替模型凭据。 |
| 单次调用超时 | 检查对应角色的调用时限和总预算剩余时间；增大总时长不会提高已配置的角色时限。 |

### 到哪里找证据

以下路径相对于 `<数据目录>/runs/<运行编号>/`。有些文件会随运行阶段生成，定位具体失败时优先使用结果 JSON 中的证据路径。

| 文件或目录 | 用途 |
|---|---|
| `run.json` | 内层任务的需求、当前候选、验证编号及历史。 |
| `supervision.json` | 受监督运行的外层状态、停止阶段和事件。 |
| `calls/` | 角色调用的输入、输出和路由记录。 |
| `verifications/<验证编号>/` | 查阅封存计划、逐项观察和验证报告，核对其中的候选编号。 |
| `delivery-<验证编号>/` | 成功交付的源码和报告；以最终摘要返回的路径为准。 |

### 恢复参数速查

| 参数 | 生效条件与效果 |
|---|---|
| `--additional-seconds N` | 已确认停稳的未完成任务可追加正数秒。新截止时间从「现在」与「原截止时间」中较晚者起算，延长期限记入原运行记录。 |
| `--max-decisions N`、`--max-work-segments N` | 与追加秒数一起使用时表示**增量**，分别默认增加 24 次决策和 12 个工作段。显式增量须为正整数。 |
| `--controller-seconds N`、`--executor-seconds N`、`--verifier-seconds N` | 有限时模式下覆盖对应角色的单次时限，其余保留历史值。仅调整角色时限会沿用原总截止时间。 |
| `--env-file FILE` | 默认重读已记录的文件。任务环境摘要变化会使原验证失效，需要重新验收。 |
| `--use-installed-runtime` | 显式选择当前安装的 CLI，适用于受监督恢复。默认使用已批准的运行副本。 |
| `--recovery-verification ID` | 在已停稳的未完成任务中，从指定历史验证选择已记录的运行时。与上一项互斥，会核对归档及任务绑定。 |
| `--retry-sealed-plan ID` | 用同一次运行的验证编号（数字-数字）请求重试已封存计划。CLI 核对候选、契约、计划及既有观察，重用检查定义。 |
| `--repair-success-markers` | 与封存计划重试一起使用。仅当已完成的失败报告和命令观察能证明预期成功标记不匹配时，才允许纠正标记并重验。 |

`observe` 接受不超过 64 KiB 的 UTF-8 文件，返回 `QUEUED`、内容摘要与记录路径。对于正在等待业务答复的受监督任务，将答复提交给同一编号。若 `inspect` 提示进程清理未确认，先核对任务自己的进程记录，保留现场。

| 命令 | 退出码含义 |
|---|---|
| 标准 `run` | 0 已交付，2 为 `VERIFIED_CANDIDATE`，3 为其他正常返回的任务状态 |
| 标准 `resume` | 0 为 `SUCCESS`，其他正常返回的任务状态为 3 |
| `run --in-place` | 2 为 `REVIEW_REQUIRED`，其他正常返回的状态为 3 |
| `doctor --check-only` | 0 为 `PASS`，3 为先决条件未满足 |
| `inspect` | 运行记录尚未初始化时返回 `NOT_STARTED` 和退出码 1 |
| `capture` | 0 已取得全部画面，2 为不完整 |
| `replay` | 0 为 `LISTED` 或 `PASS`，2 为 `FAIL`，3 为其他正常结果（如需人工复核） |

命令抛出的参数或运行错误由 CLI 返回退出码 4。接入调度器时保留 stderr，并解析任务结果中的状态、原因及证据路径。

旧示例需显式使用 `run --legacy-profile web-2048|web-counter`。该入口读取 `--task`、`--data-dir`、`--max-seconds` 和 `--max-attempts`（1–3，默认 3）；上面的角色策略适用于 Next 任务。

实现依据：[启动与恢复参数](../src/cli/cli.ts)、[角色策略校验与路由](../src/agents/role-router.ts)、[单次调用时限](../src/agents/role-limits.ts)、[连接格式](../src/backends/model-connection.ts)、[计划分组](../src/acceptance/plan-batches.ts)、[监督器](../src/orchestration/supervisor.ts)。

<a id="environment"></a>

## 6. 运行环境、监督与依赖准备

### 工具路径与启动检查

| 启动进程变量 | 作用 |
|---|---|
| `AVENRAIL_CODEX_PATH` | 指向 Codex 可执行文件，用于 Codex 执行器。 |
| `AVENRAIL_CLAUDE_PATH` | 指向 Claude Code。当前适配器要求可识别的稳定版本 ≥ 2.1.248。 |
| `AVENRAIL_OPENCODE_PATH`、`AVENRAIL_CODEBUDDY_PATH` | 分别指定 OpenCode 和 CodeBuddy 可执行文件；版本要求见[模型连接](#connections)。 |
| `AVENRAIL_PYTHON_PATH` | 进程所有权管理器使用的 Python 3，默认命令为 `python3`。 |
| `AVENRAIL_UV_PYTHON` | uv 为任务安装锁定依赖时使用的已有解释器。 |

`doctor --check-only` 的 `checks` 列出工具路径、版本、Node、进程管理器和数据目录检查结果。数据目录尚不存在时检查最近的现有父目录。裸 `doctor` 会实际调用 Codex、测试会话续接及 Chromium，可能消耗额度；默认限时 300 秒，使用当前工作目录下的 `runtime-data/doctor/`。

### 任务环境文件

原生登录模式使用对应 CLI 已配置的会话。运行器环境可由 shell 注入，也可由 Node 在加载 CLI 前读取；业务环境则由 Avenrail 在处理任务时加载。以下示例展示两种同名参数各自的位置。将路径替换为现有配置文件。`.env.example` 仅提供占位值。

```sh
node --env-file=/absolute/runner.env lib/cli/cli.js run \
  --task examples/sum.md --env-file /absolute/task.env
```

任务环境文件示例（占位值）：

```dotenv
APP_MODE=acceptance
DATABASE_URL=postgresql://USERNAME:PASSWORD@127.0.0.1:5432/DATABASE
```

文件上限 64 KiB，每行一个 `NAME=value`；空行和以 `#` 起始的注释行会被略过。名称遵循 `[A-Z_][A-Z0-9_]*`。值去除两端空白，单引号保留字面内容，双引号按 JSON 字符串解析。重复名称取最后一行的值。加载器保留 `PATH`、`HOME`、`TMPDIR`、`SHELL`、`NODE_OPTIONS`、`NODE_PATH` 和以 `LD_`、`DYLD_`、`CODEX_`、`OPENAI_`、`ANTHROPIC_`、`AVENRAIL_` 开头的名称。连接引用的模型密钥变量也须留在启动进程环境中。

### 监督与依赖准备

发现停滞不允许盲目重放有副作用的操作。

Supervisor 在 Controller 下发写任务前核对实施目标，在角色交接时检查已记录的失败。新验收计划如果保留了之前失败的操作步骤、只改数字断言，执行前会交给只读 Supervisor 核对原始依据。它可以让协调器重拟动作，也可以让有依据的检查继续执行。运行期间默认每 1.5 秒巡检一次，达到执行或成果停滞时限的一半时，可以提前发起诊断。正在执行的角色在下一个安全交接点接收建议。诊断复用已配置的 Supervisor 模型和路由预算，记录保存在 `supervisors/<id>/attempts/<n>/live/`。

每条实时意见指定负责角色和具体需求、证据编号或运行节点，说明观察到了什么、下一步做什么、预期看到什么，以及观察不符时如何继续定位。失败报告存在时，诊断须引用该次验证的文件。Controller 根据意见安排下一步，Executor 或 Verifier 在对应交接点收到给自己的操作建议。独立复核者只收到原始证据路径。stderr 的 `live-review` 事件和 `inspect` 的 `supervision.events` 都显示意见，`adviceRef` 指向绑定了候选版本、修订号和证据路径的完整回执。

任务循环内的 `inspect` 动作清点当前项目。Supervisor 可读取封存的文件清单，通过内容摘要比对前后两次快照，文件数为零也是有效观测。连续两次清点得到相同的文件、内容和运行环境信息时，Controller 下一次须选其他动作。离线 npm 安装报告 `ENOTCACHED` 时，CLI 向 Controller 和 Supervisor 提供该次验证绑定的安装日志、下载策略和托管 Chromium 可执行文件的探测结果。实际浏览器行为由后续验收记录。

监督运行会将阶段、角色切换、诊断和修复事件以 JSON 行写入 stderr；stdout 只输出最终结果。`inspect` 的 `status` 显示外层监督状态，`taskStatus` 保留内层任务状态，`supervision` 提供具体停止阶段与错误，避免把运行器修复失败误读为用户缺少业务输入。

同一次工作进程中，连续三次实施、验证或交付动作因同一结构缺口失败，会触发监督诊断，即使期间候选内容发生变化；普通只读检查不会重置该计数。恢复时不重复累计之前的失败。运行时修复最多尝试三次，每次都需独立复核、编译和完整基线测试；失败详情传给下一次修复。三次未通过则以 `NEEDS_ATTENTION / repair-exhausted` 退出并保留证据，`--unlimited` 不取消这项保护。

任务命令使用启动 CLI 的系统用户权限（`current-user`）。角色策略中的 `allow` 决定哪些绑定能接收对应数据。宿主用户权限或容器挂载与网络配置决定命令实际可访问的资源。受管服务继续核对监听进程归属并在验收结束时清理。`--install-dependencies` 允许依赖准备步骤按锁文件联网补齐缓存。npm 默认使用离线模式，启用下载后优先使用缓存并允许访问 npm registry。项目根目录或 `backend/` 中的 `uv.lock` 由 CLI 用 uv 锁定安装到 `project/.runtime/venv`，先查任务离线缓存，启用下载且缓存缺失时由安装命令从 PyPI 获取锁定的软件包。需要指定已安装 Python 时，在启动 CLI 的环境中设置 `AVENRAIL_UV_PYTHON` 为解释器绝对路径。安装不会下载解释器或构建源码依赖。`<数据目录>/workspaces/<运行编号>/dependency-cache/uv` 是任务的 uv 缓存。项目虚拟环境不进入候选快照。

任务停稳后，`resume <运行编号> --data-dir <原目录> --use-installed-runtime` 可显式使用当前安装的 CLI。默认恢复继续使用该任务已批准的运行副本。切换会保留原运行编号、候选和修复记录。

<a id="in-place"></a>

## 7. 本地项目原地执行

`run --in-place --repo /absolute/git-root --task /absolute/git-root/task.md` 以项目根目录为执行器 cwd，复用已安装的依赖。可用 `--write-dir frontend` 指定任务允许修改的目录（由执行器遵守），`--service-url http://127.0.0.1:3000` 指定已有本机服务，`--executor` 选择执行器，`--model` 和 `--max-seconds` 设置模型和时限。只在明确允许修改该工作区时使用。

普通、原地及五角色任务默认以启动 CLI 的系统用户权限执行工具命令，运行记录标记为 `current-user`。命令可访问该用户可访问的文件和网络。原地任务会记录基线、候选和补丁，完成后进入人工复核。使用 DeepSeek 时，通过启动进程的环境注入密钥。

```sh
node lib/cli/cli.js run --in-place --executor claude \
  --repo /absolute/git-root --task /absolute/git-root/task.md \
  --model deepseek-flash --api-base-url https://api.deepseek.com/anthropic \
  --api-key-env DEEPSEEK_API_KEY
```


同一仓库通过进程管理器互斥执行。任务在数据目录的 runs/local-编号 下保存需求、开始和结束时的 Git 可见源码、命令调用记录及相对开始状态的 change.patch。已有暂存和未暂存修改按当前文件内容进入基线。整个执行期间避免同时编辑相同文件，期间其他编辑也会出现在差异中。使用 inspect 编号查看运行状态。生成结束为 REVIEW_REQUIRED（退出码 2），独立验收与正式交付仍使用标准任务流程。中断后保留现场，复核现有差异后可发起新任务。

原地任务指定 `--service-url` 后，执行器可以将截图计划写入环境变量 `AVENRAIL_BROWSER_PLAN` 指向的文件。例如：

```json
[{"path":"/login","viewport":"desktop","visibleText":"欢迎回来"},{"path":"/login","viewport":"mobile","visibleText":"欢迎回来"}]
```

执行器结束后，CLI 的进程管理器启动带 Chromium 沙箱的 Playwright，按计划访问同源服务并保存 PNG 和 browser/observations.json。每个视口使用新的匿名会话，可通过 visibleText 等待页面就绪。browserCapture 为 CAPTURED 表示请求的画面均已保存，INCOMPLETE 表示需要查阅失败记录。截图是页面观察证据，独立验收状态仍按原规则记录。

对已有服务进行单独的视觉复核，可执行 `capture --service-url URL --plan FILE --out NEW_DIR`，计划格式与原地任务相同。需要登录时，由操作者通过应用的正常登录流程取得本次会话，然后用管道传入 `--session-stdin`。输入为包含 origin 和 Playwright cookies 数组的 JSON，origin 必须与服务一致，Cookie 域名必须匹配。请使用内存管道传递会话。截图进程仅执行同源读取，并在输出目录记录视口、最终地址、主标题、水平溢出及 PNG。

原目录五角色执行可在上述 run --in-place 命令中添加 --five-roles。监督、协调、实施、验证和评审共享总时限与项目路径，依次启动独立模型会话，只有实施角色负责编辑项目，其余角色结束时检查工作树是否变化。每次调用在运行目录 calls/ 中记录角色、模型、原始输出和交接报告。监督检查验证和评审意见后要求继续修正或交给人工评审。HANDOFF 保留 REVIEW_REQUIRED 状态。


原地模式要求 `--repo` 是独立 Git 仓库的顶层目录，与 Avenrail 安装目录分离；任务文件须位于该项目内，数据目录与项目目录不可相互包含。`--write-dir` 默认是仓库根目录，指定子目录时该目录须已存在。`--max-seconds` 默认 1200，须为正整数。可接受的带值参数为 `--repo`、`--task`、`--data-dir`、`--write-dir`、`--service-url`、`--model`、`--max-seconds`。

截图计划为 1–12 项的 JSON 数组，文件上限 32 KiB。每项必填同源 `path`（以 `/` 开头，最多 2048 字符）及 `viewport`（`desktop` 为 1440 × 900，`mobile` 为 390 × 844）。可选 `theme` 为 `light` 或 `dark`，默认浅色；`visibleText` 为 1–256 字符。独立 `capture` 复用已有回环服务，输出目录须为新目录且父目录已存在。

<a id="review"></a>

## 8. 导出报告、重放检查与预览

在下列命令中，用成功摘要的 `delivery` 路径替换 `DELIVERY`，用任务编号替换 `RUN_ID`。报告若已随交付生成，可直接打开摘要中 `review` 指向的 HTML。

```sh
node lib/cli/cli.js inspect RUN_ID --report ./acceptance.html
node lib/cli/cli.js replay DELIVERY --list
node lib/cli/cli.js replay DELIVERY --check CHECK_ID --out ./replay-one
node lib/cli/cli.js replay DELIVERY --all --out ./replay-all
```

- **导出报告**：使用新的 `.html` 文件路径，与 `--summary` 二选一。便携报告导出到原交付目录之外，保留配套页面和证据。未完成任务也可导出当前及历史验收情况。
- **选择检查**：从 `--list` 输出取得 `CHECK_ID`、方法、需求和依赖关系。`--check` 自动包含前置检查。`--list`、`--check`、`--all` 三选一。
- **重放环境**：`--out` 使用交付目录之外的新目录，父目录须已存在。需要业务变量时，通过 `--env-file FILE` 提供与交付清单一致的变量名；允许联网准备锁定依赖时显式加 `--install-dependencies`。
- **读取结论**：重放从交付源码快照开始，结果写入输出目录的 `result.json`，分项记录在 `check-*/result.json`。语义检查返回 `MANUAL_REVIEW`，由复核者结合引用的源码和需求判断。
- **预览服务**：成功且停稳的 Next 任务若有已验证的 HTTP/browser 服务，可用 `preview RUN_ID --max-seconds 120` 启动前台预览。CLI 校验交付源码后输出访问地址，Ctrl+C 结束。使用原数据目录定位任务。
- **旧版示例**：`verify RUN_ID [--candidate ID]` 用于停稳的旧版任务。`preview RUN_ID --candidate ID` 或 `preview --dir DELIVERY` 可查看符合旧格式的交付。标准 Next 任务的验收由协调器管理。

[返回项目首页](../README.md)
