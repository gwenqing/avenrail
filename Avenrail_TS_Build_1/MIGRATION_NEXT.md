# Next 现状核对（2026-10-31）
实际产品位于 Avenrail_TS_Build_1；父目录和本目录均无 .git，因此不伪造 HEAD 或提交。修改前文件保存在 evidence/next-before；历史 runtime-data/evidence/releases 原地保留。

复用 execute 的真实 JSONL、错误分类、用量、monitorOwned 停止确认；复用 acquireLease/assertControlLocation。原 runTask/web 验收/导出保留为显式 legacy。
默认 cli 的 web-2048/profile、三次尝试和 web dist 假设必须移出默认路径。新增自由任务循环，不增加业务 profile。
本机 Codex 0.163.0；初始链路核对已确认接口为 `codex sandbox -P :workspace -- COMMAND`，不是旧 macos 子命令。嵌套外层限制解除后实际 canary 已验证任务目录正常写入、控制目录拒写；产品原生沙箱保留。
已有执行链历史记录存在，不据此签发本轮 PASS。本轮构建/测试/真实调用结果见 PROGRESS_NEXT.md。

后续已在同一执行器上落地显式 minimal/任务目录权限、受管 HTTP/浏览器、patch、冷接续及原要求覆盖。当前实测版本/失败记录见 PROGRESS_NEXT.md 和 ACCEPTANCE_NEXT_RESULTS.md；初始 :workspace 探针不作为最终读取隔离证明。
