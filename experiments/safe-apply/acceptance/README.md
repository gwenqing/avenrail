# preflight 独立验收程序

本目录是测试驱动程序，不提供应用补丁功能。默认真实启动构建后的生产 `preflight` CLI，生产 CLI 继续使用原生 sandbox。只有明确传入 `--mode adapter` 才会通过公开 API 使用测试适配器，报告为 `TEST_ONLY_RUNNER`，不能证明生产原生验收完成。

## 开发者启动外层原生验收

在用户已授权、允许产品启动原生隔离的环境运行。把 `preflight_source` 改为本交付 `project/` 的绝对路径；输出父目录须已存在，与源码互不包含。下面先创建一个新的临时输出父目录，不使用真实 CAD Viewer 作 fixture。

```sh
preflight_source=/absolute/path/to/project
preflight_output_parent=$(mktemp -d /private/tmp/avenrail-preflight-output.XXXXXX)
/Users/admin/.nvm/versions/node/v22.22.2/bin/node \
  "$preflight_source/acceptance/run-preflight-acceptance.mjs" \
  --source "$preflight_source" \
  --dependencies /Users/admin/Documents/avenrail/Avenrail_TS_Build_1/node_modules \
  --output-parent "$preflight_output_parent" \
  --mode native
```

程序只在自己新建并标记的临时目录中复制、构建和制造负例。仅在源码外构建副本内链接现有依赖，不下载依赖。正常或异常结束均保留报告及夹具；正常收尾删除构建副本及其中的依赖链接。输出第一行给出 `PREPARED_ACCEPTANCE_OUTPUT`，最后一行给出汇总路径。

每次运行分配 UUID 标记和全新目录，不复用旧目录，不会往旧副本重复建立 `node_modules` 链接。程序不接收真实目标或真实 records 参数。原目标参数全部来自本次生成的 fixture；负例中的 `/untrusted/never-read` 只作为应拒绝的记录字符串，不读取该路径。

## 已准备好生产 CLI 时直接运行

CLI 必须是有依赖可解析的产品副本内的 `lib/cli.js`。依赖未放进本交付；直接从裸交付目录执行 CLI 会在导入依赖时失败。上面的包装程序会准备依赖和构建，通常直接用它。

```sh
/Users/admin/.nvm/versions/node/v22.22.2/bin/node \
  /absolute/project/acceptance/preflight-acceptance.mjs \
  --cli /absolute/prepared-product/lib/cli.js \
  --node /Users/admin/.nvm/versions/node/v22.22.2/bin/node \
  --output-parent /absolute/existing/temporary-output \
  --mode native
```

`--cli`、`--output-parent` 必填，`--node` 默认当前 Node，`--mode` 默认 `native`。未知参数、重复参数和缺值会失败。所有命令均以 argv 数组启动，不拼接 shell。`--help` 展示用法。

## 判定与保留内容

| 结果 | 退出码 | 含义 |
|---|---:|---|
| `PASS`，`productionAcceptance: PASS` | 0 | 原生模式全部 70 场景实际完成 |
| `PASS_TEST_ONLY_RUNNER` | 0 | 适配器矩阵通过；生产验收仍为 `PENDING_EXTERNAL_NATIVE_RUN` |
| `PENDING_EXTERNAL_NATIVE_RUN` | 2 | 原生正常场景实测遇到 `sandbox_apply: Operation not permitted`；不能算拒绝或原生通过 |
| `FAIL` | 1 | 断言、输入完整性、命令、报告或其他环境错误；查看原始输出 |

`--mode both` 先适配器后原生；适配器失败则停止，原生环境阻塞返回 2。该模式用于产品自身独立验收，不把适配器当作原生降级。无法运行或未完成原生矩阵时，`productionAcceptance` 始终保持 `PENDING_EXTERNAL_NATIVE_RUN`；未知错误额外标记为 `FAIL`，不会自动忽略。

每个场景保留：实际 CLI argv、cwd、开始结束时间、退出码和停止事实、原始 stdout/stderr、产品原始报告及 `PLAN.md`、命令原始日志、独立 `inputs.before.json` / `inputs.after.json`、场景 `result.json`。套件 `summary.json` 保存计划清单、已执行与未执行场景、生产验收状态；同时保存产品输入的前后快照。夹具留在带标记的 `case-*`，原始审计在该夹具 `records/preflight-*`。结束后可以自行归档输出根目录；确认不再需要时只删除这次分配的输出目录。

正常场景要求 CLI 为 0、持久报告为 PASS、两次原生 Git 检查/应用命令实际成功、结果逐文件匹配已验收交付、停止与清理确认、授权/应用均为 false。拒绝场景要求 CLI 非零、持久报告 FAIL、有对应检查失败和阻塞原因、命令基础设施没有被当作安全拒绝、所有原输入前后完全一致。**负例如果最终返回 PASS，必定失败。**

补丁负例可以在身份/证据绑定、真实 `git apply` 或最终副本文件比较阶段被拒绝。早期拒绝不要求伪造 Git 日志；Git 返回 0 也不能单独证明补丁安全。例如旧独立计划的 `not a git patch` 在当前 Git 的 `--allow-empty` 下作为空操作成功，产品最终逐文件比较仍正确拒绝。这个失败报告及原始命令已保留，不强求检查必须在 `git apply --check` 失败。

快照独立遍历所有目标文件及目录模式、链接文本、完整 `.git` 和指定运行记录，不使用产品的 unchanged 声明代替比较。被测数据的负例修改先完成，再取调用前快照，故证明的是 **preflight 不再修改原输入**。快照不声称排除两次观察之间发生又恢复的瞬时变化。错误目标副本、链接指向的哨兵目录也被比较。运行不启动后台服务、不提交、不推送。

## 覆盖与独立来源

70 场景包括：普通与 Git 仓库通过、目标增改删、HEAD 空提交、只改索引的脏状态、补丁/候选/交付/基线篡改、缺失封存证据与各绑定字段、错候选/验证/方法/必要性、未知状态、错目标、run/交付/补丁路径逃逸、目标祖先/候选/依赖目录符号链接、外部 Git 指针、无效和错误结果补丁，以及非法 CLI 参数。

额外覆盖旧语义审查指出的计划外观察、同 ID 冲突、未知/重复平台观察、矛盾候选/验证/文件/命令/边界/基线路径。正例保留计划内可选 FAIL 和真实 Next 平台格式中两份合法的原输入观察。

夹具、补丁生成、矩阵变体和审计断言复用并整理自 `previous-acceptance-evidence/plan.json` 的 `independent-preflight-copy-matrix` 与 `compiled-cli-native-readonly`，不导入候选自带测试或项目构造函数。补充的断言、独立哈希/遍历/进程生命周期也在本目录。适配器仅导入公开 `preflight` API；默认原生模式不导入该 API。`real-delivery-reference/` 只在本地核对实际字节和格式，不追踪其中的外部绝对路径。

## 完整构建与既有回归

```sh
/Users/admin/.nvm/versions/node/v22.22.2/bin/node \
  "$preflight_source/acceptance/verify-product.mjs" \
  --source "$preflight_source" \
  --dependencies /Users/admin/Documents/avenrail/Avenrail_TS_Build_1/node_modules \
  --output-parent "$preflight_output_parent"
```

该程序在另一份临时依赖副本执行原有 `node --run build` 和 `node --run test`，保留完整输出，要求 8 个既有测试文件零失败、零跳过、零取消，并核对每个源码模块生成的 JS 与交付 `lib/` 一致。它不冒充原生 CLI 验收。构建副本最终删除，源码及依赖目录不写入。

## 真实原路径预检另列

旧真实原路径 PASS、旧 BLOCKED/DEADLINE、原生 sandbox 失败和独立检查失败均保留于 `previous-acceptance-evidence/`，本轮不改写。70 场景原生验收通过仍不等于重新检查了真实 CAD 原路径。在拥有原路径访问权限的产品环境，另作实际调用并保留 stdout 指向的审计：

```sh
node /absolute/prepared-product/lib/cli.js preflight next-2026-11-01T10-56-05-686Z \
  --data-dir /Users/admin/Documents/avenrail/continuous-delivery-records/cad-viewer-cd3b \
  --repo /Users/admin/Documents/cad-viewer
```

这是只读预检，不提供应用授权。报告写入 records 下新的审计目录，不写真实 CAD 或旧运行。真实原路径历史 PASS 见 `previous-acceptance-evidence/real-preflight-audit.json`；本轮未重新调用真实原路径。后续安全应用仍须另按用户授权推进。
