# Avenrail

**可独立验收的 AI 编程任务执行器**

给 Avenrail 一份需求和一个可选的输入项目。它通过 CLI 协调模型实施变更，在候选源码上执行验收，并把需求、候选版本、检查结果和交付物关联起来。拿到结果的人可以查清每项需求由什么证据支持，也可以在交付后重放检查。

[快速开始](#快速开始) · [配置手册](docs/configuration.md) · [架构](docs/architecture.md) · [平台部署](docs/platforms.md) · [开发与测试](docs/development.md)

## 从需求到交付

| 阶段 | Avenrail 做什么 | 你可以核对什么 |
|---|---|---|
| 确定范围 | 保存原始需求和输入基线，将任务拆成可追踪的验收要求 | 需求条目及其引用的原文 |
| 实施 | 协调器委派工作，执行器修改任务工作区，运行器捕获候选源码 | 工作调用、候选编号及相对基线的变更 |
| 验收 | 按任务执行命令、HTTP 或浏览器检查，并审查语义和需求覆盖 | 绑定该候选的计划、断言、实际观察与失败原因 |
| 交付 | 核对源码快照、补丁和验收记录，生成可供复核的交付目录 | 候选编号、验证编号、源码、补丁和报告 |

Avenrail 可以在终端运行，也可以由独立部署的 Avenrail Platform 调度容器中的 CLI。监督进度写入 **stderr**，任务最终结果以 **JSON 写入 stdout**。需要验证 Web 应用时，CLI 可以为该任务启动受管服务并执行浏览器检查。[执行端与管理端的边界](docs/decisions/cli-worker-boundary.md)

## 快速开始

在正式项目根目录执行。准备 Node.js 22 或更高版本、Git、Python 3 和所选模型后端。以下示例使用已登录的 Codex CLI。Windows 使用 WSL2 中的 Linux 工具链。[平台准备步骤](docs/platforms.md)

**1. 构建并确认运行环境。** 首次安装依赖时运行 `npm ci`。已有可用依赖的工作目录可以直接从构建开始。

```sh
npm ci
npm run build
node lib/cli/cli.js version
node lib/cli/cli.js doctor --check-only --executor codex
```

`version` 显示实际项目根目录和数据目录。`doctor --check-only` 检查本机依赖与路径，输出中的 `untested` 列出仍需实际运行才能确认的能力。

**2. 运行一个有明确验收条件的任务。** 仓库自带的示例要求实现 `sum(numbers)`，包括空数组返回零、保留输入以及提供测试和用法说明。这一步会调用模型并使用额度。[示例需求](examples/sum.md)

```sh
node lib/cli/cli.js run --task examples/sum.md
```

标准执行使用项目根目录下的 `runtime-data`。针对已有项目，可追加 `--repo /absolute/project`，运行器会记录输入基线，并在任务工作区内实施。要直接编辑现有 Git 工作区，请先阅读原地执行的写入范围和人工复核要求。[配置手册](docs/configuration.md#in-place)

**3. 核对结果。** 成功摘要中的 `delivery` 指向交付目录，`review` 指向可用浏览器打开的报告，`report` 指向机器可读的 JSON。将下面的 `RUN_ID` 换成实际任务编号，例如最终摘要中的 `id`。

```sh
node lib/cli/cli.js inspect RUN_ID --summary
```

查看 `status` 判断整体结果。标准任务的 `SUCCESS` 表示已交付。若任务停在其他状态，先看摘要中的 `phase`、`reason` 与当前验证记录，再决定补充现场信息还是恢复执行。[状态、恢复与退出码](docs/configuration.md#operations)

## Docker 中用四个执行器接 DeepSeek

在项目根目录执行一次构建，默认镜像包含 Codex CLI、Claude Code、OpenCode 和 CodeBuddy。构建时会以容器用户逐一检查四个执行器的版本。

```sh
docker build -t avenrail:four-cli -f runtime/Dockerfile .
```

将 `DEEPSEEK_API_KEY` 注入当前 shell，并将 `STATE_DIR` 设为现有、可写的容器任务数据目录的宿主绝对路径。镜像已包含策略示例。下面的命令启动普通受监督任务，会调用真实模型。

```sh
docker run --rm --cap-drop=ALL --security-opt no-new-privileges \
  -e DEEPSEEK_API_KEY --mount "type=bind,source=${STATE_DIR:?请设置已有状态目录},target=/state" \
  avenrail:four-cli run --data-dir /state \
  --role-policy /opt/avenrail/examples/mixed-deepseek.json \
  --prompt '创建 routing.txt，内容恰好为 ROUTED 加一个换行符。'
```

该策略让 OpenCode 协调、Codex 实施、Claude Code 验证、CodeBuddy 评审。四者都调用 DeepSeek，无需登录 OpenAI。任务命令默认以容器用户 `node`（UID 1000）运行；交付目录位于挂载的状态目录中。每个角色都可以单独配置 API、模型和备用执行器。[完整策略](examples/mixed-deepseek.json) · [配置与自动选取](docs/configuration.md#routing)

## 按使用场景阅读

| 你要做什么 | 入口 |
|---|---|
| 给实施、验收、监督分别选后端和模型，限制调用额度 | [角色策略](docs/configuration.md#routing) |
| 接入已有 API、业务数据库或自定义 CLI 路径 | [模型连接](docs/configuration.md#connections) · [环境配置](docs/configuration.md#environment) |
| 为长任务追加预算，或核对某次停滞和恢复 | [时间与调用预算](docs/configuration.md#budgets) · [运行维护](docs/configuration.md#operations) |
| 导出验收报告、重放交付检查或预览已验证的服务 | [交付复核](docs/configuration.md#review) |
| 部署 WSL2 或容器执行端，核对平台验证范围 | [平台指南](docs/platforms.md) |

## 源码导航

| 目录 | 职责 |
|---|---|
| `src/cli/` | 命令入口、环境检查、报告导出与重放 |
| `src/orchestration/` | 任务循环、委派、监督、工作进程与恢复 |
| `src/agents/`、`src/backends/` | 角色权限与路由、原生后端适配、模型连接 |
| `src/acceptance/`、`src/verification/` | 需求契约、计划和覆盖审查，以及实际执行检查和采集证据 |
| `src/runtime/`、`src/workspace/` | 进程所有权、依赖与受管服务，以及输入基线和候选工作区 |
| `src/state/`、`src/delivery/` | 运行记录、检查点、计量，以及源码快照、补丁与交付报告 |

开发时可用 `npm run dev -- version` 运行源码入口。`npm test` 串行运行单元和集成测试，不调用真实模型。原生验证按后端和平台显式执行。[开发与测试](docs/development.md)
