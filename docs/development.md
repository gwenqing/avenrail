# 开发与测试

```sh
npm ci
npm run build
npm run dev -- version
npm test
npm run test:unit
npm run test:integration
```

`npm test` 执行 unit 与 integration 下的全部测试，串行运行测试文件以避免进程和时序检查互相干扰。这些测试不使用真实模型，部分集成测试确实启动子进程、读取 macOS 或 Linux 内核进程标识、使用本地 HTTP 服务并注入崩溃。受限环境可能拒绝这些操作，应在授权的本机环境执行。项目和运行数据目录必须位于系统临时目录之外；不要在 `/tmp` 中运行完整测试或托管任务。Windows 使用 WSL2，安装和验证步骤见 [平台测试](platforms.md)。

原生验证独立运行，例如：

```sh
node --import tsx tests/native/isolation-native-smoke.ts /absolute/new-output-directory
node --import tsx tests/native/p1-native-smoke.ts --run-native --executor both
node --import tsx tests/native/unified-native.ts --run-native --output /absolute/new-output-directory
```

执行前阅读对应文件的参数及前置条件。真实 CLI 检查可能需要登录、浏览器和模型额度，不纳入默认测试与 CI。依赖某轮旧 evidence 或运行编号的历史阶段脚本已随旧归档删除；当前保留的原生检查按各自明确的参数和前置条件执行。

发布源码包：`npm run package`。采用明确文件清单，排除依赖、运行产物、历史目录、凭据和 web-ui-mock。发布包解压后重新安装、编译并检查版本入口。
