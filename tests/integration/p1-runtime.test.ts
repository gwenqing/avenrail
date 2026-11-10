import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('P1 runtime instrumentation and failure cleanup (model/isolation are stubs)',async t=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file,'--p1'],{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 assert.equal(run.status,0,run.stderr+'\n'+run.stdout);const results=JSON.parse(run.stdout.trim());
 await t.test('instrumentation adds no model roles or decisions on the success path',()=>{
  assert.deepEqual(results.happy.roles,['controller','scope-audit','executor','candidate-readiness','controller','verifier','controller','coverage']);
  assert.equal(results.happy.status,'SUCCESS');assert.equal(results.happy.callCount,8);
 });
 await t.test('metrics artifact is actually persisted, with unknown usage preserved',()=>{
  const m=results.happy.metrics;assert.ok(m);assert.equal(m.attemptedNativeCalls,8);assert.equal(m.tokens.input.unknownCalls,8);
  assert.equal(m.cost,'UNKNOWN');assert.equal(m.contexts.length,3);assert.ok(m.contexts.every((c:any)=>c.bytes>0));
  assert.ok(m.groups.some((g:any)=>g.category==='snapshot'));assert.ok(m.groups.some((g:any)=>g.category==='command'));
 });
 await t.test('unknown writer stop prevents verification, delivery and lease release',()=>{
  const r=results['stop-unconfirmed'];assert.equal(r.status,'STOP_UNCONFIRMED');assert.equal(r.stopConfirmed,false);
  assert.equal(r.artifactExists,false);assert.equal(r.leasesReleased,0);assert.ok(!r.roles.includes('verifier'));
 });
 await t.test('confirmed interrupted executor preserves partial source and original budget',()=>{
  const r=results['partial-artifact'];assert.equal(r.status,'SUCCESS');assert.ok(r.partial);assert.equal(r.executors,1);
  assert.ok(JSON.stringify(r.history).includes('FIXTURE_INTERRUPTION'));assert.ok(r.originalDeadline-r.startedAt>=60000&&r.originalDeadline-r.startedAt<60100);
  assert.ok(r.metrics.groups.some((g:any)=>g.name==='executor'&&g.statuses.BLOCKED===1));
 });
 await t.test('failed state persistence cannot return SUCCESS and listeners are still removed',()=>{
  const r=results['persistence-error'];assert.match(r.thrown,/Injected state persistence failure/);
  assert.equal(r.leasesReleased,1);assert.deepEqual(r.listenerDelta,{sigint:0,sigterm:0});
 });
 await t.test('existing-project copies still produce a real applicable patch without changing the original',()=>{
  const r=results['existing-repo'];assert.equal(r.status,'SUCCESS');assert.equal(r.originalUnchanged,true);assert.equal(r.patchExists,true);
  const passes=r.history.flatMap((h:any)=>h.result?.observations??[]);assert.ok(passes.some((o:any)=>o.check==='patch-application'&&o.status==='PASS'));
 });
 await t.test('telemetry write failure is visible but never changes acceptance',()=>{
  const r=results['metrics-write-error'];assert.equal(r.status,'SUCCESS');assert.match(r.metricsWarning,/Injected metrics write failure/);assert.equal(r.metrics,null);
 });
 await t.test('source changes during final coverage still prevent SUCCESS',()=>{
  const r=results['source-changed'];assert.notEqual(r.status,'SUCCESS');assert.equal(r.artifactExists,false);
  assert.match(JSON.stringify(r.history),/Task source changed during final coverage review/);
 });
 await t.test('normal and explicitly blocked exits clean up signal listeners',()=>{
  for(const name of ['happy','design','stop-unconfirmed','partial-artifact'])assert.deepEqual(results[name].listenerDelta,{sigint:0,sigterm:0});
 });
});
