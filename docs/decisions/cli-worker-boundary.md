# CLI 执行端与 B/S 管理端

Avenrail 当前交付 CLI 执行工具。未来 B/S 管理端负责用户界面、任务调度和容器生命周期；独立容器内的 CLI 负责执行、验收、恢复与交付。CLI 不承担管理网页、登录或任务管理 HTTP API。

参考现有 EvoMesh 的 CLI、独立状态目录、OCI 资源边界及查询/停止/导出分工。没有复制其实现，也没有将其局部验证视为 Avenrail 的容器验证。

现有入口为 run、resume、inspect、doctor、version，以及旧式验收与候选预览命令 verify、preview。run/resume 的任务进度写 stderr，最终结果写 stdout JSON；失败返回非零退出码。通过 --data-dir 显式指定持久化记录目录，任务输入通过 --task/--prompt/--repo 提供。调用方不得并发接管同一个任务。preview 是显式启动的候选产物预览，不是管理界面；HTTP/browser 验收及受管服务属于执行能力。

后续容器适配必须完成：Linux 进程所有权和子进程清理；容器隔离与网络策略；路径与依赖可移植性；任务授权注入；输入、状态、交付目录挂载；取消及容器退出后的恢复；机器可读事件与退出码契约。Python 进程管理器已新增 Linux 分支，后端工具改为从可信 PATH 发现，并新增容器构建与 Windows Docker 包装入口；尚未完成 Linux/OCI 实机验证，不能声明执行就绪。见 ../platforms.md。

本次删除内置控制台、页面、页面状态转换、web 命令及专属测试。保留真实任务执行、独立验收、监督恢复测试及 web-ui-mock 独立原型。
