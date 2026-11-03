# 网页、HTTP、中断恢复与后端切换：原生复核

日期：2026-11-03（Asia/Shanghai）。本轮基于已合并的 P0/P1 主分支，补充真实模型、macOS 原生命令隔离、Chromium、本机服务及进程中断验证。不是仅使用协议 fixture 的接线测试，也不是通用成功率或稳定发行版验收。

## 发现及修复

一次 Codex → Claude 切换中，运行时正确清空了当前验证资格和旧会话，但 Controller 读取历史 PASS 后错误选择 stop，把尚未交付的任务视为完成。运行时如实保存 STOPPED，没有签发 SUCCESS。

修复在决策上下文中明确保留后端变化、接续记录及当前验证资格政策；后端切换记录被废弃的 verification ID。Controller 提示明确：恢复继续原任务，切换后重新验证，stop 代表放弃任务，不能代替 finalize。原有绑定、源码一致性、覆盖审查及停止确认门槛没有放宽。新增回归确认：历史 PASS 保留可追溯，但不恢复当前交付资格；失效记录在清空前保存。

另一次网页计划在普通 command 中启动监听服务，受到无网络策略拒绝；受管浏览器检查实际通过。补充 Verifier 提示：普通 command 没有 loopback 权限，所有在线服务行为都使用 managed HTTP/browser 检查。不能以静态检查代替要求的实际行为。原失败保留，后续必须重新执行实际检查。

Claude 网页任务还暴露了两种计划格式错误：将省略了中间句子的原文拼成 sourceQuote，以及在 JSON 数据中使用非法的单引号转义。此前笼统的“无效证据规格”反馈导致反复生成同一错误，Controller 甚至错误请求用户提供格式或豁免浏览器检查；实际任务没有获得 SUCCESS。

补充的修复保持拒绝条件不变：无效 sourceQuote 直接报告检查 ID、收到的字符串及连续原文修正指引；计划 Schema 提供已经登记的合法引用例子，仍接受其他合法连续原文。建议的 argv 写入程序先执行 JSON.parse，再原样写入数据，格式错误可以在该轮工具调用中立即反馈，且不执行检查代码；运行时原有封存和验证继续执行。提示明确要求内部格式问题自行修复，不能向用户请求放宽必要验收。空 sourceRefs 也在原校验中被拒绝，现补齐 Schema 的非空/唯一约束，并对所有原有元数据校验逐项报告无效字段，保持既有拒绝条件。新增子进程测试确认非法 JSON 不会创建/覆盖计划，合法字节和检查程序仅作为数据保存，不会执行。

浏览器断言失败现在保留具体 action、selector、expected、页面 URL 和失败步骤，便于根据实际元素定位；最终验证状态与关闭规则保持不变。实际错误暴露了“空容器存在”和“空容器可见”被混淆的问题，Verifier 指引改为用 assertCount 检查存在性，并保留添加、删除、刷新保存的实际业务断言。最终版本另以真实 Chromium 完成正常交互与故意错误断言的正反例，确认定位信息及关闭证据。该附加检查首次验收脚本错误假定了关闭记录的位置，改为查找实际生命周期记录后通过，原日志保留。

Claude 网页初轮多次生成无效计划并停在 NEEDS_INPUT；补充反馈后接续，仍产生上述额外可见性前提，后受控取消。随后以该轮冻结的候选源码为只读输入，新建独立复核任务，并从停止检查点加载最新指引继续。原任务截止时间和失败记录保留；后面的 Claude 网页行表示已有候选的真实复核，不计为原从零任务成功。

最终 Coverage 曾将行为检查 ID 额外引用到 artifact 需求行，运行时按既有需求映射拒绝，模型随后错误声称平台校验有缺陷而停止。新增生成约束直接绑定封存计划中的 required 检查与对应需求/证据类别，继续允许 FAIL、INCONCLUSIVE 和空引用的诚实负面结论；实际 coverage gate 保持不变。恢复上下文补充实际记录的最近运行器源码版本，让 Controller 在代码变化后通过正常决策取得新观察；版本变化本身不证明修复、不清除历史、不授权重放未知副作用。

## 验证范围和结果

| 类别 | 后端 / 方向 | 实际结果 |
| --- | --- | --- |
| 网页 | Codex，从零新建 | SUCCESS，独立浏览器 PASS；错误断言按预期 FAIL 并关闭进程 |
| 网页 | Claude，前轮冻结候选的新任务复核及接续 | SUCCESS，独立浏览器 PASS；错误断言按预期 FAIL 并关闭进程 |
| HTTP | Codex，从零新建 | SUCCESS，独立创建/查询/重启保存/删除 PASS；错误状态断言按预期 FAIL |
| HTTP | Claude，从零新建 | SUCCESS，同上独立检查 PASS；错误状态断言按预期 FAIL |
| 中断与切换 | Codex 中断 → Codex 恢复 → Claude 接续 | SUCCESS，停止/预算/历史/新验证绑定及独立行为检查 PASS |
| 中断与切换 | Claude 中断 → Claude 恢复 → Codex 接续 | SUCCESS，同上不变量及独立行为检查 PASS |
| 原生会话接续 | Codex | 同一会话 ID，FIRST → SECOND 实际读写及停止确认 PASS |
| 原生会话接续 | Claude | 同上真实接续 PASS |

以上是分阶段验证；每轮源码版本、时限、原始失败及独立检查保存在本机汇总。最后的 Coverage 绑定修复在真实 Claude 审查中生效：跨需求引用先被结构校验拒绝，CLI 修正后通过正常交付 gate。通用引用表提示与逐项诊断另由完整回归覆盖。

网页任务生成无第三方依赖的本地笔记应用。产品内运行受管浏览器验收；额外独立检查在另一份交付副本中启动真实 Chromium，添加 Alpha/Beta、断言两条记录、刷新、删除第一条，再刷新确认只剩 Beta，并保存截图、浏览器参数与进程关闭证据。另用错误的 999 条断言确认报告 FAIL 且关闭浏览器/服务。

HTTP 任务生成无第三方依赖的笔记服务。额外独立检查通过 POST 创建、GET 查询、关闭并重新启动服务、确认 DATA_DIR 中数据保留、DELETE 删除及 GET 空结果验证实际交付；故意将 /health 预期状态设为 418，确认 FAIL 和清理。两个后端均完成产品内验收、最终覆盖审查与额外独立检查。

恢复任务在真实 Executor 已写入 README 和源码、尚未完成时向本次测试进程发送 SIGTERM。确认 CANCELLED、物理停止与部分候选保存后，使用同一后端冷启动 resume；取得 PASS 后再次中断，再以另一后端冷启动 resume。观察切换后的持久化状态中验证和会话为空，确认新后端实际重新生成/执行检查，使用新 verification ID 最终交付。原需求、截止时间、工作区、既有调用与失败历史保持不变；原输入源码和 keep.txt 未被修改，补丁应用通过，最终 sum 行为另以原生隔离命令独立断言。成功任务再次 resume 或切换均在调用模型前拒绝，运行记录不变。

两个后端另各用两次真实原生调用验证同一会话 ID 接续：第一次写 FIRST；第二次读取确认并改为 SECOND，最终检查磁盘内容与停止确认。

## 复现入口

先按主 README 安装锁定依赖、构建，配置两个 CLI 的既有认证和可执行路径；不要向源码仓库复制凭据。以下入口明确产生真实模型用量：

```sh
cd Avenrail_TS_Build_1
node --import tsx scripts/p1-extended-native.ts --run-native --case web --executor codex --output /absolute/new-web-directory
node --import tsx scripts/p1-extended-native.ts --run-native --case http --executor claude --output /absolute/new-http-directory
node --import tsx scripts/p1-extended-native.ts --run-native --case recovery --executor codex --output /absolute/new-recovery-directory
node --import tsx scripts/p1-extended-native.ts --run-native --case session --executor claude --output /absolute/new-session-directory
```

网页/HTTP case 还支持 --repo 指定只读候选输入；--resume 与 --data 可接续已有记录，截止时间保持原值。四种 case 均支持 codex/claude；recovery 从指定后端开始，最后切换至另一个。输出目录必须尚不存在。脚本使用真实工作目录、独立输出和实际进程停止；不向 Controller 注入解决方案或伪造 PASS。原始模型事件、候选应用、失败和截图保留在本机独立目录，未提交到仓库。

## 环境和边界

- macOS / Node v24.22.0，使用仓库锁定依赖；Codex CLI 0.163.0，Claude CLI 2.1.316。Claude 使用用户授权的已有自定义服务配置，请求 claude-sonnet-4-6，未核实服务内部路由身份。Claude 工具仍通过现有 Codex 原生隔离运行。
- 显式测试总预算 1800 秒，Controller / Executor / Verifier-Coverage 时限 180 / 600 / 300 秒。生产默认时限未改。会话直连测试每次调用上限 300 秒。所有参数保存在本机报告中。
- 完整构建及 201 项自动化回归通过，新增原生脚本严格类型检查通过。普通回归仍含明确的模型/隔离替身，不冒充真实模型验证。
- 本轮覆盖笔记网页、笔记 HTTP 服务、sum 函数库、受控 SIGTERM 和两个切换方向。未验证任意 SIGKILL/断电恢复、暂存目录丢失恢复、全部历史发布集、外网部署或跨平台安装，也未证明默认时限下任意任务必成。
- 无效计划、被拒绝的检查和停止失败任务按原样保留；不删除失败后计算成功率。部分成功证据来自修复前阶段，修复涉及的方向另行重跑；具体源码摘要与阶段见本机汇总。金额仍为 UNKNOWN。
