# 预检与安全应用候选

此目录保存独立候选完整源码，不自动接入 `Avenrail_TS_Build_1` 主 CLI。

历史本机结果：预检原生矩阵 70/70 PASS、安全应用 TEST/COPY 矩阵 54/54 PASS、候选回归 55 项 PASS。真实 CAD 目标只做了只读预检，未真实应用。原 Controller 的 BLOCKED/DEADLINE 历史与外层独立通过是不同事实。详细限制见 [PREFLIGHT_VALIDATION.md](PREFLIGHT_VALIDATION.md) 和 [APPLY_VALIDATION.md](APPLY_VALIDATION.md)；原始证据留在开发机，未上传。

## 构建

需要 Node 22、npm 和支持原生权限隔离的 macOS 环境：

```sh
cd experiments/safe-apply
npm ci
npm run build
npm test
export AVENRAIL_CODEX_PATH="$(command -v codex)"
```

查看 [APPLY_USAGE.md](APPLY_USAGE.md) 了解独立入口、审阅绑定、一次性外部授权、锁、重新预检、备份与复验。文中的历史绝对路径应替换为本机实际位置。此候选源码的导入没有携带任何真实用户授权。

## 独立副本验收

原生包装程序要求 `--source` 是不含 `node_modules` 的干净源码副本，依赖位于源码之外；输出父目录已存在且与源码互不包含。例如：

```sh
node /absolute/clean-safe-apply/acceptance/run-apply-acceptance.mjs \
  --source /absolute/clean-safe-apply \
  --dependencies /absolute/avenrail/Avenrail_TS_Build_1/node_modules \
  --output-parent /private/tmp/avenrail-acceptance-output
```

不要把已安装依赖的候选目录直接交给包装程序；它会在自己的临时构建副本内创建依赖链接。
验收需要实际原生执行环境，会创建 TEST/COPY 副本和模拟授权。补充检查不能替代原生完整矩阵。不得把 TEST/COPY 授权用于真实项目，文件一致性复验也不等于重新运行应用行为测试。没有强原子写入或任意崩溃自动恢复承诺。
