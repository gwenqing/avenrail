import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveContext, projectData} from '../src/platform/navigation.js';
import {seedState} from '../src/platform/seed.js';

test('deep links restore project and requirement for run and delivery', () => {
  const db = seedState();
  const run = resolveContext(db, 'run', 'run-example');
  assert.equal(run.project.id, 'avenrail');assert.equal(run.requirement.id, 'cli');assert.equal(run.section, 'runs');
  const delivery = resolveContext(db, 'delivery', 'delivery-cli');
  assert.equal(delivery.project.id, 'avenrail');assert.equal(delivery.requirement.id, 'cli');assert.equal(delivery.section, 'deliveries');
});
test('project aggregates exclude other project entities without mutating shared data', () => {
  const db = seedState();const original = structuredClone(db);const scoped = projectData(db, 'annotation');
  assert.deepEqual(scoped.projects.map(p => p.id), ['annotation']);
  assert.ok(scoped.requirements.length > 0);assert.ok(scoped.requirements.every(r => r.projectId === 'annotation'));
  assert.deepEqual(scoped.runs, []);assert.deepEqual(scoped.deliveries, []);assert.deepEqual(db, original);
});
test('project section survives routes and unavailable entities do not borrow a project', () => {
  const db = seedState();const context = resolveContext(db, 'project', 'cad', 'environment');
  assert.equal(context.project.id, 'cad');assert.equal(context.section, 'environment');
  assert.equal(resolveContext(db, 'run', 'missing').project, null);
  assert.equal(resolveContext(db, 'requirement', 'missing').requirement, null);
});
