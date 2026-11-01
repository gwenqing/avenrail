# 资料与事实边界

查阅日期：2026-10-30。本文档的架构取舍、阶段和预算是设计决议，不是外部资料证明的产品能力。

## 当前工具接口

[S1] OpenAI，Non-interactive mode。
https://developers.openai.com/codex/noninteractive
当前跳转：https://learn.chatgpt.com/docs/non-interactive-mode
依据：codex exec、JSONL公开事件、显式工作区沙箱、精确session续接、自动化认证注意事项；文档明确不再支持--full-auto。开发时以目标机已安装版本help和真实探针锁定参数，不照搬未知版本命令。

[S2] OpenAI，CLI reference / Developer commands。
https://developers.openai.com/codex/cli/reference
当前跳转：https://learn.chatgpt.com/docs/developer-commands?surface=cli
依据：--ask-for-approval、--cd、工作区与权限相关参数。参数可控制行为，不等于完成本产品的停止、版本、交付验证。

[S3] Node.js，Child process。
https://nodejs.org/api/child_process.html
依据：spawn、退出/close事件、信号语义；subprocess.killed不能证明进程已经终止。实际文档版本可能高于用户LTS，实施时只用锁定版本支持的接口。

[S4] Playwright，Web server。
https://playwright.dev/docs/test-webserver
依据：浏览器检查与服务连接/生命周期能力。我们选择不复用未知现有服务，是本产品为避免验错版本作出的决定。

## 理论背景，不作本产品成功证明

[S5] Stuart Russell，Foundations: Rationality and Intelligence。
https://people.eecs.berkeley.edu/~russell/research-bo.html
依据：计算资源约束下的决策与元推理；本方案没有实现精确最优策略。

[S6] Shlomo Zilberstein，Operational Rationality through Compilation of Anytime Algorithms，1993。
https://www2.eecs.berkeley.edu/Pubs/TechRpts/1993/6276.html
依据：有限计算与持续改进结果的研究。保存候选是工程借鉴，不代表Agent质量单调改进。

## 用户资料

[D0] Avenrail_TS_R1_Design.md，本对话提供文件。旧文档第19节把执行、停止与恢复共同放入M1，第20节明确参考模型没有真实运行时。本包把这些拆成更早可交付的真实路径；不把旧参考测试成绩延用为新产品成绩。
[D1] 本对话用户明确：全TS；执行器无关；不限定coding愿景；此前Codex数天未交付2048；本次最优先约束是产品本身可被逐步实现并交付。

没有访问/修改用户Mac本地仓库；没有取得本机Codex版本、配置、真实调用和2048实测结果；没有宣称名字、商标或包名已可用。
