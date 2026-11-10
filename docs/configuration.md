# 配置、预算与权限

Avenrail 需要可调用且已登录的 Codex 或 Claude CLI。用进程环境变量 `AVENRAIL_CODEX_PATH`、`AVENRAIL_CLAUDE_PATH`、`AVENRAIL_PYTHON_PATH` 指定可执行文件。`.env.example` 为占位示例，不会自动加载；可在启动时设置变量或用 Node 的 `--env-file`。不要提交本机凭据。

任务所需数据库等环境配置使用 `--env-file /absolute/task.env` 显式加载。加载器限制文件大小和变量名，禁止覆盖 PATH、HOME、模型凭据及运行器自身设置等保留名称。任务配置与运行器环境分开。

使用 `--data-dir` 指定运行数据目录，恢复任务必须使用原数据目录与运行编号。`--executor codex|claude` 选择后端；`--model` 和 `--supervisor-model` 选择执行及监督模型。

`--max-seconds`、`--max-decisions`、`--max-work-segments` 限制任务预算。`--unlimited` 与总时长限制互斥；角色调用、停滞和监督仍有保护。`--stall-seconds` 默认 900 秒；`--milestone-seconds` 默认其三倍。发现停滞不允许盲目重放有副作用的操作。

权限按角色限制读写目录与网络；命令验收、HTTP/browser 服务、依赖安装有独立边界。`--install-dependencies` 显式允许所需依赖准备。不要为通过验收关闭隔离或扩大凭据访问范围。
