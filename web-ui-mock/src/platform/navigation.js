export const projectSections = [
  ['overview', '项目概览'],
  ['requirements', '需求'],
  ['runs', '执行记录'],
  ['deliveries', '交付评审'],
  ['files', '项目文件夹'],
  ['environment', '运行环境'],
  ['sources', '需求资料汇总'],
  ['settings', '项目设置'],
];

export function resolveContext(db, kind, id, section = 'overview') {
  const run = kind === 'run' ? db.runs.find(r => r.id === id) : null;
  const delivery = kind === 'delivery' ? db.deliveries.find(d => d.id === id) : null;
  const requirementId = kind === 'requirement' ? id : run?.requirementId || delivery?.requirementId;
  const requirement = db.requirements.find(r => r.id === requirementId) || null;
  const projectId = kind === 'project' ? id : requirement?.projectId || run?.projectId || delivery?.projectId;
  const project = db.projects.find(p => p.id === projectId) || null;
  const selectedSection = kind === 'requirement' ? 'requirements' : kind === 'run' ? 'runs' : kind === 'delivery' ? 'deliveries' : section;
  return {project, requirement, run, delivery, section: selectedSection};
}

export function projectData(db, projectId) {
  return {...db,
    projects: db.projects.filter(p => p.id === projectId),
    requirements: db.requirements.filter(r => r.projectId === projectId),
    runs: db.runs.filter(r => r.projectId === projectId),
    deliveries: db.deliveries.filter(d => d.projectId === projectId),
  };
}
