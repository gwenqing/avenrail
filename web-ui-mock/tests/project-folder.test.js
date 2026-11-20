import test from 'node:test';
import assert from 'node:assert/strict';
import {seedState} from '../src/platform/seed.js';
import {approveSpec, createRequirement, createRun} from '../src/platform/model.js';
import {projectRepositories, projectEntries, repositoryPlacementError, validRelativePath} from '../src/platform/project-files.js';

test('a project folder contains independent repositories and ordinary shared files', () => {
  const project = seedState().projects[0];
  assert.equal(projectRepositories(project).length, 2);
  assert.deepEqual(projectRepositories(project).map(r => r.path), ['frontend', 'backend']);
  assert.ok(projectEntries(project).some(e => e.path === 'README.md'));
  assert.ok(projectEntries(project).some(e => e.path === 'docs/architecture.md'));
});
test('multi-repository execution freezes separate baselines, branches and folder scope', () => {
  const p = seedState().projects[0];
  const r = approveSpec(createRequirement(p.id, '跨仓库功能'), 'reviewer');
  const run = createRun(r, p, {executor:'Codex',budget:'60',branch:'main',repositoryIds:p.repositories.map(repo=>repo.id),branches:{[p.repositories[0].id]:'develop',[p.repositories[1].id]:'main'},scopePaths:['frontend','backend','docs']});
  assert.equal(run.snapshot.repositories.length,2);
  assert.equal(run.snapshot.repositories[0].baseline,'9e81a6c');
  assert.equal(run.snapshot.repositories[1].baseline,'demo-api-b7');
  assert.equal(run.snapshot.repositories[0].targetBranch,'develop');
  assert.deepEqual(run.snapshot.scopePaths,['frontend','backend','docs']);
  p.repositories[1].baseline='new-api-head';
  assert.equal(run.snapshot.repositories[1].baseline,'demo-api-b7');
});
test('a folder-only project can execute explicit shared content without inventing a Git repository', () => {
  const p = {...seedState().projects[0],repositories:[],repo:'',git:false};
  const r = approveSpec(createRequirement(p.id,'项目文档'), 'reviewer');
  const run = createRun(r,p,{executor:'Codex',budget:'30',scopePaths:['docs'],repositoryIds:[]});
  assert.deepEqual(run.snapshot.repositories,[]);assert.equal(run.snapshot.repo,'');assert.deepEqual(run.snapshot.scopePaths,['docs']);
});
test('repository placement rejects traversal and overlapping directories', () => {
  const p=seedState().projects[0];
  assert.equal(validRelativePath('../other'),false);assert.equal(validRelativePath('/outside'),false);
  assert.match(repositoryPlacementError(p,'frontend/nested'),/重叠/);
  assert.match(repositoryPlacementError(p,'docs'),/重叠/);
  assert.equal(repositoryPlacementError(p,'services/search'),'');
});
test('execution cannot select another project repository or escape the folder scope', () => {
  const p=seedState().projects[0];const r=approveSpec(createRequirement(p.id,'范围'), 'reviewer');
  assert.throws(()=>createRun(r,p,{executor:'Codex',branch:'main',repositoryIds:['foreign-repo']}),/不属于当前项目/);
  assert.throws(()=>createRun(r,p,{executor:'Codex',branch:'main',scopePaths:['../outside']}),/项目内/);
});
