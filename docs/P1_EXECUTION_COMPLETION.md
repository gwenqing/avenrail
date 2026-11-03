# P1 后续实现：条件衔接、检查计划复用、第二模型执行器

基于已合并的 PR #1/#2。本增量补齐条件动作衔接、检查计划复用和 Claude 执行器，并包含本机原生复核发现的隔离与验收交接修复。

> 此前本机合并前复核（2026-11-03）：构建与 192 项回归通过，6 组原生权限回归通过；分阶段 Codex/Claude 新建和修复任务及额外独立行为检查通过。详见文末。早期 Draft / NOT_RUN 内容为当时的历史记录。

> 后续扩展复核（2026-11-03）：构建和 201 项回归通过，补齐受限范围内的网页、HTTP、受控中断和双向切换原生验证，包含修复与保留失败。详见 [扩展复核记录](P1_NATIVE_WEB_RECOVERY.md)。

## 已实现

### Controller 授权的条件衔接

Decision 增加 `onSuccess` 和 `reuseVerificationId`。`delegate` 可以选择 `return`、`verify`、`verify-and-finalize`；`verify` 可以选择 `return`、`finalize`；其他动作只允许 `return`。兼容旧决策省略字段，默认返回 Controller。

运行时只在源动作成功、写者已停止、候选及契约仍一致、预算尚未耗尽时消费一次性 ticket。进入 finalize 还必须有当前绑定的 PASS。实际文件清单摘要会重新核验。自动动作有独立 revision，消耗同一个动作总预算，写入 decisions/actions，并标注 `controller-authorized-follow-up` 与原 Controller revision。模型不能伪造该 provenance。停止、失败、证据不足都会返回 Controller 或按既有安全规则停止；不会自动重试执行工作段。

所有实际检查、语义检查、独立覆盖审查和交付 Gate 仍然运行。`--no-follow-ups` 可关闭自动衔接。重启后的 pending ticket 丢弃并留痕，必须重新由 Controller 决策，不自动重放未知副作用。

### 复用计划，不复用 PASS

Controller 显式选择本运行 `reusablePlans` 中的 verification ID。原计划文件字节、原计划/候选绑定、需求契约、产品源码版本、Node 路径/版本、模型后端及隔离实现身份都需匹配。

默认保护包配置、依赖锁文件和测试文件；Verifier 可用 `reuseGuards` 指定额外稳定文件。新增、删除、修改保护文件，入口消失、检查引用本运行旧工作区的绝对路径，计划遭改写、符号链接逃逸，契约或运行环境变化都会拒绝复用。错误返回 Controller，不偷偷取旧 PASS，也不静默扩大权限。

允许实现文件变化，因此修复后的候选可以复用同一检查定义。每次仍在新的验证副本中完整执行命令/HTTP/浏览器/语义检查，生成新 verification ID，重新绑定所有观察。最终覆盖审查保持独立。`planReuse` 记录来源，原失败保留。

这些校验不等于任意接口语义证明：Controller 仍须判断接口假设是否有效，生成检查仍可能不充分。元数据或文件摘要不能证明测试本身正确。已知或疑似检查器错误应生成新计划，不应复用。

### Claude 模型执行器及独立工具隔离边界

新增后端接口、统一结果解析与 backend-scoped session；默认仍为 Codex。Claude CLI 是第二个实际实现，不是假装兼容 Codex JSONL。各角色读取归一化输出，保留原始 native 日志。切换后端建立新会话，清空旧验证资格，不重置 deadline、调用历史、候选或失败记录。

Claude 使用 print/stream-json 和 json-schema（必要时）、明确 resume ID；必须有严格成功 terminal，进程退出和工具进程停止均确认，才接受一次 GENERATED。GENERATED 不是任务 SUCCESS。缺少必要 CLI 能力直接 BLOCKED，不回退到放宽权限的命令。

**没有让第二个 CLI 获得宿主全权限工具。** 内置工具通过 `--tools ""` 禁用，`--strict-mcp-config` 仅配置本次 Avenrail MCP；setting sources 置空、slash commands 禁用、restricted 模式开启，权限使用 dontAsk，仅允许 `mcp__avenrail__run`。该唯一工具通过认证的本地 HTTP MCP broker 进入 Avenrail 命令隔离。Broker 验证 origin/host/token、相对工作目录、参数和时限，串行执行；重复请求 ID 不重复产生副作用，异常停止不能由 stdout 伪造。

只读角色只能写授权 scratch，工具命令不继承模型凭据环境，临时 MCP 凭据文件明确禁止工具读取并在结束后删除。模型 CLI 本身使用其原生认证。管理员 managed hooks/策略与 CLI 宿主是受信任前提，不宣称抵御恶意 CLI 或强多租户攻击。

**模型后端已可选，但工具隔离仍使用现有 `codex sandbox`。** `isolation.ts` 把该依赖与 Agent 协议分开；本次并未新增另一种 OS 沙箱。因此 Claude 路径仍需可用的 Codex sandbox 可执行文件，不是“机器完全不需要安装 Codex”。默认 Codex 的原生命令参数和权限行为有逐项等价回归。

## 使用

```sh
cd Avenrail_TS_Build_1
npm ci
npm run build
npm test
export AVENRAIL_CODEX_PATH="$(command -v codex)"
export AVENRAIL_CLAUDE_PATH="$(command -v claude)"
# 分别完成各 CLI 原生登录；不要向仓库复制凭据。
npm run dev -- run --executor codex --prompt '你的需求'
npm run dev -- run --executor claude --prompt '你的需求'
npm run dev -- run --executor codex --no-follow-ups --prompt '你的需求'
# 不指定 --executor 时 resume 保留原后端；显式切换清空跨后端会话及旧验证资格。
npm run dev -- resume next-RUN_ID --executor claude
```

`doctor` 仍是原有 Codex 环境探测，不伪称验证了 Claude。Claude CLI 必须支持 `--restricted` 等本实现使用的选项；运行前要求可识别的正式版本 >= 2.1.248，并用完整安全参数加 `--help` 做无模型预检；不再根据 help 文本是否列出参数判断能力。旧版本、未知/预发布版本、预检失败或超时均拒绝。

本轮没有改动依赖或锁文件，HTTP MCP broker 使用 Node 内置模块。

## 已执行验证与未验证项

本次环境 Linux / Node v22.16.0 / TypeScript 5.8.3，网络无法下载锁定依赖。定向测试实际 **90/90 PASS**：49 个核心协议/计划/解析/隔离参数测试；11 个 broker/适配器测试；1 个主循环父测试及 29 个子断言。没有跳过、取消或失败。新模块及这些测试严格类型检查通过。

主循环共运行 26 个场景，包括此前 P0/P1 反例；模型、原生沙箱及部分进程边界是明确替身，文件、Node 命令和 Git diff/apply 实际执行。Claude 适配器使用真实子进程、HTTP MCP 请求、文件写入、取消和进程清理，但 CLI 是明确的协议 fixture，不是真实 Claude 模型，测试工具 runner 不提供 native sandbox。不得将其计入自主任务成功率或原生权限验收。

固定正常场景从 6 次角色调用减少为 4 次（Controller、Executor、Verifier、Coverage），命令检查数和交付源码摘要相同；仅设计仍有语义调用。修复场景两次真实执行检查，第一次 FAIL、第二次 PASS，但计划生成只有一次。这是确定性接线结果，不是实际模型延迟、Token 或金额收益。

首轮适配器测试出现“会话切换被拒绝但诊断分类缺失”的失败，修正解析器错误分类后全部回归通过，未放宽成功判据。

尚未执行：锁定依赖的完整 npm build/test，真实 Codex/Claude 模型任务，受支持 macOS 原生隔离、真实 HTTP/浏览器验收、原生会话恢复/切换和完整历史发布集。PR 保持 Draft。

### 原生复核入口

在支持原生隔离、两个 CLI 的认证或用户授权的 API 环境已配置的机器上，阅读脚本后显式运行：

```sh
node --import tsx scripts/p1-native-smoke.ts --run-native --executor both
```

该脚本真实消耗模型用量：对两个模型后端分别执行新库开发、现有仓库修复，并使用隔离命令独立检查实际行为，保存所有失败和原始运行。不是全量能力基准，也不替代浏览器/取消/恢复的 native 验证。金额未知仍为 UNKNOWN。

## 技术依据

接口依据官方文档核对；使用者仍须以本机 CLI capability 与实际 native smoke 为准。

- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/mcp
- https://code.claude.com/docs/en/settings-reference
- https://modelcontextprotocol.io/specification/2025-03-26/basic/transports

序列化状态仍不是 WAL；本次不承诺恰好执行一次或任意崩溃自动恢复。需求初始遗漏/误分类、检查器语义错误仍是 P0 文档列出的剩余边界。

## 2026-11-02 CLI 探测修复验证

官方 CLI reference 明确 help 不列出全部参数，restricted 从 2.1.248 开始支持。原实现对“仅输出 Usage、但实际支持参数”的协议 fixture 返回 BLOCKED；修复后同一反例完成真实子进程/HTTP broker 流程。

版本按数值比较，接受纯三段版本或官方 `(Claude Code)` 后缀；拒绝旧版、未知和预发布标识。完整 argv 的 help 预检包含 schema/resume，不发送 prompt，不发起模型调用。保留 restricted、空 tools、dontAsk、严格 MCP、禁用 hooks 等配置；失败不放宽参数重试。

注意：help 可能提前退出，预检成功不等于逐项能力或隔离证明。版本是官方支持的主要依据，CLI 二进制/管理员策略仍需信任；真实运行保留完整安全 argv。不支持参数导致非零退出仍不能获得 GENERATED。不能防御伪造版本或静默忽略参数的恶意 CLI。

本轮环境 Node v24.22.1 / Linux，没有 tsx/TypeScript 编译器及真实 Claude/Codex CLI。通过 Node 内置 stripTypeScriptTypes 将定向源码转换为 JS 后使用 node:test 执行：62 项适配器/核心测试 + 30 项主循环测试，92/92 PASS。新增正反例覆盖不完整 help、版本边界、未知版本、restricted/strict MCP 拒绝、版本退出失败、预检超时和零模型/工具启动；已有 Codex 默认隔离参数与会话兼容测试通过。主循环仍使用明确模型/隔离替身。初次主循环检查缺少本地源文件，补齐相同基线文件后通过；不是产品修复。

没有执行 npm ci、完整 build/npm test 或严格类型检查；没有真实 CLI、模型、macOS 隔离验证。可进入受支持机器上的原生验收阶段，继续保持 Draft，尚不能认定可发布。

### 同日后续：完整依赖与正式测试已补齐

以下结果更新前一节的环境限制，不覆盖此前运行记录。

- 从提交 `e40e27b77be55a454bb99637d6efe398b91fbd95` 读取完整 Avenrail_TS_Build_1 文件；未改动 package.json 或锁文件。
- 在 Linux / Node v24.22.1 上，先 ignore-scripts 安装成功，再完成正常 `npm ci --no-audit --no-fund --fetch-retries=0 --fetch-timeout=10000`（包括安装脚本），使用锁定 TypeScript 7.0.2 / tsx 4.23.15。
- 正式 `npm run build` PASS；正常 npm ci 后再次 build PASS。
- 正式 `npm test` 首轮 176/180：4 项测试因写死的 `/private/tmp` 在 Linux 不存在而 ENOENT。准备该目录后 180/180 PASS；正常 npm ci 后最终重跑仍 180/180 PASS，0 失败/跳过/取消。没有修改测试源码或断言。
- 定向测试严格类型检查 PASS：`node_modules/.bin/tsc --ignoreConfig --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --types node tests/claude-backend.test.ts tests/completion-core.test.ts tests/completion-runtime.test.ts`。
- 发现未加入 PATH 的 `/opt/codex/bin/codex`，版本 `0.166.0-alpha.1`；version/sandbox help 能运行。通过产品原始 codexIsolation 参数启动最小无模型写文件命令，10 秒超时（ETIMEDOUT），未创建目标文件；无残留该探测进程。原因未确认，不宣称是产品 bug 或原生隔离成功。
- Claude CLI 仍不可用，未执行真实 Claude 参数解析/模型调用；未验证 macOS、真实模型双后端任务、HTTP/浏览器、原生取消/恢复。查询该提交未返回 PR workflow run，不能声称远端 CI 已绿。

结论：完整构建、180 项正式自动化测试及定向严格类型检查门槛已通过。可以进入受支持机器的原生验收；原生验证仍阻塞，PR 保持 Draft，不具备发布验收结论。

## 本机合并前复核（2026-11-02）

macOS / Node v24.22.0；使用仓库锁定依赖（npm ci --offline 成功，依赖与锁文件未修改）。完整 npm run build PASS，完整 npm test **181/181 PASS**，无失败、跳过或取消。涉及 loopback 的测试在允许本机监听的环境执行。

继承 P0/P1 的目录初始化和占位需求迁移修复；使用真实持久化语义的 fixture 复核全部主循环路径。

上述完整回归仍包含显式模型与隔离替身，不代替真实模型端到端验证。真实运行记录保存在本机独立审查目录，未提交业务源码、模型日志或认证信息。

真实 Codex / macOS 原生隔离冒烟测试：新建库和已有项目修复均 SUCCESS，各 6 次真实角色调用；两份交付均经额外原生隔离命令独立验证，INDEPENDENT_PASS。修复场景保留原始 index.mjs、keep.txt，交付 keep.txt 字节不变，并实际通过补丁应用检查。两个场景首次 artifact/method 错配计划被拒绝，Controller 重新生成后通过；旧失败保留。自动 verify/finalize 衔接真实执行。

早期 Claude 调用曾受旧 CLI 版本和未配置 API 环境阻断；用户后续明确授权使用其已有自定义服务配置。认证值、模型日志和生成的应用保留在本机，不提交到仓库。


## 最终本机合并前复核（2026-11-03）

macOS / Node v24.22.0，锁定依赖未修改。完整 `npm run build` PASS；完整 `npm test` **192/192 PASS**，0 失败、跳过或取消。部分接线测试使用明确模型/隔离替身；另行执行下面的真实原生测试。

### 本机发现并修复的问题

- 显式工作区写权限与更具体的隐式 cwd 只读项冲突，导致 Claude 在项目子目录写文件被拒绝。消除隐式覆盖，保留显式只读根、denyRoots 和 cwd 敏感文件拒绝项。
- 生成计划与覆盖审查使用固定的已登记需求 ID、证据类别、契约摘要和引用元数据；运行后原有绑定、覆盖、停止和源码一致性 Gate 继续执行。初始引用提供原文例子，仍允许任意合法连续原文片段。Controller 视图隐藏未登记的 synthetic original 占位项，完整原始需求和实际旧需求保留。
- Controller 使用按动作区分的 action 传输结构，固定合法的 onSuccess/reuseVerificationId 组合；最终交付引用 verificationId，reuseVerificationId 必须为空。持久化决策保持原来的扁平格式，旧输出可读取；运行时仍独立验证全部条件。
- 计划 JSON 建议按数据参数写入，减少额外转义层。预期成功的可识别内联 Node 检查在执行前进行纯语法预检，支持本机 Node 的可擦除类型语法；预检不执行生成代码，不是业务验收证据。坏语法计划留存诊断并回到 Controller，不发布验收结果或可复用计划；之后仍须实际执行所有业务检查。真实产品失败继续保留并受原有历史冲突规则约束。

### 原生权限回归

新增 `scripts/isolation-native-smoke.ts`。**6/6 PASS**：授权子目录写入、子目录凭据拒绝、临时工作区之外控制文件的读写拒绝、显式禁区拒绝、只读角色及其 scratch 写入边界、显式只读子目录保护。修复前已实际复现授权子目录 EPERM；最终版本通过全部正反例。

### 分阶段真实后端任务

| CLI 后端 | 场景 | 实际角色调用 | 任务结果 | 额外原生独立检查 |
| --- | --- | ---: | --- | --- |
| Codex | 新建函数库 | 6 | SUCCESS | PASS |
| Claude | 新建函数库 | 5 | SUCCESS | PASS |
| Codex | 已有项目修复 | 6 | SUCCESS | PASS |
| Claude | 已有项目修复 | 4 | SUCCESS | PASS |

独立检查实际导入交付的 `sum(values)`，断言正负数、空数组和输入不变；修复场景额外确认原始 index.mjs / keep.txt 未改、交付 keep.txt 字节不变，实际补丁应用通过。全部停止已确认。各轮保留实际源码版本和失败记录；较早的超时、无效引用、计划格式/语法错误、字段错配没有改写成成功。

Codex CLI 0.163.0；Claude CLI 2.1.316，通过用户授权的既有自定义 API 配置运行，明确请求 `claude-sonnet-4-6`。服务内部模型路由身份未核实。Claude 新建及两个后端的最终定向修复测试使用每任务 1200 秒、Controller 180 秒、Executor 600 秒、Verifier/Coverage 300 秒。Codex 新建轮使用 900 秒总预算和原默认角色时限。生产默认角色时限保持 90/600/180 秒；测试中的放宽显式记录在 report.parameters / run.limits，不能据此宣称默认时限全部场景必成或获得性能收益。

原生脚本支持 `--case new|repair|both` 及 `--controller-seconds`、`--executor-seconds`、`--verifier-seconds`，用于定向复现并记录测试参数。认证通过既有 CLI 认证或调用进程环境配置，仓库不包含凭据。

仍未全量复核：真实 HTTP/浏览器产品链路、全部原生会话恢复/切换组合和完整历史发布集。这些少量真实任务及严格拒绝路径，不构成通用自主成功率、任意测试预言机、Token/金额收益或正式稳定版结论。
