# avenrail Next 使用说明

这是在原 avenrail 中增量加入的自由任务运行路径。包名、目录、配置及旧运行记录保留；没有重命名或迁移。版本与实测范围见 `NEXT_RELEASE_CANDIDATE.json`、`ACCEPTANCE_NEXT_RESULTS.md`，不要将历史成功计作当前版本重跑。

## 启动

在本目录安装锁定依赖并构建：`npm ci`、`npm run build`。运行需要本机已登录的 Codex CLI、支持明确目录权限的原生 sandbox，以及 Node 22。浏览器任务还需要本机可用的 Playwright Chromium。沿用已有模型和登录，不创建第二套凭据。当前 package scripts 保留本机 Node 绝对路径；其他机器请使用自己的 Node 22 执行 `node --import tsx src/cli.ts ...` 或构建后的 `node lib/cli.js ...`。执行器还沿用 `src/executors/codex.ts` 中原有的本机 Codex 绝对路径；迁到别的机器须核对该路径并重新构建，尚未实测跨机器安装，不能只替换 Node 命令就假定可用。

```sh
npm run dev -- run --task /absolute/request.md --max-seconds 1200
npm run dev -- run --prompt '实现一个按输入区间合并重叠范围的本地工具，附使用说明和测试'
npm run dev -- run --task /absolute/change.md --repo /absolute/project
npm run dev -- inspect next-RUN_ID
npm run dev -- resume next-RUN_ID
npm run dev -- preview next-RUN_ID --max-seconds 600
```

`--data-dir /absolute/records` 可用于上述命令，读取时必须指定创建该运行时的同一目录。默认记录在产品目录 `runtime-data`。`--max-decisions` 默认 24，`--max-work-segments` 默认 12；总时间默认 1200 秒，包括所有模型、命令和检查，恢复不延期、不清零历史。Controller 实际决定调查、委派、验证、交付或停止；控制台显示公开行动依据，完整记录另存文件。

旧模式仅显式启用：`npm run dev -- run --legacy-profile web-2048 --task tasks/2048.md`。默认路径不接收 `--profile`，不按业务名称分派。API、CLI、库或设计任务不要求网页产物。

## 产物与检查

每个 `runtime-data/runs/next-*` 保存原要求、起点、原始模型事件、decisions/actions、候选及版本快照、封存后实际执行的验证计划、stdout/stderr、服务/浏览器观察、语义审查和最终覆盖审查。实际状态以 `run.json` 为准。只有同候选检查通过、完整原要求覆盖核对接受、源码一致且进程关闭确认后才签发 `SUCCESS`；失败、超时、未运行项保留。语义审查有明确范围，不能当作形式化正确性证明。

`delivery-<verificationId>/source` 是已检查源码；修改现有仓库时另含 `baseline.json`、`change.patch`、`APPLY.md` 及真正应用补丁后的比较记录。源码可以复制到自己的目录按交付 README 运行。Avenrail 不自动回写原仓库、提交或推送。补丁只应对照记录中的起点先在副本检查应用，避免覆盖随后新增的工作。

服务检查结束即关闭。`preview` 对适用且成功的服务交付另开前台预览副本，展示新端口；Ctrl-C 或时限会关闭并保存关闭事实。验收时的端口不是长期在线链接。安全停止的非最终检查点可 `resume`；写者状态未知或已完成的运行拒绝接续。接续依赖原暂存工作区仍存在；系统删除暂存目录后不自动重建执行现场，持久源码、补丁和记录仍保留。

## 本版边界

当前实测环境是 macOS 单机，使用明确任务目录与操作系统/工具链只读目录的原生权限。生成命令只继承最小环境，模型登录与项目命令分离；项目网络默认关闭或仅允许受管 loopback，不提供自动外网依赖下载。没有宿主无边界执行降级。外层执行环境若禁止嵌套原生 sandbox，需要在允许原生边界运行的环境启动，不能通过关闭产品边界解决。

现有项目复制纳入跟踪和未跟踪普通文件，并记录排除项；排除 `.git`、依赖缓存、历史控制目录及常见凭据文件。符号链接目前拒绝；指向项目目录外 Git 元数据的 worktree 不自动扩大授权，可能报告具体读取失败。未识别的敏感文件仍需在提供仓库前移除。本版不承诺强对抗多租户隔离或任意语言/操作系统；其他语言按可用工具实际运行并记录缺口。

费用金额未知时记录 `UNKNOWN`，不能把未知当零。小样本比较不支持“更快、更省或更可靠”的一般结论。未通过的发布项不会因已有其他成功而抹去。


## 连续交付本地验证版本（2026-11-01）

保留上述自由入口。验证模型现在在既有受限 scratch 写入固定 `plan.json`，确认后平台封存到调用目录；计划的源码保护、原要求引用、实际执行与最终覆盖门槛保持。超时写出的计划另存为 `unaccepted-plan-draft.json`，仅供同候选后续模型核对并重新确认，不作为已执行或通过证据。语义引用错误可由模型仅纠正引用一次，原 verdict/scope/limitations 保留，未知证据仍拒绝。

实际 CAD Viewer 交付及边界见 `../continuous-delivery-records/INCREMENT_002.md`。该次成功通过既有 runNext API 调配单次验收上限至 300 秒，总预算仍为 1200 秒；默认 CLI 的角色上限未因此修改，不能宣称该次配置就是默认运行结果。RC8 原发布记录与本地增量结果分别保留。
