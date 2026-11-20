# Avenrail

Avenrail 是独立 CLI 执行工具，未来由独立 B/S 管理端调度容器中的 CLI。当前不内置管理网页或 HTTP API。

Avenrail 将任务执行、需求追踪、独立验收、故障恢复和源码交付连接起来，支持 Codex 与 Claude 后端。

当前版本：`0.2.0-dev.3-unified.20261109`。正式源码和启动入口均在本目录。两个会话的统一修复已保留；目录整理不代表复杂标注系统已完成验收。

## 安装

需要 Node.js 22 或更新版本、Python 3、Git。macOS 与 Ubuntu 24.04 ARM64 已通过回归验证，Linux 另通过真实隔离、HTTP/浏览器与崩溃恢复检查，Windows 本次采用 WSL2 内直接运行 Linux CLI，详见 [平台测试](docs/platforms.md)。原生 Windows 执行尚未实现。进程所有权与权限隔离需按平台实测；Codex 或 Claude CLI 需自行安装并登录。

```sh
npm ci
npm run build
npm start -- version
```

需要浏览器验收时安装对应浏览器：`npx playwright install chromium`。

## 使用

```sh
npm start -- run --task examples/sum.md --data-dir runtime-data/example
# 查看当前阶段、验收结果及证据路径
npm start -- inspect <运行编号> --summary --data-dir runtime-data/example
# 使用相同数据目录恢复已有任务
npm start -- resume <运行编号> --data-dir runtime-data/example
```


开发入口：`npm run dev -- version`。运行记录、日志和交付物写入 `runtime-data/`，不属于源码。不要让两个运行器同时接管同一任务，也不要将旧运行记录直接切换到新目录。

## 目录

- `src/`：cli、orchestration、agents、backends、acceptance、verification、runtime、workspace、delivery、state。
- `tests/unit/`：模块规则；`tests/integration/`：编排和协作；`tests/native/`：真实 CLI、隔离与浏览器检查；`tests/fixtures/`：可重复素材。
- `scripts/`：开发和发布工具；`examples/`：精简任务示例。
- `docs/`：架构、开发、配置及架构决策。
- `web-ui-mock/`：按要求完整保留的独立项目。

详见 [架构](docs/architecture.md)、[开发与测试](docs/development.md)、[配置](docs/configuration.md)。目录迁移逐文件对应表在 `docs/decisions/layout-migration.json`。旧规划、备份、归档版本和独立任务产物已按要求删除。旧网页控制台已按要求停止，`pr-review-20261102/` 已删除。正式版本从本项目根目录启动。本机凭据文件不随发布打包。

CLI 命令见 `npm start -- --help`。任务进度写 stderr，最终结果写 stdout（JSON）；状态可通过 `inspect` 查询。架构边界与容器适配缺口见 [执行端边界](docs/decisions/cli-worker-boundary.md)。

### 环境快检和离线验收报告

`doctor --check-only` 检查 Node、Git、Python、进程管理器、指定后端的版本及数据目录权限。结果中的 `untested` 列出仍需实测的能力。环境快检成功返回 0，发现缺项返回 3。原有 `doctor` 执行真实 Codex 探测，可能消耗模型额度。

```sh
node lib/cli/cli.js doctor --check-only --executor claude --data-dir runtime-data
node lib/cli/cli.js inspect RUN_ID --summary --data-dir runtime-data
node lib/cli/cli.js inspect RUN_ID --report acceptance.html --data-dir runtime-data
```

报告保存到指定的新 HTML 文件，可离线查看。每条需求列出当前覆盖结论，以及按候选和验收编号区分的检查记录。原始日志和截图保存在运行目录。执行中的任务也可导出当时的快照。历史任务缺少逐项证据时，报告显示可用范围。
