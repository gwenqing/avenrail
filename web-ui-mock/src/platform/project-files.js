export function projectFolder(project) {
  const value = (project.folder || project.name).trim().toLowerCase().replace(/\s+/g, '-').replace(/[\\/]/g, '-');
  return !value || /^\.+$/.test(value) ? 'project' : value;
}
export function projectRepositories(project) {
  if (Array.isArray(project.repositories)) return project.repositories;
  return project.repo ? [{id: `${project.id}-legacy-repo`, name: project.repo.split('/').at(-1), path: 'code', remote: project.repo, branch: 'main', baseline: project.baseline, connected: project.git}] : [];
}
export function projectEntries(project) {
  return project.entries || [{path: 'docs', kind: 'folder'}, {path: 'materials', kind: 'folder'}, {path: 'README.md', kind: 'file', content: `# ${project.name}\n\n${project.description || '项目说明'}\n\n这是项目根目录的普通文件，不属于某个 Git 仓库。`}];
}
export function validRelativePath(path) {
  return typeof path === 'string' && !!path.trim() && !path.startsWith('/') && !path.includes('\\') && !path.split('/').some(p => p === '..' || p === '') && !/^[a-z]:/i.test(path);
}
export function repositoryPlacementError(project, path) {
  if (!validRelativePath(path) || path === '.') return '请填写项目内的相对目录，例如 frontend 或 services/api。';
  const paths = [...projectRepositories(project).map(r => r.path), ...projectEntries(project).map(e => e.path)];
  if (paths.some(existing => existing === path || path.startsWith(`${existing}/`) || existing.startsWith(`${path}/`))) return '这个位置已被占用或与已有目录重叠，请换一个目录。';
  return '';
}
