# 当前视觉版本：v0.2 黑白灰

根据用户对首版配色的反馈，当前原型已改为明亮中性画布、深墨色主操作、灰阶侧栏。增大字号与留白，降低彩色边框密度。下面涉及 Graphite / Cobalt 的内容属于首版设计记录，以当前页面为准。

# Avenrail 视觉与交互设计说明

## 设计前提

用户明确拒绝旧有浅灰 / 雾白与青绿色组合。旧样式核对来自 console-page.ts：背景 #eff3f5、主色 #006d64、深青绿渐变横幅。本轮没有复用旧页面结构与 CSS。

## 本轮方向：Graphite / Cobalt

深石墨灰建立统一工作环境；钴蓝只用于主动作、当前阶段、导航选择和品牌。琥珀指向需用户介入的事项。侧栏更深、正文表面更亮，通过明度与边界区分层级。

| Token | 值 | 用途 |
| --- | --- | --- |
| Canvas | #1b1d23 | 页面画布 |
| Sidebar | #14161b | 导航背景 |
| Surface | #24272f | 卡片和输入区域 |
| Primary | #5279ff | 主按钮 |
| Text | #f2f3f7 | 主要文字 |
| Muted | #9b9fab | 次级信息 |
| Attention | #edb86c | 需处理提醒 |

品牌符号由两条前进轨迹组成，首页的小型轨道图形表达“持续推进”。图形为页面原生矢量与 CSS，不使用无关素材。首页把最重要的输入放在任务列表上方；当前任务高于历史记录；提醒独立成区。

系统中文字体优先，数值适度使用等宽数字。没有远程字体依赖。页面只保留必要状态与内容；工程细节集中到任务详情。对话框出现约 200ms；按用户动作反馈，不使用持续漂浮或循环炫光。

## 设计资源调研

调研日期：2026-11-09。已阅读一手公开仓库或 SKILL 文件；没有全局安装，没有执行外部项目脚本。以下是适用性判断，不是第三方效果保证或排名。

### 1. Anthropic Frontend Design

来源：https://github.com/anthropics/skills/tree/main/skills/frontend-design

原文：https://raw.githubusercontent.com/anthropics/skills/main/skills/frontend-design/SKILL.md

适合：完整页面的视觉方向、字体、布局、避免模板化。此次采纳“先依据真实内容确定设计，再实现与审视”的方法。不能代替产品研究，也不能保证自动生成结果符合用户审美。

### 2. UI UX Pro Max

来源：https://github.com/nextlevelbuilder/ui-ux-pro-max-skill

原文：https://raw.githubusercontent.com/nextlevelbuilder/ui-ux-pro-max-skill/main/.claude/skills/ui-ux-pro-max/SKILL.md

适合：检索设计系统候选、配色/字体建议，以及交互和可访问性检查。此次把它作为调研来源，没有运行其数据库工具，也没有声称获得自动匹配结果。避免将通用 SaaS 配色直接当成产品结论。

### 3. Impeccable

来源：https://github.com/pbakaus/impeccable

适合：已有界面的 critique / audit / polish 等设计审视与打磨。此次参考其仓库说明的评审思路；不声称已安装或运行其审查命令。

## 本轮评审应关注

1. 深色方向是否符合用户对 Avenrail 的整体期待？
2. 首页能否一眼找到新建、当前进展和待处理事项？
3. 设置折叠后是否足够容易启动，同时仍能满足高级用户？
4. 阶段轨道是否准确表达非线性任务，不产生虚假的完成度预期？
5. 交付页是否清楚区分成果预览、源码与验证依据？

审美结论仍需用户评审，不以技能名称或自动检查声称“顶尖”。
