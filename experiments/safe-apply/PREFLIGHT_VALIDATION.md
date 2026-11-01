# 本次只读 preflight 维护验收（2026-11-01）

状态：本地副本回归正在最后冻结复跑。生产原生预检仍有环境阻塞；真实 CAD Viewer 预检未执行。未授权、未应用。

## 范围及实施前意图

本次实施前记录见 `PREFLIGHT_CURRENT_ACCEPTANCE_INTENT.md`。仅维护独立源码副本，沿用已有 observeInput、copyInput、writePatch、commandRunner 和进程停止机制。不新增真实回写、提交、推送、Controller、动态验收、业务 profile、契约 DSL 或通用入口。原请求的停止确认、同候选同验证、当前目标观察、补丁副本实跑、失败审计、只读和授权边界均保留。

具体修复：畸形 preflight 参数进入审计而不在入口提前抛错；封存计划与观察记录核对检查 ID、必要性和方法，拒绝未知观察状态；主流程和失败复观察统一核对命令停止、超时和原始记录；记录已在临时副本应用补丁的事实，即使最终比较失败；失败参数也报告可获得的规范化目标及路径校验状态。审计不以产品源码目录作回退。平台版本同时记录源码与实际运行模块，计划绑定加入运行文件、交付报告、证据集合和平台代码摘要。

旧测试的控制目录正例假定 cwd 不在临时目录。本次 cwd 位于 `/private/tmp`，故按真实位置断言必须拒绝，产品保护函数未改。相关测试使用独立、唯一临时目录并清理；没有跳过测试或把拒绝改成通过。

## 验收范围

| 项目 | 实测方式及判定 |
|---|---|
| 合法副本 | 明确 FIXTURE、SUCCESS、停止确认、完整绑定；真实 Git 检查和应用；增/改/删后逐文件匹配；仅 TEST_ONLY_RUNNER 场景通过 |
| 当前目标变化 | 分别新增/删除/修改文件；Git 空提交改变 HEAD、仅索引 chmod 改变脏状态；均阻塞并报告具体差异 |
| 交付完整性 | 补丁、候选、交付、基线篡改；缺报告、验证计划/报告/覆盖文件；缺 run 绑定字段、非 SUCCESS、停止未确认；均拒绝 |
| 同验证绑定 | 错误候选、计划必要性/方法不一致、未知可选观察状态；均拒绝 |
| 路径与链接 | 目标不匹配、run ID/交付路径/补丁逃逸、目标祖先/候选/依赖目录链接、外部 Git 指针、原型特殊文件名；均拒绝 |
| 真实应用失败 | 摘要一致但无效补丁使 git apply --check 非零；摘要一致但错误补丁应用后不匹配；均保留原始命令证据及失败报告 |
| 并发变化 | 检查命令执行后由测试主动修改目标或交付副本；后观察发现变化并阻塞 |
| 停止和清理 | 实际超时 Git 子命令、原生进程组 TERM/KILL 和存活后代回归；未知停止不得清理或报 PASS；失败复观察超时不得报 unchanged |
| 只读及失败留证 | 正常/失败副本比较目标及运行输入前后全文件摘要；非零失败存在唯一报告；原生 CLI 失败也确认停止、清理及输入不变 |
| CLI | 构建后的 lib/cli.js；缺值、错误顺序、授权标记均非零并保存审计；授权/应用始终为 false |
| 原字节参考 | 仅读 real-delivery-reference 内现有文件；候选和交付各 16 文件与清单逐项相符，候选 ID、补丁字节/摘要和原路径绑定格式相符 |

参考目录并非完整真实运行的替代品，不能据此运行或宣称真实原仓库预检。没有访问其记录中的外部 CAD 仓库和 records 路径；真实验证目录、原基线等须由后续产品环境在原记录中核对。

## 构建与隔离

独立构建/测试副本位于 project/ 之外；只在该副本内链接指定的已安装依赖 `/Users/admin/Documents/avenrail/Avenrail_TS_Build_1/node_modules`。设置 TMPDIR 到副本专用临时目录，不下载依赖、不启动后台服务。生产代码不提供宿主执行降级；测试适配器只存在测试文件中，并标记 TEST_ONLY_RUNNER。

在独立副本内，用两个独立空 npm 配置文件及本地临时 npm cache 执行：

```sh
TMPDIR=/absolute/validation/tmp npm --userconfig=/absolute/validation/user.npmrc --globalconfig=/absolute/validation/global.npmrc --cache=/absolute/validation/npm-cache run build
TMPDIR=/absolute/validation/tmp npm --userconfig=/absolute/validation/user.npmrc --globalconfig=/absolute/validation/global.npmrc --cache=/absolute/validation/npm-cache test
```

构建后的产物从独立副本核对后更新到 lib/；测试目录、缓存、依赖及链接均不复制进交付源码。验收原始日志和标记副本审计在 project/ 之外隔离保存；临时构建/测试副本最终清理。

## 生产边界与剩余工作

生产构建 CLI 在标记副本上执行到实际 git apply --check；原生 sandbox 退出 71，stderr 为 `sandbox-exec: sandbox_apply: Operation not permitted`，并有临时目录 helper aliases 警告。CLI 返回 3，审计为 FAIL，后续比较项 ERROR；命令停止确认，临时应用目录删除，目标与交付前后摘要一致。未绕过边界、扩大权限或降级宿主执行。

因此本机不能证明生产原生 sandbox 的成功路径；也未执行真实 CAD Viewer 预检。开发者验收本增量后，须在允许原生边界且具有原路径权限的新产品环境，按 README_NEXT.md 的真实命令另存结果。真实预检或后续授权应用不属于本轮已通过事项。授权后的安全应用和应用后复验仍待用户审阅后推进。

前后快照仅核对所列排除范围以外的文件及单独观察的 Git HEAD/脏状态，不能排除中间发生又恢复的外部变化。本轮不是动态验收重跑或历史全部产品任务重跑。
