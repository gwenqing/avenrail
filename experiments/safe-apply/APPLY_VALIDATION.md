# 本阶段交付与实际验证状态

产品增量实现、构建输出、独立验收程序及使用说明已交付。**新增应用的外层完整原生验收尚未完成：`PENDING_EXTERNAL_NATIVE_RUN`。** 不把实现交付、补充检查或上一阶段 preflight 原生 PASS 说成新应用矩阵已通过。

| 检查 | 实际结果 | 证据 |
|---|---|---|
| 最终源码构建、全部既有回归、交付 JS 对照 | PASS；55/55，0 失败/跳过/取消；总约 124 秒 | [最终回归汇总](apply-acceptance-evidence/regressions-final-pass/summary.json)、[原始测试输出](apply-acceptance-evidence/regressions-final-pass/regressions/stdout.txt) |
| 新应用原生独立矩阵（54 个计划场景） | 7 个早期拒绝 PASS；1 个原生就绪检查 PENDING；另 46 个未运行。`unexecutedCases` 合计 47，不计为通过 | [最终原生套件](apply-acceptance-evidence/native-final-pending/suite/summary.json)、[包装运行](apply-acceptance-evidence/native-final-pending/summary.json) |
| 实际文件系统/补丁解析补充检查 | 13/13 PASS_SUPPLEMENTAL_ONLY；保存真实 Git diff 命令及前后快照 | [汇总](apply-acceptance-evidence/filesystem-final-pass/summary.json)、[前快照](apply-acceptance-evidence/filesystem-final-pass/inputs.before.json)、[后快照](apply-acceptance-evidence/filesystem-final-pass/inputs.after.json) |
| 生产应用 API 早期拒绝补充检查 | 28/28 PASS_SUPPLEMENTAL_EARLY_REFUSALS_ONLY；每次确认目标和 records 零写入，未调用预检/应用命令 | [汇总](apply-acceptance-evidence/early-refusals-pass/summary.json) |

最终原生包装运行退出 2，耗时约 24 秒，构建和原生子进程均确认停止，没有超时。生产预检实际 stderr 为 `sandbox-exec: sandbox_apply: Operation not permitted`；原始命令、stdout/stderr、preflight 报告、审阅失败报告和独立前后快照均在套件 `scenario-evidence/` 中，未改写结果、未使用无边界 fallback。正常应用、真实复用授权、部分写入恢复、信号停止、并发保护和凭据保持等依赖原生能力的场景仍需在允许原生隔离的环境原样运行，不声称已完成。

28 项早期拒绝检查使用明确注明“未经预检的无效输入”的 TEST/COPY 审阅 envelope 与模拟授权，实际调用生产 API；仅用于验证错误绑定、过期、未知字段、缺失明确决策、标签及已存在 fixture 消费 ID 的拒绝。它不创建有效审阅结果、不替换函数返回值、不尝试有效应用；模拟的已消费账本不证明真实重复应用已通过。所有结果都有原调用参数、授权范围、产品持久报告、目标/records 前后快照及耗时，目录内 marker 和授权均为 TEST/COPY。

首轮原生运行也保留在 [首次包装失败](apply-acceptance-evidence/native-attempt-1-preserved-source-drift-failure/summary.json)。当时在套件运行期间同步了三个新增的编译文件，包装程序的源码不变断言按规则 FAIL；内部原生套件已如实记录 PENDING。后续冻结 src/lib 后重新完整运行，最终包装确认 `sourceUnchanged: true`。中间版本的 55 项回归记录也保留，不用它覆盖最终记录。

最终构建/回归后只增加补充拒绝驱动、文档和证据归档，产品 src/lib 未再修改。`artifact-integrity.json` 核对最终 src/lib 与构建/回归快照一致、全部上一阶段原文件逐字节保留、交付无链接或依赖目录，并核对归档文件摘要。`archive-index.json` 保存 422 份原始证据的来源路径与 SHA-256；归档不修改报告内的原绝对路径。未把原始 fixture 仓库、records 运行源目录、构建副本、依赖链接或特殊文件装入交付，仅保留审计、命令、授权范围和快照。

没有访问或应用真实 CAD 仓库，没有创建真实应用授权，没有写入真实旧运行。所有新授权/写入测试仅限新建、有 UUID 及 TEST/COPY 标记的临时目录。依赖仅在源码外构建副本中链接指定既有 node_modules；没有下载依赖。

上一阶段的 `preflight-native-acceptance-evidence/`、`previous-acceptance-evidence/`、真实交付参考以及原有 Controller/动态验收/通用入口完整保留。上一阶段 70 场景真实原生 PASS 仍成立；旧 BLOCKED/DEADLINE 也不删除、不改称 SUCCESS。本阶段既不声称 Controller 已 SUCCESS，也不声称完整 3D 服务已验证。

后续外层执行方式、API/CLI 参数、授权 schema、保守支持范围和人工接管步骤见 [APPLY_USAGE.md](APPLY_USAGE.md)。本阶段验收意图及接续补充项见 [APPLY_ACCEPTANCE_INTENT.md](APPLY_ACCEPTANCE_INTENT.md)。
