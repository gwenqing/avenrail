# Avenrail Web · 执行中心扩展（交互原型 v0.5）

## 1. 目标与边界

沿用当前 web-ui-mock 的视觉语言、任务创建、项目空间、恢复与交付流程，增加「执行中心」，避免另起一套不一致的 UI。原型不连接真实 Docker、模型或 Git，不伪造实际部署、执行和验收的成功结果。

新增的三个区域：

- **任务工作区**：任务选择、执行事件、Controller/Executor/Verifier/Supervisor 角色过滤、结构化事件样例、需求验收覆盖；
- **运行环境**：Worker 节点、镜像版本、资源概况和生命周期说明；
- **交付评审**：需求覆盖、交付文件、项目基线和安全采用的设计位置。

任务工作区通过「打开任务详情」复用既有停止、预算追加、信息补充、采用等交互，不重复创建第二套前端任务状态机。

## 2. 当前实现范围

| 能力 | 原型状态 | 真实接入要求 |
| --- | --- | --- |
| 任务创建、队列、恢复 | 原有模拟逻辑 | 服务端数据库状态 + 幂等创建/恢复 |
| 任务工作区 | 已增加布局和选择交互 | Task API 与 CLI Run 映射 |
| 执行事件流 | 角色过滤与 JSON 示例 | SSE / 事件持久化、断线补拉 |
| Worker 节点 | 静态演示数据与过滤 | Worker 健康、容量、版本 |
| 镜像版本 | 静态清单与未验证标识 | Registry 查询、镜像校验、架构兼容 |
| 需求覆盖 | 使用已有示例 checks | Requirement → Check → Evidence → Candidate |
| 交付评审 | 新增评审分区 | 真实 manifest、文件预览、diff、预览生命周期 |
| Git 基线与采用 | 说明 + 原有模拟采用 | checkout commit、diff 冲突检测、人工确认 |

## 3. 真实部署的责任分界

- **Platform Server**：项目和任务记录、调度、Worker 健康、容器生命周期、审计、文件下载。
- **Avenrail CLI**：内部 Controller/Executor/Verifier/Supervisor、任务执行、验证、恢复与交付。
- **Worker Adapter**：将 TaskAttempt 转换成容器启动/停止；持久化 stdout 最终 JSON、stderr 事件；防止重入和错误接管。

建议使用三个稳定 ID：platformTaskId、cliRunId、containerAttemptId。一个任务可跨多个容器尝试；resume 必须维持同一 cliRunId 与状态目录，容器 ID 不能充当业务任务 ID。

## 4. 建议 API 契约（提案，尚不存在）

- POST /api/tasks（Idempotency-Key）
- GET /api/tasks?cursor=&status=&projectId=
- GET /api/tasks/:id
- GET /api/tasks/:id/events?after=（有序、可恢复游标）
- POST /api/tasks/:id/cancel
- POST /api/tasks/:id/resume
- POST /api/tasks/:id/input（只有 CLI 明确定义安全接收点后才启用）
- GET /api/workers
- GET /api/images
- GET /api/tasks/:id/artifacts
- GET /api/tasks/:id/requirements
- GET /api/tasks/:id/evidence/:evidenceId

每个事件至少需要：eventId、platformTaskId、cliRunId、attemptId、timestamp、source、kind、payload、schemaVersion。前端不得将日志中无来源的 PASS、进度百分比或未验证资源容量解释为真实状态。

## 5. 状态与失败处理

状态应区分：QUEUED / STARTING / RUNNING / NEEDS_INPUT / BLOCKED / CANCELLING / STOP_UNCONFIRMED / STOPPED / VERIFYING / DELIVERED / FAILED。

- STOP_UNCONFIRMED 时禁止 resume/释放原写者；
- 容器非零退出不必然等于 CLI 业务失败，需同时读取 run.json、监督结果与退出码；
- 网络错误、认证错误、模型配额不足、工具缺失、预算耗尽须分开提示；
- 交付成功必须绑定相同候选版本的验收证据，Web 不能单方面标记已交付；
- 已有仓库应用补丁前必须核实最新基线，冲突时禁用直接采用。

## 6. 设计约束与后续优先级

保留暗色石墨背景、深灰卡片、低密度蓝色强调、响应式布局；不要恢复旧的内置管理 HTTP 控制台。所有新页面明确标记 Mock。后续优先补真实 Docker Worker 最小闭环，其次任务事件与验收证据，再实现用户补充输入、动态预览、Git 安全采用；暂不扩展为 Kubernetes 大规模集群。

## 7. 演示路径

1. 打开左侧「执行中心」→「任务工作区」，选择运行中或受阻任务，切换角色事件和结构化事件示例。
2. 点击「打开任务详情」，验证保留已有任务操作和历史。
3. 切换「运行环境」，检查 Worker/镜像状态被明确标识为 Mock / 待验证。
4. 切换「交付评审」，查看需求、文件和基线设计。
5. 返回工作台创建新任务，再进入执行中心，确认选择列表自动反映新任务。

该清单是交互验收，不是 Linux/OCI 实机验收。
