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

若内核启用了 AppArmor 的非特权用户命名空间限制，脚本还会安装仅匹配该 Codex 二进制路径的 `userns` 配置，然后加载该配置；不会关闭 AppArmor 或修改全系统限制。WSL 内核没有此限制时自动略过。配置按可执行文件路径命名，不覆盖内容不同的已有文件；Codex 安装位置变更后需重新执行设置。最后自动执行真实文件隔离检查（不调用模型），通过才提示安装完成。依据：[Ubuntu AppArmor 说明](https://documentation.ubuntu.com/security/security-features/privilege-restriction/apparmor/)。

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

不要把 Mac 的 node_modules/lib 复制到 Windows/WSL。源码目录和状态目录放在 `~/...`，不要直接从 `/mnt/c/...` 或系统临时目录运行。`check:platform` 不消耗模型额度，只检查前置条件，不能代替真实隔离与任务验收。

## 3. 先验证，再执行任务

```sh
npm test
# 实际执行权限隔离检查，不调用模型
node --import tsx tests/native/isolation-native-smoke.ts "$HOME/avenrail-checks/isolation-$(date +%s)"
# 首个真实模型任务，会消耗额度
node lib/cli/cli.js run --task examples/sum.md \
  --data-dir "$HOME/avenrail-state/sum" --max-seconds 1200
```

只有测试和隔离检查通过后才开始真实任务。若隔离失败，保留原始错误并修复原因；不要添加跳过沙箱或伪造成功的开关。浏览器任务还需执行：

```sh
npx playwright install --with-deps chromium
node scripts/setup-linux-apparmor.mjs --browser
node --import tsx tests/native/tools-native.ts "$HOME/avenrail-checks/browser-$(date +%s)"
```

浏览器配置也只匹配当前安装的 Chromium 与 Headless Shell 二进制；升级 Playwright 后重新执行。Chromium 自身隔离始终开启。Linux 受管服务处于独立网络空间，验收器通过与该进程绑定的标准输入输出管道连接，仅在宿主回环地址临时监听；任务结束或取消时一起关闭。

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
  avenrail:local doctor --check-only --data-dir /state
./scripts/avenrail-container.sh --network none \
  --tmpfs /state:uid=1000,gid=1000,mode=0700,nosuid,nodev \
  --workdir /opt/avenrail --entrypoint /usr/bin/tini avenrail:local -- \
  node --import tsx tests/native/isolation-native-smoke.ts /state/isolation-probe
```

先用 `doctor --check-only` 检查镜像依赖。第二条检查用容器内临时目录和合成素材，验证工作区可写、工作区外读写被拒绝、凭据路径被屏蔽、只读角色及命令退出清理。模型认证、真实任务交付和浏览器验收分别验证。

启动任务时，`STATE_DIR`、`PROJECT_DIR` 和 `TASK_FILE` 分别指向已有状态目录、项目目录和需求文件的宿主绝对路径。`AVENRAIL_IMAGE` 为已选的 CLI 镜像，模型认证参数沿用原配置。

```sh
./scripts/avenrail-container.sh \
  --mount "type=bind,source=$STATE_DIR,target=/state" \
  --mount "type=bind,source=$PROJECT_DIR,target=/input,readonly" \
  --mount "type=bind,source=$TASK_FILE,target=/task.md,readonly" \
  "$AVENRAIL_IMAGE" run --data-dir /state --repo /input --task /task.md
```

恢复时继续使用原状态挂载和 `--data-dir /state`，将 CLI 子命令换为 `resume RUN_ID`。Windows 的 PowerShell 包装脚本也使用同一配置。

Platform 调度时，执行容器的创建方需要应用同一配置。镜像本身无法设置 Docker seccomp。若 `sandbox-probe.json` 中出现 `bwrap` 的 `No permissions to create a new namespace` 或 `Failed to make / slave`，对照实际容器的 seccomp、宿主用户命名空间和 AppArmor 策略，并在同一执行环境重跑上述隔离检查。浏览器验收还需要为所用镜像安装匹配的 Playwright Chromium。

旧镜像若通过软链引用安装在 `/opt` 下的 Codex，而 `bwrap` 报 `execvp ... No such file or directory`，将容器的 `AVENRAIL_CODEX_PATH` 指向镜像内实际 Codex 二进制的绝对路径，再重跑隔离检查。

配置基于 [Moby seccomp v0.2.3 默认策略](https://github.com/moby/profiles/blob/seccomp/v0.2.3/seccomp/default.json)，保留其规则，并增加带 `CLONE_NEWUSER` 的 `clone`、`unshare` 及 `bwrap` 所需的 `mount`、`umount2`、`pivot_root`。Linux 内核继续检查挂载权限，CLI 仍执行原有沙箱探测。[Apache 2.0 许可](../runtime/moby-profiles.LICENSE)。
