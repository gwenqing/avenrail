# 依据与验证边界

检索日：2026-10-31。架构分工、阶段、样例与预算是本次设计建议；以下来源只支持具体既有文档/工具事实，不证明Next已可用或优于原生Agent。

## 用户已有资料

[D1]《Avenrail_TS_Build_1_架构与实施计划.md》：固定profile、固定Web入口；禁止语义控制塔与动态验收；仅按规则修复/REFRAME。这里纠正的是明确产品边界，不是为旧任务再加一种名称。

[D2]《EvoMesh_v6.3_完整设计.md》，内部v6.3.4：附录G/H记录代理实验不是产品运行；特定重编排配方在小型合成任务上未改善完成率且增加耗时；部分表面优势因checker无依据限制被撤回。本次没有独立复现其底层资产。

[D3] 当前用户反馈：第一版代码试运行提示只支持2048/计数器。实际仓库路径/commit/运行日志未在本次提供；不能据旧设计推定代码实现状态。

## 官方工具资料

[S1] OpenAI Agents SDK，Agent Orchestration。
https://openai.github.io/openai-agents-js/guides/multi-agent/
依据：LLM编排与代码编排可混合；Manager可调用其他Agent。本计划不要求引入该SDK。

[S2] OpenAI Codex，Non-interactive mode。
https://developers.openai.com/codex/noninteractive
当前解析页：https://learn.chatgpt.com/docs/non-interactive-mode
依据：codex exec、JSONL、output-schema、现有认证、指定session续接。参数以目标机help和探针为准。

[S3] OpenAI Codex，Developer commands / sandbox。
https://learn.chatgpt.com/docs/developer-commands?surface=cli
依据：原生sandbox命令可运行普通进程；不同平台/版本配置有差异，不从文档例子推定本机隔离已生效。

[S4] OpenAI Codex，Agent approvals & security。
https://learn.chatgpt.com/docs/agent-approvals-security
依据：sandbox与审批边界、平台差异、本机验证。Next不得自动关闭安全限制来跑通任务。

[S5] Node.js，Child process。
https://nodejs.org/api/child_process.html
依据：spawn/进程生命周期；subprocess.killed不等于进程已终止。使用用户锁定版本的适用API。

[S6] Playwright，Web server。
https://playwright.dev/docs/test-webserver
依据：服务启动、就绪与关闭能力；默认继承环境/复用已有服务等行为需要本产品显式处理。

## 本次交付状态

仅交付规划、指令、提示模板及验收定义。没有修改用户仓库、没有真实Controller/Executor运行、没有在用户Mac验证沙箱、没有产品验收PASS。文件间引用和打包可做静态核对，它们不等于实现验证。
