import test from 'node:test';
import assert from 'node:assert/strict';
import {applyProposal, approveSpec, createRequirement, createRun, reviseSpec, updateDraft} from '../src/platform/model.js';
import {seedState} from '../src/platform/seed.js';

const actor = 'Reviewer';
function approved() {return approveSpec(createRequirement('annotation', 'Test requirement', 'A stable goal'), actor);}
test('approved Spec cannot be edited and revision preserves approved snapshot', () => {
  const r = approved();const original = structuredClone(r.versions[0]);
  assert.throws(() => updateDraft(r, 'overwritten'), /已确认/);
  const next = updateDraft(reviseSpec(r), '# New draft\nAC-01：Changed');
  assert.equal(next.spec.version, 2);assert.equal(next.spec.status, 'draft');assert.deepEqual(next.versions[0], original);
});
test('stale or already handled proposal cannot overwrite human edits', () => {
  const r = createRequirement('annotation', 'Test');
  const proposal = {baseSerial: r.spec.serial, status: 'pending', operation: 'append', body: 'AC-02：Explicit boundary.'};
  const changed = updateDraft(r, `${r.spec.body}\nHuman edit`);
  assert.throws(() => applyProposal(changed, proposal), /正文已经变化/);
  assert.throws(() => applyProposal(r, {...proposal, status: 'accepted'}), /已处理/);
  assert.match(applyProposal(r, proposal).spec.body, /AC-02/);
});
test('approval refuses unresolved proposals, missing criteria, or duplicate IDs', () => {
  const r = createRequirement('annotation', 'Test');
  assert.throws(() => approveSpec({...r, proposals: [{status: 'pending'}]}, actor), /待处理/);
  assert.throws(() => approveSpec(updateDraft(r, '# Empty'), actor), /验收标准/);
  assert.throws(() => approveSpec(updateDraft(r, 'AC-01：a\nAC-01：b'), actor), /编号不能重复/);
});
test('run freezes Spec and source content instead of following later defaults', () => {
  const p = seedState().projects[0];
  const draft = createRequirement(p.id, 'Frozen input');draft.materials.push({id: 'm1', content: 'Original source'});
  const r = approveSpec(draft, actor);
  const run = createRun(r, p, {executor: 'Codex', branch: 'main', budget: '60'});
  r.versions[0].body = 'Changed after approval';r.versions[0].sources[0].content = 'Changed source';p.environment.version = 'v99';p.baseline = 'new-head';
  assert.notEqual(run.snapshot.body, r.versions[0].body);assert.equal(run.snapshot.sources[0].content, 'Original source');assert.equal(run.snapshot.environment, 'v3');assert.equal(run.snapshot.baseline, '9e81a6c');assert.equal(run.status, 'queued');
});
test('run cannot bypass approval, Git connection, environment, or adapter checks', () => {
  const r = approved();const p = seedState().projects[0];const options = {executor: 'Codex', branch: 'main', budget: '30'};
  assert.throws(() => createRun(reviseSpec(r), p, options), /确认/);
  assert.throws(() => createRun(r, {...p, git: false}, options), /仓库和环境/);
  assert.throws(() => createRun(r, {...p, environment: {...p.environment, status: 'attention'}}, options), /仓库和环境/);
  assert.throws(() => createRun(r, p, {...options, executor: 'CodeBuddy'}), /尚未完成适配/);
  assert.throws(() => createRun(r, p, {...options, branch: ' '}), /目标分支/);
  assert.throws(() => createRun(r, {...p, environment: {...p.environment, tools: []}}, options), /未包含/);
});
test('seeded requirements and runs have matching project and Spec ownership', () => {
  const data = seedState();
  for (const r of data.requirements) assert.ok(data.projects.some(p => p.id === r.projectId));
  for (const run of data.runs) {const r = data.requirements.find(r => r.id === run.requirementId);assert.ok(r);assert.equal(run.projectId, r.projectId);assert.ok(run.snapshot.body);}
  for (const d of data.deliveries) {const run = data.runs.find(r => r.id === d.runId);assert.equal(d.projectId, run.projectId);assert.equal(d.specVersion, run.snapshot.version);}
});
