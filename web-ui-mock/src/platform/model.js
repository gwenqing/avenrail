import {projectFolder, projectRepositories, projectEntries, validRelativePath} from './project-files.js';

export const clone = value => JSON.parse(JSON.stringify(value));
export const uid = prefix => `${prefix}-${globalThis.crypto.randomUUID()}`;
export function criteria(body) {
  return [...body.matchAll(/^(AC-\d+)[:：]\s*(.+)$/gm)].map(([, id, text]) => ({id, text}));
}
export function updateDraft(requirement, body) {
  if (requirement.spec.status === 'approved') throw new Error('当前 Spec 已确认，请先新建修订。');
  return {...requirement, spec: {...requirement.spec, body, serial: requirement.spec.serial + 1}};
}
export function applyProposal(requirement, proposal) {
  if (proposal.baseSerial !== requirement.spec.serial) throw new Error('正文已经变化，请重新生成建议，避免覆盖你的编辑。');
  if (proposal.status !== 'pending') throw new Error('这条建议已处理。');
  const body = proposal.operation === 'replace' ? proposal.body : requirement.spec.body.replace('\n## 非范围', `\n${proposal.body}\n\n## 非范围`);
  if (body === requirement.spec.body) throw new Error('没有找到建议对应的章节，请在编辑器中手动合并。');
  return updateDraft(requirement, body);
}
export function approveSpec(requirement, actor) {
  if (requirement.spec.status === 'approved') throw new Error('此版本已经确认。');
  if (requirement.proposals.some(p => p.status === 'pending')) throw new Error('请先接受或拒绝待处理的修改建议。');
  const ac = criteria(requirement.spec.body);
  if (!ac.length || new Set(ac.map(x => x.id)).size !== ac.length) throw new Error('请至少添加一条验收标准，且 AC 编号不能重复。');
  const snapshot = {version: requirement.spec.version, body: requirement.spec.body, criteria: ac, actor, at: new Date().toISOString(), serial: requirement.spec.serial, sources: clone(requirement.materials)};
  return {...requirement, stage: 'approved', spec: {...requirement.spec, status: 'approved'}, versions: [...requirement.versions, snapshot]};
}
export function reviseSpec(requirement) {
  if (requirement.spec.status !== 'approved') throw new Error('已有编辑中的草稿。');
  return {...requirement, stage: 'draft', spec: {...requirement.spec, version: requirement.spec.version + 1, status: 'draft', serial: requirement.spec.serial + 1}, proposals: requirement.proposals.map(p => p.status === 'pending' ? {...p, status: 'outdated'} : p)};
}
export function createRun(requirement, project, options) {
  const snapshot = requirement.versions.find(v => v.version === requirement.spec.version);
  if (requirement.spec.status !== 'approved' || !snapshot) throw new Error('请先确认当前 Spec。');
  const repositories = projectRepositories(project);
  const ids = options.repositoryIds || repositories.map(r => r.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !repositories.some(r => r.id === id))) throw new Error('执行范围包含不属于当前项目的仓库。');
  const selected = repositories.filter(r => ids.includes(r.id));
  if (project.environment.status !== 'ready' || selected.some(r => !r.connected) || (selected.length && project.git === false)) throw new Error('请先完成项目仓库和环境准备。');
  if (selected.length && (!options.branch?.trim() || selected.some(repo => options.branches && Object.hasOwn(options.branches,repo.id) && !options.branches[repo.id]?.trim()))) throw new Error('请填写目标分支。');
  const paths = options.scopePaths || [...selected.map(r => r.path), ...projectEntries(project).map(e => e.path)];
  if (!paths.length || paths.some(p => !validRelativePath(p))) throw new Error('请选择项目内的执行目录或文件。');
  if (!['Codex', 'Claude Code'].includes(options.executor)) throw new Error('该执行器尚未完成适配。');
  if (!project.environment.tools.includes(options.executor)) throw new Error('所选执行器未包含在项目环境中。');
  return {id: uid('run'), requirementId: requirement.id, projectId: project.id, title: requirement.title, status: 'queued', stage: 0, executor: options.executor, budget: options.budget, branch: options.branch?.trim() || '', snapshot: clone({...snapshot, projectFolder: projectFolder(project), scopePaths: paths, repositories: selected.map(repo => ({...repo, targetBranch: options.branches?.[repo.id] || options.branch.trim()})), projectFiles: projectEntries(project), repo: selected[0]?.remote || '', baseline: selected[0]?.baseline || '无 Git 仓库', environment: project.environment.version, digest: project.environment.digest}), events: ['模拟任务已加入队列，项目目录与各仓库基线已固定。'], at: new Date().toISOString(), demo: true};
}
export function createRequirement(projectId, title, brief = '') {
  return {id: uid('req'), code: `REQ-${String(Date.now()).slice(-4)}`, projectId, title, brief, stage: 'draft', owner: '我', updated: '刚刚', spec: {version: 1, serial: 1, status: 'draft', body: `# ${title}\n\n## 背景与目标\n${brief || '在这里说明用户遇到的问题，以及本轮希望达到的目标。'}\n\n## 产品行为\n描述主要使用流程和边界情况。\n\n## 验收标准\nAC-01：主要使用流程符合需求。\n\n## 非范围\n本轮不包含的内容。\n\n## 交付要求\n提供项目文件清单、验收证据，以及各涉及仓库的 Git PR。`}, versions: [], materials: [], sessions: [{id: uid('chat'), title: '需求澄清', messages: [{role: 'assistant', text: '我们可以先明确目标和使用场景。你可以上传资料、直接编辑 Spec，或选择下方的示例操作体验协作流程。'}]}], proposals: []};
}
