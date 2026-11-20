# Avenrail Platform 前端重设计

2026-11-10。当前入口为 `src/platform/main.jsx`，从项目中心进入，包含简单账号入口、项目详情、需求工作空间、Spec 与 Agent 协作、运行环境、执行和交付评审。以下旧版本说明保留为历史记录。

最新层级：**账号 → 项目文件夹 → 需求工作空间 → Spec / 工程执行 / 交付评审**。项目文件夹可包含多个独立 Git 仓库及普通文件，项目侧栏持续保留。目录中的仓库、分支和基线分别记录，执行支持选择多个仓库和共享内容；这些仍为前端演示。设计依据与导航契约见 [层级重设计](docs/PRODUCT_HIERARCHY_V3.md)。

```sh
cd /Users/admin/Documents/avenrail/web-ui-mock
npm ci
npm run dev -- --port 4322 --strictPort
```

打开 http://127.0.0.1:4322/ 。不要停止已有的 4321 预览；两版可以独立运行。

建议从 Annotation Studio 的「为标注结果增加批量导出」进入：打开来源、接受建议、确认 Spec、准备执行，核对配置后模拟下发。运行详情可显式推进演示、请求停止、模拟确认停止后接续。交付记录默认不自动标记验收通过。

所有数据都在当前浏览器；账号只用于登录注册界面和演示数据分组，没有真实认证或服务端隔离。请勿输入真实密码、凭据或敏感文件。文字资料支持本地读取，PDF 等格式仅登记元数据。Spec Agent 使用确定的模板演示，真实模型、Git 授权、Docker、PR 和文件解析均未接入。

- `src/platform/App.jsx`：应用导航、项目中心、创建流程与账号界面。
- `src/platform/Workspace.jsx`：文档画布、分屏、资料、会话、建议和版本。
- `src/platform/pages.jsx`：项目配置、环境、工程计划、执行、交付与设置。
- `src/platform/model.js`：草稿、批准、建议冲突和执行快照约束。
- `src/platform/seed.js`：独立的演示数据。
- `src/platform/styles.css`：当前样式和响应式布局。
- `tests/platform.test.js`：版本、来源、执行依据与演示数据归属测试。

旧 `src/main.jsx`、`data.js`、`workflow.js`、`styles.css`、`FlowGuide.jsx` 和既有测试保留。新版使用 `avenrail-platform-v2:` 浏览器键，不覆盖旧演示数据。产品方案见 [产品与交互设计](docs/PLATFORM_PRODUCT_DESIGN.md)，本次交付检查见 [前端验证记录](docs/FRONTEND_REDESIGN_VALIDATION.md)。

---

# v0.3 新增用户路径

页面右上角「用户路径与 PRD」可查看并进入三条主路线。项目空间支持添加演示项目和进入详情；任务详情支持模拟三类异常；交付页签支持基线核对、模拟采用和下一轮改进。全部为 mock。

状态逻辑测试：`npm test`。生产构建：`npm run build`。

# 当前视觉版本：v0.2 黑白灰

根据用户对首版配色的反馈，当前原型已改为明亮中性画布、深墨色主操作、灰阶侧栏。增大字号与留白，降低彩色边框密度。下面涉及 Graphite / Cobalt 的内容属于首版设计记录，以当前页面为准。

# Avenrail Web · 交互式产品原型

独立的 React + Vite 应用，用于评审 Avenrail 全新 Web UI 与产品流程。深石墨灰与钴蓝视觉，不加载旧控制台样式，不连接真实任务服务，不调用模型。

## 启动

```sh
cd /Users/admin/Documents/avenrail/web-ui-mock
npm ci
npm run dev
```

打开 http://127.0.0.1:4321 。生产构建：`npm run build`；构建预览：`npm run preview`。

## 建议评审顺序

1. 首页：从快捷示例填入需求，选择项目，确认创建。
2. 当前运行任务：打开详情，点击「推进演示」，逐步体验验收和交付。
3. 待处理任务：追加时间，接续任务；已有任务运行时进入演示队列。
4. 交付成果：查看预览示意、交付文件清单，下载标记为 mock 的 JSON 报告。
5. 搜索与筛选：⌘/Ctrl K 全局搜索，或在任务页搜索项目与任务。
6. 产品与设计说明：阅读 PRD、设计系统与调研依据。

任务与需求草稿保存在浏览器 localStorage。设置仅作用于当前演示会话。重置入口：环境与设置 → 重置 → 确认。静态示意预览不是生成的应用；下载报告不包含真实源码。

## 文件

- `src/main.jsx`：页面、组件和交互流程。
- `src/data.js`：独立演示数据与状态文案。
- `src/styles.css`：独立样式、响应式与减少动态效果支持。
- `docs/PRD.md`：产品范围、状态模型、接口边界和验收要求。
- `docs/DESIGN.md`：视觉决策与外部设计资源调研。

## 快捷键

- ⌘/Ctrl K：搜索与快捷操作。
- N：定位新建任务输入框（输入或弹窗中不触发）。
- ⌘/Ctrl Enter：从需求输入框打开创建确认。
- Esc：关闭弹窗。

## 边界

原型队列为前端提案。现有控制台单任务运行；真实接入需要实现队列、幂等创建、停止确认、预览生命周期和交付下载服务。当前阶段不修改运行器或原控制台。
