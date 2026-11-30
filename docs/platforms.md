# Windows + WSL2：直接运行 CLI

当前选定方式是 WSL2 内直接运行 Linux CLI，无需 Docker Desktop。PowerShell 只用于安装/进入 WSL；Node、Python、Codex、项目与运行记录均放在 Linux 环境。原生 Windows Node 执行任务不在本次支持范围。

## 1. 准备 WSL2

Windows 管理员 PowerShell：

```powershell
wsl --install -d Ubuntu-24.04
wsl --update
wsl --list --verbose
```

按系统提示重启，确认 Ubuntu 的 VERSION 为 2，然后打开 Ubuntu 终端。已有 WSL2 可跳过安装。[微软安装说明](https://learn.microsoft.com/en-us/windows/wsl/install)及[开发环境说明](https://learn.microsoft.com/en-us/windows/wsl/setup/environment)。

## 2. 在 Ubuntu 内准备工具和源码

下方 setup-wsl.sh 会安装系统依赖；缺少合适 Node 时，下载官方 Node 22.22.2 并验证 SHA256，安装到用户家目录。该脚本面向 Ubuntu，会使用 sudo 安装软件，不导入 Windows 登录凭据。也可自行安装 **Linux 版 Node.js 22 或更新版本**。如果 WSL 内已有 nvm，可用 `nvm install 22 && nvm use 22`。`node -p process.platform` 必须输出 `linux`。不要复用 Windows 安装的 Node 或 Codex。

从 Mac 执行 `npm run package` 取得 `releases/avenrail-source.tgz`，将包复制到 Windows 下载目录。在 Ubuntu 中解压到 Linux 家目录（替换 WINDOWS_USER）：

```sh
cd ~
tar -xzf /mnt/c/Users/WINDOWS_USER/Downloads/avenrail-source.tgz
cd ~/avenrail
bash scripts/setup-wsl.sh
# 重新打开 Ubuntu 终端，让新安装的 Node PATH 生效
cd ~/avenrail
codex login
npm run check:platform
```

不要把 Mac 的 node_modules/lib 复制到 Windows/WSL。源码目录和状态目录放在 `~/...`，不要直接从 `/mnt/c/...` 或系统临时目录运行。`check:platform` 不消耗模型额度，只检查前置条件，不能代替执行器认证与任务验收。

## 3. 先验证，再执行任务

```sh
npm test
# 首个真实模型任务，会消耗额度
node lib/cli/cli.js run --task examples/sum.md \
  --data-dir "$HOME/avenrail-state/sum" --max-seconds 1200
```

任务命令使用当前系统用户权限。浏览器任务还需执行：

```sh
npx playwright install --with-deps chromium
node scripts/setup-linux-apparmor.mjs --browser
node --import tsx tests/native/tools-native.ts "$HOME/avenrail-checks/browser-$(date +%s)"
```

浏览器配置也只匹配当前安装的 Chromium 与 Headless Shell 二进制；升级 Playwright 后重新执行。Chromium 自身隔离始终开启。受管服务使用回环地址临时监听，验收器核对监听进程的归属；任务结束或取消时一起关闭。

## 4. 查询、取消与恢复

```sh
node lib/cli/cli.js inspect RUN_ID --data-dir "$HOME/avenrail-state/sum"
node lib/cli/cli.js resume RUN_ID --data-dir "$HOME/avenrail-state/sum"
```

执行期间 Ctrl+C 请求受管清理；等待进程退出。恢复始终使用同一运行编号、同一 Linux 状态目录，不能并发接管。不要在任务运行时关闭整个 WSL 或删除状态目录。使用 `node lib/cli/cli.js` 便于调用方读取 stdout 的最终 JSON；进度写 stderr。`npm start` 本身可能先打印 npm 的命令横幅。

## 验证范围

以 `docs/decisions/platform-validation.json` 为准区分 macOS 回归、Linux 实机验证与 Windows WSL2 实机验证。Linux 虚拟机结果不能直接当作某台 Windows 的 WSL2 已通过；在目标 WSL2 上仍需执行上述检查。后续容器分发保留 `runtime/Dockerfile` 和 PowerShell Docker 包装器，但不作为本次 Windows 测试前提。

## Docker CLI 执行端

macOS 和 Linux 从项目根目录运行以下命令。已有镜像时可直接使用其镜像名。`scripts/avenrail-container.sh` 为每次启动加载 seccomp 配置，并设置非 root 用户、`--cap-drop=ALL` 和 `no-new-privileges`。

```sh
docker build -t avenrail:local -f runtime/Dockerfile .
./scripts/avenrail-container.sh --network none \
  avenrail:local doctor --check-only --executor codex --data-dir /state
```

默认镜像包含 Codex CLI、Claude Code、OpenCode 和 CodeBuddy。将上例的 `--executor codex` 换成 `claude`、`opencode` 或 `codebuddy` 可分别检查对应后端。[四执行器混合任务示例](../README.md#docker-中用四个执行器接-deepseek)。任务命令使用容器中启动 CLI 的用户权限。模型认证、真实任务交付和浏览器验收分别验证。

启动任务时，`STATE_DIR`、`PROJECT_DIR` 和 `TASK_FILE` 分别指向已有状态目录、项目目录和需求文件的宿主绝对路径。`AVENRAIL_IMAGE` 为已选的 CLI 镜像，模型认证参数沿用原配置。

```sh
./scripts/avenrail-container.sh \
  --mount "type=bind,source=$STATE_DIR,target=/state" \
  --mount "type=bind,source=$PROJECT_DIR,target=/input,readonly" \
  --mount "type=bind,source=$TASK_FILE,target=/task.md,readonly" \
  "$AVENRAIL_IMAGE" run --data-dir /state --repo /input --task /task.md
```

恢复时继续使用原状态挂载和 `--data-dir /state`，将 CLI 子命令换为 `resume RUN_ID`。Windows 的 PowerShell 包装脚本也使用同一配置。

浏览器验收需要在镜像内安装匹配的 Playwright Chromium。容器运行时继续控制挂载、网络和操作系统权限。
