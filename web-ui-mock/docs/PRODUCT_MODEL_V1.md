# Avenrail Platform · Project / Requirement / Spec / Task / PR 产品模型 V1

> 2026-11-10。当前 `web-ui-mock` 是交互原型，除已存在的 CLI 接口之外，本文件是产品方案，不是已实现后端功能或 Git/Docker 集成。

## 0. 产品定位

Avenrail Platform = 持续维护软件项目和需求 Spec 的协作空间 + 环境准备和工程执行调度 + 独立验收与 Git PR 反馈。

不要把「需求」建模成一次 CLI run、一次聊天或一个任务表单。需求是可以长期存在、持续收集资料、讨论、修改和派生多个迭代的工作空间。项目是其长期工程归属，CLI 是某个已确定 Spec Version 的执行器。

参考 Patsnap Eureka Drafting 的**交互模式**：项目/工作区组织资料，Agent 和用户围绕文档分段协作，文档可直接编辑，正式成果与对话历史分离；不复制其专利领域模型。

## 1. 领域对象与关系

```text
Organization / Personal Space
  └─ Project (长期)
       ├─ Repositories[] / GitConnections[]
       ├─ EnvironmentBlueprint[] -> ImageBuild[] -> ImageVersion (OCI digest)
       └─ RequirementWorkspace[] (长期)
            ├─ Conversations[] / AgentSessions[] / ContextSources[] / Attachments[]
            ├─ RequirementIteration[] (产品业务迭代)
            ├─ SpecRevision[] (draft -> review -> approved -> superseded)
            │    ├─ Requirements / AcceptanceCriteria[]
            │    ├─ SourceReferences / Decisions / Approvals
            │    └─ EngineeringPlan[] -> EngineeringTask[]
            └─ ExecutionRun[] (来自某个工程任务/某个 SpecRevision)
                 ├─ ContainerAttempt[] / CliRunId / Checkpoints / Evidence[]
                 ├─ GitCommit[] / PullRequest[]
                 └─ ReviewFeedback[] -> FollowUp or SpecChangeRequest
```

### 身份和版本不可混淆

- `projectId`：长期项目；一个项目可关联多个 Git 仓库。
- `requirementId`：长期需求工作空间，不能因恢复、重跑、PR 修改自动换 ID。
- `iterationId`：业务上第 N 轮迭代，可以关联多个 Spec Revision。
- `specRevisionId` + `specHash`：不可变的**已批准** Spec 快照；草稿与审阅中可编辑，有审计。
- `engineeringTaskId`：该 Spec 的某个工程工作单元；和 CLI Run 分开。
- `executionRunId`、`cliRunId`、`containerAttemptId`：逻辑执行、CLI 内部任务、单次容器实例分别标识。
- `pullRequestId`：Git 平台标识；一个需求可能涉及多个 PR 或对同一 PR 多次推送。

迭代 ≠ 规格版本 ≠ 执行重试。用户提出新功能/改变范围是迭代或 Spec Change；同一需求的代码缺陷复修是任务追加工作段；执行中断后继续则是原 Run 的 resume。

## 2. 项目工作台

### 2.1 Git

- 支持 GitHub/GitLab/企业 Git 的**账号连接**与每项目授权，连接与目标仓库绑定而非写在 CLI 镜像内。
- 目标仓库、目标分支、基线 Commit 必须明确；任务独立工作树/临时分支提交；PR 创建后记录 URL、head/base SHA、CI、审查意见。
- 服务端安全保存凭据的引用，启动容器时仅临时注入最小权限令牌；不让平台将用户设备上的绝对路径直接作为远程容器工作目录。
- 首版可只实现 GitHub 一种真实适配，GitLab 作为契约扩展点。

### 2.2 基础镜像与项目运行环境

用户要构建的是**包含 Avenrail CLI 的版本化基础镜像**，预装 Codex、Claude Code、CodeBuddy、Playwright/Chromium 及必要工具链，再叠加项目差异化环境。

```text
Avenrail CLI Base Image
  + Node.js / Python / Git / tini / 必需系统依赖
  + Codex / Claude Code / CodeBuddy (独立兼容性与安装探针)
  + Playwright + Chromium + browser dependencies
         ↓
Project Environment Blueprint
  + Language SDK / pnpm / JDK / Maven / OS packages
  + Dependency cache/镜像源配置
  + Run/Test/Browser configuration
         ↓
ImageBuild (BuildKit/Docker build)
         ↓
Immutable OCI ImageVersion: digest, os/arch, capability manifest, build log
         ↓
ExecutionRun -> disposable CLI container + mounted state/workspace/artifacts
```

重要约束：CLI 在同一个容器中运行；Platform Server 在外部负责任务调度。不要让 Avenrail CLI 回头创建新执行容器。基础镜像可多个项目复用，项目可覆盖工具链版本与环境变量，但密钥只在运行时按授权注入。具体 CodeBuddy 安装/CLI 启动形式要在真实版本上验证，不预设兼容所有工具。

构建必须有排队、日志、错误与可重试；构建成功 ≠ 项目运行能力成功。正式可用前必须通过 `version/doctor`、Codex/Claude/CodeBuddy 可用性检查、Playwright Browser Smoke、项目 build/test、信号/进程清理与恢复测试。ARM64 与 AMD64 分别记录验证状态。

## 3. Requirement Workspace 的页面

优先采用“左资料 / 中正式文档 / 右 Agent 协作”的阅读与编辑模式，并可折叠面板，不要只有一个普通聊天列表。核心页签：

- **Overview**：业务目标、状态、当前迭代、归属项目、最近活动和待确认问题；
- **Context**：拖入附件、粘贴链接、连接 Git、研发知识库、MCP、文档、工单、API 或网页；记录来源、授权、更新时间和快照 hash；
- **Spec Editor**：Markdown 或结构化文档，支持用户直接编写、AI 给出段落级改写建议与 Diff、审阅意见、版本对比；
- **Agent**：面向当前需求的澄清、资料整理、影响分析、Spec 草拟、验收生成；输出必须引用所依据的材料，不能悄悄覆盖正文；
- **Plan & Runs**：确认 Spec 后下发工程计划、任务拆解、选择环境镜像和 Git 分支，再查看容器执行和检查点；
- **Delivery & Review**：PR、Diff、CI、证据、验收反馈、采用状态及下一次迭代。

### 3.1 Spec 的结构

按 Forge 的已讨论设计保留 Business / Engineering / Execution 三层，但不要让用户创建需求前必须填写完全部字段：

- **Business**：背景、目标、用户、范围/非范围、业务约束和指标；
- **Engineering**：技术设计、接口、数据契约、兼容性、非功能约束、数据来源；
- **Execution**：AC（稳定 ID）、验收策略、依赖、风险、任务计划与交付约束。

Agent 可以提出缺失项和可引用的修改建议；用户可以自行编辑。审批形成 `ApprovedSpecSnapshot`（结构化 AC + Markdown + 引用 + hash + approver + timestamp）。下发时始终使用快照，禁止执行期间改变已批准基线。业务要求变化 -> 新 Spec Revision / Impact Analysis / 再确认；普通修复可复用同一 Spec。

### 3.2 数据源与附件

每个数据源记录 `connectorId`, `resourceId`, `scope`, `authorizationRef`, `version/hash`, `ingestedAt`, `sourceUri`，并区分**项目级共享上下文**与**当前需求级材料**。不要求上传后全部向量化；可以按文件检索、结构化字段查询、按需索引。所有 Agent 生成的技术断言保留引用，来源失效或权限变化不能当作可信事实。

敏感文件与凭据严禁原样出现在前端事件和 Git PR 中。附件内容存对象存储，元数据与引用存数据库，容器内按需求授权临时提供。

## 4. 端到端状态

```text
DRAFT -> RESEARCHING <-> DRAFTING -> IN_REVIEW -> APPROVED
         ^                                 |
         |<----- CHANGE_REQUEST ---------|
APPROVED -> PLANNED -> QUEUED -> RUNNING -> VERIFYING -> PR_OPEN
                                       ↘ BLOCKED / FAILED / STOPPED
PR_OPEN -> REVIEW_CHANGES -> RESUME_RUN or NEW_TASK (same Spec)
        -> SCOPE_CHANGE -> NEW_SPEC_REVISION -> RE_APPROVAL
        -> ACCEPTED -> MERGED or ARCHIVED
```

以上是业务层关系示意，并非用一个状态字段承载所有过程。Requirement 生命周期、SpecRevision 状态、Task 状态、PR 状态分别持久化。CLI 不负责需求审批或 Git 账户管理，Server 不代替 CLI Controller 做工程决策。

## 5. 产品优先级

1. **P0：真实闭环**：项目 Git 连接、环境配置/镜像构建、需求空间（附件+可编辑 Spec+人工批准）、单个工程任务、真实 CLI 容器、证据结果、创建 PR。
2. **P1：工作空间化**：多轮 Agent 澄清、来源引用、Spec Diff、版本/迭代、任务拆解、反馈再执行、PR CI 和 Review 联动。
3. **P2：平台化**：多用户权限、知识库/外部工单/MCP 接入、环境缓存/镜像策略、多个 Worker、成本观测、跨 PR 发布管理。

不要以一次 Mock 页面成功来声称上述功能真实完成。

## 6. 现有原型实现说明

本轮在 web-ui-mock 中加入项目/需求工作空间与环境构建器，演示项目配置、预装工具选择、数据源引用、附件列表、Spec 直接编辑与确认、新修订、Agent 对话和模拟任务下发。现阶段数据保存在浏览器；**项目下拉切换只是视觉演示，尚未提供多项目数据隔离**；文件仅记录名称/大小；Git 连接与镜像构建均为模拟。真正实现前需将所有实体迁移到服务端持久化模型。
