# 配置、预算与权限

Avenrail 需要可调用且已登录的 Codex 或 Claude CLI。用进程环境变量 `AVENRAIL_CODEX_PATH`、`AVENRAIL_CLAUDE_PATH`、`AVENRAIL_PYTHON_PATH` 指定可执行文件。`.env.example` 为占位示例，不会自动加载；可在启动时设置变量或用 Node 的 `--env-file`。不要提交本机凭据。

任务所需数据库等环境配置使用 `--env-file /absolute/task.env` 显式加载。加载器限制文件大小和变量名，禁止覆盖 PATH、HOME、模型凭据及运行器自身设置等保留名称。任务配置与运行器环境分开。

使用 `--data-dir` 指定运行数据目录，恢复任务必须使用原数据目录与运行编号。`--executor codex|claude` 选择后端；`--model` 和 `--supervisor-model` 选择执行及监督模型。

`--max-seconds`、`--max-decisions`、`--max-work-segments` 限制任务预算。`--unlimited` 与总时长限制互斥；角色调用、停滞和监督仍有保护。`--stall-seconds` 默认 900 秒；`--milestone-seconds` 默认其三倍。发现停滞不允许盲目重放有副作用的操作。

Supervisor 在 Controller 下发写任务前核对实施目标，在角色交接时检查已记录的失败。新验收计划如果保留了之前失败的操作步骤、只改数字断言，执行前会交给只读 Supervisor 核对原始依据。它可以让协调器重拟动作，也可以让有依据的检查继续执行。运行期间默认每 1.5 秒巡检一次，达到执行或成果停滞时限的一半时，可以提前发起诊断。正在执行的角色在下一个安全交接点接收建议。诊断复用已配置的 Supervisor 模型和路由预算，记录保存在 `supervisors/<id>/attempts/<n>/live/`。

每条实时意见指定负责角色和具体需求、证据编号或运行节点，说明观察到了什么、下一步做什么、预期看到什么，以及观察不符时如何继续定位。失败报告存在时，诊断须引用该次验证的文件。Controller 根据意见安排下一步，Executor 或 Verifier 在对应交接点收到给自己的操作建议。独立复核者只收到原始证据路径。stderr 的 `live-review` 事件和 `inspect` 的 `supervision.events` 都显示意见，`adviceRef` 指向绑定了候选版本、修订号和证据路径的完整回执。

任务循环内的 `inspect` 动作清点当前项目。Supervisor 可读取封存的文件清单，通过内容摘要比对前后两次快照，文件数为零也是有效观测。连续两次清点得到相同的文件、内容和运行环境信息时，Controller 下一次须选其他动作。离线 npm 安装报告 `ENOTCACHED` 时，CLI 向 Controller 和 Supervisor 提供该次验证绑定的安装日志、下载策略和托管 Chromium 可执行文件的探测结果。实际浏览器行为由后续验收记录。

监督运行会将阶段、角色切换、诊断和修复事件以 JSON 行写入 stderr；stdout 只输出最终结果。`inspect` 的 `status` 显示外层监督状态，`taskStatus` 保留内层任务状态，`supervision` 提供具体停止阶段与错误，避免把运行器修复失败误读为用户缺少业务输入。

同一次工作进程中，连续三次实施、验证或交付动作因同一结构缺口失败，会触发监督诊断，即使期间候选内容发生变化；普通只读检查不会重置该计数。恢复时不重复累计之前的失败。运行时修复最多尝试三次，每次都需独立复核、编译和完整基线测试；失败详情传给下一次修复。三次未通过则以 `NEEDS_ATTENTION / repair-exhausted` 退出并保留证据，`--unlimited` 不取消这项保护。

权限按角色限制读写目录与网络。命令验收、HTTP/browser 服务、依赖安装有独立边界。`--install-dependencies` 允许 CLI 按锁文件准备依赖。npm 使用 npm registry。项目根目录或 `backend/` 中的 `uv.lock` 由 CLI 用 uv 锁定安装到 `project/.runtime/venv`，先查任务离线缓存，缺失时只在专门的安装命令里访问 PyPI 和文件域名。需要指定已安装 Python 时，在启动 CLI 的环境中设置 `AVENRAIL_UV_PYTHON` 为解释器绝对路径。安装不会下载解释器或构建源码依赖。`data/workspaces/<运行编号>/dependency-cache/uv` 是任务的 uv 缓存。项目虚拟环境不进入候选快照。

任务停稳后，`resume <运行编号> --data-dir <原目录> --use-installed-runtime` 可显式使用当前安装的 CLI。默认恢复继续使用该任务已批准的运行副本。切换会保留原运行编号、候选和修复记录。
