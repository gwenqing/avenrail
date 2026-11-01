# 授权后安全应用与文件复验

这是在已验证 preflight 上新增的独立应用入口。`src/cli.ts`、Controller、动态验收和旧运行均未改写。程序不会生成真实授权，也不会从项目文件、旧记忆、CLI 开关或 preflight PASS 推断同意。本阶段运行严格使用新建的 **TEST/COPY** 副本；没有调用真实 CAD 目标，没有创建真实应用授权。

**程序无法核实对话中的同意。调用方必须在外部取得本次真实用户授权及对应文件系统写权限。** 授权 JSON 是调用方提供的明确记录，不是身份认证、签名或可信授权平台。拥有审计目录写权限的人也能破坏账本；应由调用方保护审计目录、授权来源及写权限。不能把复制来的授权文件当作取得真实同意的替代。

## 独立入口和 API

新增已构建入口 `lib/apply-cli.js`；TypeScript API 为 `src/safe-apply.ts`（运行时 `lib/safe-apply.js`）。只依赖 Node 内置模块；执行仍要求本机可用的 `/usr/bin/git` 及项目原有固定 Codex 原生 sandbox 启动器。源码构建/旧回归的依赖准备见下文。

| API | 作用 | 成功状态 |
|---|---|---|
| `reviewApplication({runId,dataDir,repo,scope})` | 重跑只读预检，输出可审阅 binding；不创建授权 | `REVIEW_READY` |
| `applyAuthorized({...input,review,authorization})` | 验证外部授权、加锁、重新预检并实际应用 | `APPLIED_FILE_VERIFIED` |
| `reverifyApplication({repo,application})` | 显式检查已完成应用、交付、审计和当前文件 | `FILE_REVERIFIED` |

`scope` 仅支持 `TEST_COPY` 或 `EXTERNAL_USER_APPROVAL`。后一项是为以后已取得真实授权的调用方保留的接口，本阶段未调用。未知 API 字段、CLI 参数、重复参数和缺值拒绝。目录及文件参数必须是无符号链接、无 `..`、完全规范化的绝对路径（macOS 临时目录用 `/private/tmp`，不要用链接 `/tmp`）。`application` 是应用审计目录，`review` 是审阅报告的 `report.json`，`authorization` 是外部提供的授权文件。成功退出 0；拒绝、执行、日志、清理或比较失败退出 3。

以下是 **TEST/COPY 专用** 调用形式。路径均为已由独立程序新建、标记的临时副本，不是生产目标。独立验收程序会自行生成这些参数及模拟授权，不需要手工填真实路径：

```sh
node /absolute/project/lib/apply-cli.js review \
  --run FIXTURE_RUN_ID --data-dir /private/tmp/TEST_COPY/records \
  --repo /private/tmp/TEST_COPY/original --scope TEST_COPY

node /absolute/project/lib/apply-cli.js apply \
  --run FIXTURE_RUN_ID --data-dir /private/tmp/TEST_COPY/records \
  --repo /private/tmp/TEST_COPY/original --scope TEST_COPY \
  --review /private/tmp/TEST_COPY/.avenrail-safe-apply-HASH/review-ID/report.json \
  --authorization /private/tmp/TEST_COPY/TEST-COPY-authorization-ID.json

node /absolute/project/lib/apply-cli.js reverify \
  --repo /private/tmp/TEST_COPY/original \
  --application /private/tmp/TEST_COPY/.avenrail-safe-apply-HASH/application-ID
```

TEST_COPY 要求目标父目录内 `SAFE_APPLY_TEST_COPY.json` 精确包含 `kind: TEST/COPY`、规范化 `repo`、`dataDir`、至少 16 字符 `token` 及字符串 `provenance`。此标记只用于限制 fixture 范围，不是授权。独立程序只在新建 UUID 目录内创建标记、仓库、records 与模拟授权。

## 审阅和授权记录

先执行 `review` 并审阅返回的 `binding`、`preflightPlan`、原始 preflight 报告及阻塞信息。审阅不会授权或消费授权。应用时必须再次提供该审阅报告和外部授权文件；授权文件必须位于目标、records 和产品目录之外，且祖先及文件均不能是链接。

授权记录只能包含下列字段（缺失或多余顶层字段均拒绝）：

| 字段 | 必要语义 |
|---|---|
| `schema` | 固定 `avenrail-application-authorization-v1` |
| `id` | 调用方分配的本次唯一 ID，16–120 位字母、数字或连字符；不能复用 |
| `purpose` | 与审阅 `scope` 完全相同 |
| `decision` | 精确 `AUTHORIZE_THIS_APPLICATION_ONCE`；任意布尔开关或 PASS 均无效 |
| `issuedAt` / `expiresAt` | 毫秒整数时间；签发不早于本次审阅完成且不在未来，尚未到期，有效期最多 24 小时 |
| `approver` / `externalEvidence` | 非空外部批准者标识及同意记录引用；由调用方在外部核实 |
| `binding` | 逐字段完全复制本次审阅输出的绑定；未知字段、缺失字段或任何不同均拒绝 |

TEST_COPY 的 `approver` 必须为 `TEST/COPY FIXTURE`，`externalEvidence` 必须以 `TEST/COPY SIMULATED; NOT REAL USER AUTHORIZATION; ` 开头。程序不提供创建真实授权的 API/CLI，本文也不提供可直接使用的真实授权记录。

绑定包括规范化目标和 records 路径、run/candidate/verification、交付路径及文件摘要、补丁摘要、preflight 计划/基线/变更摘要、完整封存证据摘要及其文件身份/权限元数据、当前平台源码及运行时摘要、Node/Git/sandbox 版本及启动文件摘要、执行边界摘要、目标文件/目录/HEAD/脏状态事实和固定审计位置。原始授权字节另存并核对摘要，格式变化也视作授权文件变化。

## 写前重新确认及范围

应用持有目标固定位置锁后，必须原样重跑现有生产只读 preflight（包括隔离副本中的真实 `git apply --check`、应用和交付逐文件比较）。旧 PASS 无法跳过此步骤。新结果须与授权审阅完全一致；仓库增删改、HEAD、索引/脏状态、交付、补丁、records、目录身份/权限、平台、工具版本或隔离边界变化都阻止本次写入。

随后保存备份，在实际目标上通过原生隔离运行 `git apply --check`，再按计划逐文件执行 `git apply --no-index -p2 --include=路径`。每次命令前后记录 argv、cwd、sandbox 参数、stdout/stderr、退出码、停止事实和文件快照。每个文件前检查所有当前输入、封存证据、平台和暂存补丁，命令后核对写入文件及未计划范围。只使用固定 Git 操作，禁用 hooks/fsmonitor；不运行模型、目标脚本、提交或推送。

为防止旧 preflight 中 Git 状态观察调用目标提供的 clean filter，新入口在调用它之前拒绝目标 `.gitattributes`、Git 属性/过滤器、未知 Git 配置节或键、include/worktree/alternates 等间接配置，并要求 PATH 首个 Git 解析为 `/usr/bin/git`。该保守门禁独立于旧 preflight，未更改旧实现。

本增量只支持安全的文本补丁和已有目录内普通文件。文件名限 ASCII 字母/数字/点/下划线/斜线/连字符；逐块检查 diff 头与 `---/+++` 文件头、计划路径及 100644/100755 模式。重命名、复制、二进制补丁、空文件无文件头补丁、仅模式变化、需新增父目录、文件/目录转换、链接、硬链接及特殊文件均安全拒绝。不会静默扩大支持范围。

沿用数据/凭据排除（`.git`、依赖、runtime-data、evidence、releases、`.env*`、npm/pypi 配置、密钥等），补丁不能触及它们。凭据文件只观察身份/权限/大小/时间元数据，不读取内容；未计划普通输入按字节及元数据检查，Git 历史与索引检查元数据和 HEAD/状态。旧预检无法安全处理的凭据目录及 `.netrc` 由新入口在读取内容前拒绝。排除文件的元数据检查不能证明攻击者未在两次观察之间改动后恢复。

## 固定审计、一次性消费及锁

每个目标固定使用父目录下 `.avenrail-safe-apply-<SHA256(规范目标路径)>/`，无需新数据库。不同 records 入口仍使用同一把锁与账本；调用方须拥有此父目录的写权限，并保留整个审计根目录。目标与 records、产品源码和审计区不能互相包含。

审计根内有 `review-*`、`application-*`、`reverify-*`、`lock/owner.json`、`consumed-<ID摘要>.json` 和 `completed-<ID摘要>.json`。应用审计保留原始授权、before/after、原始字节备份及摘要、暂存补丁、命令日志、逐文件 receipts、阶段 JSONL、最终报告和完成摘要。文件写入使用独占创建、限制权限与 fsync；不声称断电下的目录持久化事务。

只有授权匹配且新预检事实相同后才以独占创建消费 ID。消费发生在任何目标写入之前；即使后续备份、命令或复验失败，该 ID 也永久不能重试。没有自动恢复授权、清空账本、覆盖日志或回收旧锁的功能。锁只能协调使用此入口且保留账本的调用者；外部编辑器和其他 Git 命令不会遵守它。

## 失败、恢复与人工接管

目标命令前写入 WRITE_INTENT；成功、结果一致且已保存准确文件身份后才形成 receipt。若故障发生在命令中或 receipt 未确认，当前路径归属不明，保留备份并标记 `MANUAL_TAKEOVER_REQUIRED`。不能仅因当前字节恰好等于交付就推断写入者是本次应用。

对已完成 receipt，只有当前文件（或删除状态）、父目录身份/权限与记录完全一致，且备份原字节摘要正确时才尝试恢复本次路径。新增文件仅删除本次确认且未再变化的文件；已删除文件用独占创建恢复，避免覆盖后来新增工作；修改文件用 no-follow 文件句柄再次检查身份/内容后恢复。任何不一致都保留当前路径并转人工接管。失败报告始终保留为 FAIL；即使已确认路径恢复成功也不会改报应用成功或宣称全部撤销。

手工接管顺序：

1. 保留整个审计根、备份、一次性账本、阶段日志及遗留锁，不移动或覆盖旧运行。
2. 确认相关进程全部停止，与其他写入者协调；不能只凭 PID 文件推断进程已停止。
3. 对照 `before.json`、`backup-manifest.json`、`receipts.jsonl`、WRITE_INTENT/COMMAND_RESULT 和当前文件逐路径审查；日志不全时不推断未记录写入归属。
4. 仅在确认不会覆盖用户新增工作后手工恢复所需路径；不要整体复制备份覆盖仓库，不要 Git reset、重置索引或删除未计划文件。
5. 人工核对完成后才能处理遗留 `lock/`。再次应用必须重新审阅、重新预检并外部取得新 ID 授权；旧 ID 不解封。

SIGINT/SIGTERM 会请求停止当前子进程，再在确认停止后进行保守恢复和清理；未确认停止时不恢复、不释放锁。SIGKILL、断电、观察间瞬变、检查与写入之间的竞态不能由此方案完全解决。此接口不提供强原子性、内核级比较交换或任意崩溃自动恢复。

## 显式复验的含义

`reverify` 同样获取固定锁。它要求已成功完成的应用、固定完成账本与报告摘要一致、原授权/消费账本/预检计划/原输入和交付绑定一致、审计和备份未篡改、工具和平台未变化、封存交付/records 未变化，并再次比较每个计划文件、全部非排除输入、未计划和排除范围元数据、Git HEAD/状态、应用后的文件身份及资源清理事实。失败、缺少完成记录、重复应用、应用后用户编辑或篡改都会拒绝；复验只写新的仓库外审计。

成功仅表示本次已验收交付的**文件一致性复验**。不重跑动态验收，不在原目标运行任何项目命令。完整 3D 服务仍未验证。上一阶段原生 70 场景 PASS 保持原意；它及本阶段结果都不等于 Controller 实现运行已 SUCCESS。旧 BLOCKED/DEADLINE 证据全部保留。

## 开发者原样启动独立原生验收

仅在允许产品启动原生隔离的环境运行，输出父目录必须已存在且与源码互不包含：

```sh
apply_source=/absolute/path/to/project
apply_output_parent=$(mktemp -d /private/tmp/avenrail-apply-output.XXXXXX)
node "$apply_source/acceptance/run-apply-acceptance.mjs" \
  --source "$apply_source" \
  --dependencies /Users/admin/Documents/avenrail/Avenrail_TS_Build_1/node_modules \
  --output-parent "$apply_output_parent"
```

包装程序在源码外新建构建副本，只在那里链接指定的现有依赖，不下载；最后删除构建副本及依赖链接，保留新建的 TEST/COPY 仓库、records、授权、全部命令/快照和审计。程序不接收真实仓库参数，不导入产品测试或替换生产命令结果。fixture Git 创建/补丁命令也保存实际 argv、stdout/stderr、退出码和耗时。原生场景包括正常应用/复验、授权错误/过期/复用、写前事实变化、真实部分写入后的恢复、外部并发修改/新增、实际 Git 权限错误、进程信号停止、并发锁和排除输入保护。

退出 0 且 `productionAcceptance: PASS` 才表示完整新矩阵实际原生通过；退出 2 为 `PENDING_EXTERNAL_NATIVE_RUN`（保留具体 sandbox 拒绝），退出 1 为真实验收失败。没有 adapter 或无边界降级选项。未执行的正例、恢复和并发场景在 `unexecutedCases` 单列，不能算 PASS。

补充文件系统/解析检查可独立运行 `node acceptance/verify-apply-filesystem.mjs --lib /absolute/project/lib --output-parent /absolute/existing/temp`。它使用真实临时文件和 Git diff，但明确标记 `PASS_SUPPLEMENTAL_ONLY`，不证明原生应用完成。

另有 `node acceptance/verify-apply-rejections.mjs --lib /absolute/project/lib --output-parent /absolute/existing/temp`，用明确标记为“未经预检的无效审阅输入”的 fixture 直接调用生产 API，验证错误/过期/未知/已消费 ID 的早期拒绝及目标/records 零写入。它不伪造函数返回值，不尝试有效应用，结果为 `PASS_SUPPLEMENTAL_EARLY_REFUSALS_ONLY`；其中模拟的已消费账本不等于真实重复应用验收，后者仍属于外层原生矩阵。

完整构建与全部既有回归仍用 `acceptance/verify-product.mjs`，参数同包装程序。当前实际状态、证据索引和历史失败说明见 `APPLY_VALIDATION.md`；交付中没有依赖链接或原始 fixture 临时目录。
