export const steps = ['理解需求', '实现方案', '实际验收', '整理交付'];
export const seedTasks = [
  {id:'AR-024', title:'为标注工作台增加批量导出', project:'Annotation Studio', status:'running', stage:2, updated:'刚刚', time:'12 分钟', icon:'layers', description:'支持按标签筛选标注结果，批量导出 JSON 和 CSV；空结果应给出提示。验证中文字段、文件内容以及下载行为。', checks:[['按标签筛选','passed'],['JSON 导出与字段一致性','passed'],['CSV 中文字段','passed'],['批量下载与空结果提示','running']], events:['已整理 4 项验收条件','在项目副本中完成导出流程','修复 CSV 中文编码问题','正在用浏览器验证批量下载'], files:['source/','change.patch','report.json','APPLY.md'], budget:'30', model:'Codex · 本机默认', supervision:true},
  {id:'AR-023', title:'为 CAD 预览加入失败重试', project:'CAD Viewer', status:'attention', stage:1, updated:'28 分钟前', time:'20 分钟', icon:'box', description:'上传转换失败时保留原始文件，显示具体原因，并允许重试。避免重复上传。', reason:'本轮运行时间已用完，当前成果已保存。追加时间后可以从检查点继续。', checks:[['保留原始文件','passed'],['错误提示','passed'],['失败重试与去重','pending']], events:['完成上传状态梳理','保存第 3 个源码检查点','运行时限已到，进程停止已确认'], files:['checkpoint/','request.md'], budget:'20', model:'Codex · 本机默认', supervision:true},
  {id:'AR-022', title:'轻量库存管理工具', project:'从零创建', status:'success', stage:4, updated:'今天 10:42', time:'18 分钟', icon:'package', description:'创建一个本地库存工具，支持添加物品、库存调整、低库存提示和 CSV 导出。刷新后保留数据。', checks:[['新增与编辑物品','passed'],['库存调整与低库存提示','passed'],['CSV 导出内容','passed'],['刷新后数据保留','passed']], events:['需求已确认','实现库存管理界面','4 项验收全部通过','源码一致性已确认，交付完成'], files:['source/','report.json','README.md'], budget:'30', model:'Codex · 本机默认', supervision:true},
  {id:'AR-021', title:'个人收支记录应用', project:'从零创建', status:'success', stage:4, updated:'昨天 17:26', time:'16 分钟', icon:'chart', description:'按月记录收入与支出，支持分类、筛选和月度汇总。', checks:[['记录新增与删除','passed'],['月度分类与筛选','passed'],['数据持久化','passed']], events:['已完成实现','3 项验收全部通过','交付文件已整理'], files:['source/','report.json','README.md'], budget:'30', model:'Claude · 本机默认', supervision:true},
  {id:'AR-020', title:'项目文档整理与索引', project:'Avenrail', status:'stopped', stage:1, updated:'昨天 14:08', time:'6 分钟', icon:'file', description:'整理项目说明、启动流程与常见问题，补充文档导航。', reason:'任务已停止，已保存现有进展，可继续执行。', checks:[['文档链接可用','pending'],['启动步骤完整','pending']], events:['完成项目调查','用户停止了任务，检查点已保存'], files:['checkpoint/','request.md'], budget:'20', model:'Codex · 本机默认', supervision:true}
];
export const statusNames={running:'进行中', attention:'待处理', success:'已交付', stopped:'已停止', queued:'排队中'};
export const prompts=[
  {icon:'globe',label:'从零做一个应用',text:'做一个轻量的读书记录应用，支持添加书籍、记录阅读进度和笔记，刷新后保留数据。请实际验证新增、筛选和保存。'},
  {icon:'folder',label:'改进现有项目',text:'为现有项目增加批量导出，支持按条件筛选并导出 CSV，保留中文字段。请验证文件内容和空结果提示。'},
  {icon:'wrench',label:'修复一个问题',text:'排查并修复上传失败后无法重试的问题，保留已选择的文件，显示清晰的错误提示，并验证重试和去重行为。'}
];
