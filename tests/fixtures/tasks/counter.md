# 任务：制作一个可用的静态计数器页面

在当前工作区用 HTML/CSS/TypeScript 交付：初始0、加1、减1、重置到0；支持负数；360px可操作。无后端、账号、第三方运行依赖或外网资源。

与静态Web profile相同：入口src/main.ts，index.html引用./app.js，可有styles.css。不启动常驻服务，不修改工作区外文件。

DOM约定：数值data-testid="count"；按钮increment、decrement、reset。三个固定检查：初始0；连续加两次再减一次为1且可减到负数；重置为0并在360px下可点击。另复用构建、加载无异常、打包一致性检查。

该任务用于证明RunLoop不是2048专用硬编码。它不证明跨领域、通用自主规划或长期任务能力。
