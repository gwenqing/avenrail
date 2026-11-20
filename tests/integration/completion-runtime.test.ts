import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('complete runtime wiring: real file/Node/Git checks, explicit model/isolation stubs',async t=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--no-warnings','--experimental-vm-modules',fixture,'--p1','--completion'],{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 assert.equal(run.status,0,run.stderr+'\n'+run.stdout);
 const r=JSON.parse(run.stdout);
 await t.test('repeated invalid plans end an unlimited run with a saved failure, and a repaired plan can deliver',()=>{
  const stalled=r['plan-stall'],repaired=r['plan-feedback-repair'];
  assert.equal(stalled.unlimited,true);
  assert.equal(stalled.status,'NO_NEW_OBSERVATION');
  assert.equal(stalled.savedStatus,stalled.status);
  assert.equal(stalled.stopConfirmed,true);
  assert.equal(stalled.artifactExists,false);
  assert.equal(stalled.verifiers,6);
  assert.equal(repaired.status,'SUCCESS');
  assert.equal(repaired.artifactExists,true);
 });
 await t.test('unlimited resume passes an expired deadline and spent call budgets with the newly selected model',()=>{
  const task=r['unlimited-resume'];
  assert.equal(task.stoppedBeforeResume,'BUDGET_EXHAUSTED');
  assert.equal(task.status,'SUCCESS');
  assert.equal(task.artifactExists,true);
  assert.equal(task.originalDeadline,null);
  assert.equal(task.unlimited,true);
  assert.equal(task.model,'fixture-second');
  assert.equal(task.executors,2);
  assert.ok(task.requestTrace.slice(0,4).every((call:any)=>!call.unlimited&&call.model==='fixture-first'));
  assert.ok(task.requestTrace.slice(4).every((call:any)=>call.unlimited&&call.model==='fixture-second'));
  assert.equal(task.requestTrace.filter((call:any)=>call.role==='executor')[1].threadId,null);
 });
 for(const name of ['happy','design','auto-happy','auto-design','auto-disabled','existing-repo','claude-loop','claude-repair','claude-existing-repo'])await t.test(name+' passes full gates',()=>{
  assert.equal(r[name].status,'SUCCESS');assert.equal(r[name].savedStatus,'SUCCESS');assert.equal(r[name].artifactExists,true);
  assert.equal(r[name].stopConfirmed,true);assert.deepEqual(r[name].listenerDelta,{sigint:0,sigterm:0});
 });
 await t.test('invalid generated syntax is preserved as a planning error, then real checks still execute',()=>{
  const repaired=r['syntax-repair'];assert.equal(repaired.status,'SUCCESS');
  assert.equal(repaired.syntaxProbes,3);assert.equal(repaired.commands,1);
  assert.equal(repaired.planRecords.length,1);assert.equal(repaired.verifiers,2);
  const failure=repaired.history.find((h:any)=>h.result?.error?.includes('Invalid generated Node assertion'));
  assert.ok(failure);assert.equal(failure.result.status,'ERROR');assert.equal(failure.result.verificationId,undefined);
  assert.deepEqual(repaired.history.map((h:any)=>h.decision.kind),['delegate','verify','verify','finalize']);
 });
 await t.test('audit-only artifacts cannot reach executable acceptance, including direct verification',()=>{
  const task=r['audit-only'];assert.equal(task.executors,1);assert.equal(task.verifiers,0);assert.equal(task.artifactExists,false);
  assert.match(JSON.stringify(task.history),/IMPLEMENTATION_INCOMPLETE/);
  assert.equal(task.roles.filter((role:string)=>role==='candidate-readiness').length,1);
 });
 await t.test('implementation repair resumes acceptance; a requested audit document remains document-only',()=>{
  const task=r['audit-repair'];assert.equal(task.status,'SUCCESS');assert.equal(task.executors,2);assert.equal(task.verifiers,1);
  assert.equal(task.roles.filter((role:string)=>role==='candidate-readiness').length,2);
  assert.equal(r['document-audit'].status,'SUCCESS');
  assert.equal(r['document-audit'].roles.includes('semantic'),true);
 });
 await t.test('early scope audit blocks implementation until missing original requirements are registered',()=>{
  assert.equal(r['scope-missing'].executors,0);assert.equal(r['scope-missing'].verifiers,0);assert.equal(r['scope-missing'].artifactExists,false);
  assert.match(JSON.stringify(r['scope-missing'].history),/ORIGINAL_SCOPE_INCOMPLETE/);
  const repaired=r['scope-repair'];assert.equal(repaired.status,'SUCCESS');assert.equal(repaired.executors,1);
  assert.deepEqual(repaired.roles.slice(0,5),['controller','scope-audit','controller','scope-audit','executor']);
  assert.equal(repaired.roles.at(-1),'coverage');
 });
 await t.test('successful automatic path includes early scope audit and retains final coverage, with same checked source',()=>{
  assert.deepEqual(r['auto-happy'].roles,['controller','scope-audit','executor','candidate-readiness','verifier','coverage']);assert.equal(r.happy.callCount,8);
  assert.equal(r['auto-happy'].candidateDigest,r.happy.candidateDigest);
  assert.equal(r['auto-happy'].commands,r.happy.commands);
  assert.deepEqual(r['auto-happy'].history.map((h:any)=>h.origin),['model','controller-authorized-follow-up','controller-authorized-follow-up']);
  assert.equal(r['auto-happy'].originalDeadline-r['auto-happy'].startedAt,60000);
 });
 await t.test('only-design still runs semantic and independent full coverage reviews',()=>{
  assert.deepEqual(r['auto-design'].roles,['controller','scope-audit','executor','candidate-readiness','verifier','semantic','coverage']);
 });
 for(const name of ['omission','auto-omission','no-contract','stale','downgrade','auto-fail','auto-stop-unconfirmed','auto-partial','auto-budget','reuse-guard','reuse-tampered','source-changed'])await t.test(name+' cannot manufacture SUCCESS',()=>{
  assert.notEqual(r[name].status,'SUCCESS');assert.equal(r[name].artifactExists,false);
 });
 await t.test('all registered requirements are still required on automatic finalization',()=>{
  assert.match(JSON.stringify(r['auto-omission'].history),/Missing registered requirement: R2/);
 });
 await t.test('plan reuse reruns all checks with a new candidate and verification binding',()=>{
  const repaired=r['reuse-repair'];assert.equal(repaired.status,'SUCCESS');assert.equal(repaired.verifiers,1);assert.equal(repaired.executors,2);assert.equal(repaired.commands,2);
  const checks=repaired.history.filter((h:any)=>h.decision.kind==='verify').map((h:any)=>h.result);
  assert.equal(checks[0].status,'FAIL');assert.equal(checks[1].status,'PASS');
  assert.notEqual(checks[0].candidateId,checks[1].candidateId);assert.notEqual(checks[0].verificationId,checks[1].verificationId);
  assert.equal(checks[1].planReuse.verificationId,checks[0].verificationId);
  assert.equal(checks[1].observations[0].candidateId,checks[1].candidateId);
  assert.equal(checks[1].observations[0].verificationId,checks[1].verificationId);
  assert.equal(repaired.planRecords.length,2);
 });
 await t.test('invalid reuse never falls back to stale PASS',()=>{
  assert.match(JSON.stringify(r['reuse-guard'].history),/Plan reuse rejected/);
  assert.match(JSON.stringify(r['reuse-tampered'].history),/changed after sealing/);
  assert.equal(r['reuse-guard'].verificationId,'');assert.equal(r['reuse-tampered'].verificationId,'');
 });
 await t.test('failure returns to Controller, unknown stop prevents later actions',()=>{
  assert.deepEqual(r['auto-fail'].roles,['controller','scope-audit','executor','candidate-readiness','verifier','controller']);
  assert.deepEqual(r['auto-stop-unconfirmed'].roles,['controller','scope-audit','executor']);assert.equal(r['auto-stop-unconfirmed'].leasesReleased,0);
  assert.equal(r['auto-budget'].roles.includes('verifier'),false);
 });
 await t.test('second backend uses same acceptance flow and backend-scoped sessions',()=>{
  assert.deepEqual(r['claude-loop'].roles,r['auto-happy'].roles);assert.equal(r['claude-loop'].executorBackend,'claude');
  assert.equal(r['claude-loop'].executorSession.backend,'claude');assert.equal(r['claude-loop'].candidateDigest,r['auto-happy'].candidateDigest);
  assert.equal(r['claude-repair'].verifiers,1);assert.equal(r['claude-repair'].commands,2);assert.equal(r['claude-existing-repo'].originalUnchanged,true);assert.equal(r['claude-existing-repo'].patchExists,true);
 });
 await t.test('existing P1 persistence, cleanup and patch invariants survive',()=>{
  assert.match(r['persistence-error'].thrown,/Injected state persistence failure/);assert.deepEqual(r['persistence-error'].listenerDelta,{sigint:0,sigterm:0});
  assert.equal(r['existing-repo'].originalUnchanged,true);assert.equal(r['existing-repo'].patchExists,true);
  assert.equal(r['metrics-write-error'].status,'SUCCESS');assert.match(r['metrics-write-error'].metricsWarning,/Injected metrics/);
 });
});
