# 当前架构

Avenrail 的产品边界是 CLI 执行端。未来链路为：B/S 管理端 → 调度执行容器 → Avenrail CLI → 状态、证据与交付物。管理网页与任务管理 HTTP API 不内置于 CLI；具体边界及容器适配缺口见 [执行端边界](decisions/cli-worker-boundary.md)。

命令入口 `src/cli/cli.ts` 解析任务与恢复参数。`orchestration/next.ts` 负责目标、阶段、委派、验收与最终交付的循环，`orchestration/supervisor.ts` 负责外层监督与恢复。监督器工作进程从 `src/orchestration/supervisor-worker.ts` 启动。

`agents/` 准备角色调用和实施交接，`backends/` 适配 Codex、Claude、会话和工具协议。`acceptance/` 管理需求契约、完整范围、计划语法与预检、覆盖审查及证据绑定。`verification/` 独立执行命令、HTTP 和浏览器验收，并保留失败原因。

`runtime/` 管理权限、受管进程与服务、依赖、环境和时限。Python 进程所有权管理器保留为 `src/runtime/process-supervisor.py`，源码运行和编译运行均引用该文件。`workspace/` 负责原始项目、基线和候选副本；`state/` 保存运行记录、检查点及计量；`delivery/` 生成源码、补丁和报告。

源码与编译目录保持相同子目录层次，根目录由模块位置向上两级计算。运行时隔离副本复制源码、测试、工具和锁文件；修复验证显式发现 unit 与 integration 中的基线测试，并禁止修改现有测试和受保护规则。

统一版包含早期范围审查、实施交接、真实候选产物检查、进展监督、监督调用限时及崩溃恢复。这些机制不构成任意复杂任务必然完成的证明。复杂标注系统仍需独立的完整业务流程验证。

## Linux / WSL2 执行边界

Linux 进程身份使用启动会话 ID、PID 与 `/proc` 启动时刻绑定，进程监护器作为子进程收养者处理脱离会话的后代。Windows 当前通过 WSL2 运行同一 Linux CLI；原生 Windows 进程执行不在支持范围。

Linux 的受管服务保留 Codex 文件和网络隔离。由于服务监听位于独立网络空间，`service-runner` 使用 `service-tunnel` 与隔离内的 `service-bridge-worker.mjs` 通过受管标准输入输出建立连接。宿主监听仅绑定 `127.0.0.1` 随机端口，目标固定为该服务的回环端口；没有任意主机/端口转发接口。应用日志走 stderr，协议帧、连接数及缓冲区均有限制。正常退出、取消和进程崩溃须关闭连接与旧服务。此通道是业务验收设施，不是网页控制台或 B/S 管理端。

Ubuntu 的 AppArmor 配置由显式安装脚本按 Codex/Chromium 的实际可执行文件路径设置，保留全局限制、Codex 规则和 Chromium 自身隔离。实际平台证据见 `docs/decisions/platform-validation.json`。
