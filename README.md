<div align="center">

<h1>Avenrail</h1>

<p><strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a></p>

<p><strong>让 AI 写代码，把验收证据随源码一起交付。</strong></p>

<p>一个可以从终端或容器调用的 AI 编程任务执行器。<br/>
提交需求，选择 Coding CLI，拿到可复核的交付目录。</p>

<p><a href="#快速开始">本机运行</a> · <a href="#docker-中用四个执行器接-deepseek">Docker + DeepSeek</a> · <a href="docs/configuration.md">配置手册</a> · <a href="docs/architecture.md">架构</a></p>

</div>

**版权与许可**　Avenrail 原创代码采用专有许可。任何部署（包括内部、测试和生产部署）及任何商业用途，均须事先取得相应权利人的书面授权。源自 Moby 的 seccomp 配置适用 Apache 2.0。[专有许可全文](LICENSE) · [Moby 配置许可证](runtime/moby-profiles.LICENSE)

## 一次交付里有什么？

“创建 `routing.txt`，内容恰好为 `ROUTED` 加一个换行符。” 这是一次真实 Docker 任务的需求。打开它的交付目录，可以逐项核对：

```text
delivery-1-1796047947107/
├── source/routing.txt         # 实际交付的文件
├── review.html                # 用浏览器按需求查看验收结果
├── report.json                # 候选源码和本次验证的编号
└── review/
    ├── contract.json          # 从原始需求提取的验收要求
    ├── plan.json              # 准备如何检查这些要求
    ├── checks/                # 每项检查的执行记录
    └── coverage.json          # 哪些证据支持哪项需求
```

上面只列出与复核有关的文件。在交付目录运行 `od -An -tx1 source/routing.txt`，实际得到 `52 4f 55 54 45 44 0a`。最后一个字节就是需求指定的换行。对于 Web 应用，同一套流程也能启动任务服务，通过 HTTP 或浏览器检查行为，并把观察结果绑定到对应版本的源码。

拿到别人交付的目录也能从报告开始复核。要重跑其中一项检查，先列出检查编号，再用该编号执行：

```sh
node lib/cli/cli.js replay "$DELIVERY" --list
node lib/cli/cli.js replay "$DELIVERY" --check "$CHECK_ID" --out ./replay-one
```

这里的 `DELIVERY` 是交付目录路径，`CHECK_ID` 来自第一条命令的输出。[交付复核指南](docs/configuration.md#review)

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

在项目根目录执行一次构建，默认镜像包含 Git、Codex CLI、Claude Code、OpenCode 和 CodeBuddy。构建时会以容器用户逐一检查四个执行器的版本。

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

这条命令会走完整的受监督 `run`。示例策略把五个角色分给四个 CLI，使用同一个 DeepSeek API key：

| 角色 | 首选 CLI | 备用 CLI |
|---|---|---|
| 协调 `controller` | OpenCode | — |
| 实施 `executor` | Codex | CodeBuddy |
| 验证 `verifier` | Claude Code | — |
| 评审 `reviewer` | CodeBuddy | Claude Code |
| 监督 `supervisor` | OpenCode | Codex |

每个绑定可分别指定执行器、模型和 API 连接。示例全部使用 `deepseek-flash`，关闭了独立评审要求；有备用绑定的角色可以按策略切换。要换模型或供应商，编辑对应角色的绑定即可。[完整策略](examples/mixed-deepseek.json) · [路由与切换条件](docs/configuration.md#routing)

## 接入自己的项目

| 目标 | 在 `run` 后使用 | 完成时看哪里 |
|---|---|---|
| 为已有仓库产出可验收的变更 | `--repo /absolute/project --task request.md` | 运行器记录输入基线，在任务工作区实施；成功后从 `delivery` 打开交付 |
| 直接修改当前 Git 工作区 | `--in-place --repo /absolute/project --task request.md` | 生成结束进入 `REVIEW_REQUIRED`，人工核对相对起始状态的补丁 |
| 在原工作区分角色协作 | 在原地执行参数后加 `--five-roles` | 查看各角色的交接记录和最终补丁 |

任务命令默认使用启动 CLI 的系统用户权限，运行记录标为 `current-user`，无需添加 `--full-access`。容器内默认用户是 `node`（UID 1000），可访问的宿主文件由挂载目录及其权限决定。[原地执行说明](docs/configuration.md#in-place)

接入 CI 或独立部署的 Avenrail Platform 时，订阅 **stderr** 获取监督进度，从 **stdout** 读取最终 JSON。运行器与任务受管服务的生命周期由 CLI 管理。[执行端与管理端的边界](docs/decisions/cli-worker-boundary.md)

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
