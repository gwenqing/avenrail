import {stageAcceptanceLoop,stageTestRuntime} from '../fixtures/test-runtime.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {digest,fileManifest} from '../../src/workspace/project.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';

test('outer Supervisor changes the rejected coverage request and verifies delivery without operator input',async t=>{
 const packageRoot=fileURLToPath(new URL('../../',import.meta.url));
 const parent=path.join(packageRoot,'.local');await fs.mkdir(parent,{recursive:true});
 const root=await fs.mkdtemp(path.join(parent,'supervised-schema-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'runtime'),worker=path.join(runtime,'src','orchestration');
 const fixture=pathToFileURL(await stageAcceptanceLoop(runtime)).href;
 await fs.writeFile(path.join(worker,'supervisor-worker.ts'),"process.argv.push('--schema-worker'); await import("+JSON.stringify(fixture)+");");
 const runtimeId=digest(JSON.stringify(await fileManifest(path.join(runtime,'src'))));
 const host=await stageTestRuntime(path.join(root,'host'));
 const driver=path.join(root,'driver.mjs');
 await fs.writeFile(driver,`import {runSupervised} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor.ts')).href)};
 const result=await runSupervised({prompt:'Return 2.',maxSeconds:45,dataDir:${JSON.stringify(path.join(root,'data'))}},{runtimeRoot:${JSON.stringify(runtime)},pollMs:20});
 console.log(JSON.stringify({status:result.status,phase:result.supervision.phase,error:result.supervision.error,attempts:result.supervision.attempts,
 versions:result.productVersions.map(v=>v.id),events:result.supervision.events.map(e=>e.action),roles:result.calls?.map(c=>c.role),delivery:result.delivery}));`);
 const run=spawnSync(process.execPath,['--import',path.join(packageRoot,'node_modules/tsx/dist/loader.mjs'),driver],{
  encoding:'utf8',timeout:55000,env:{...process.env,NODE_OPTIONS:'--experimental-vm-modules',AVENRAIL_CODEX_PATH:'/usr/bin/false'}});
 assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout);
 if(result.status!=='SUCCESS'){
  const supervisors=path.join(root,'data','supervisors'),[id]=await fs.readdir(supervisors);
  const log=await fs.readFile(path.join(supervisors,id,'attempts',String(result.attempts),'worker.log'),'utf8');
  assert.fail(JSON.stringify(result)+'\n'+log.slice(-2400));
 }
 assert.equal(result.phase,'delivered');assert.equal(result.attempts,2);
 assert.deepEqual(result.versions,[runtimeId]);
 assert.ok(result.events.includes('coverage-schema-recovery'));assert.equal(result.roles.filter((r:string)=>r==='coverage').length,2);
 assert.equal(result.roles.filter((r:string)=>r==='executor').length,1);assert.equal(result.roles.filter((r:string)=>r==='verifier').length,1);
 assert.equal(JSON.parse(await fs.readFile(path.join(result.delivery,'supervision.json'),'utf8')).status,'SUCCESS');
});

test('confirmed schema refusal stops the worker once and a supervisor-authorized transport completes the fixed PASS',()=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file,'--schema-checkpoint'],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 for(const row of Object.values(JSON.parse(run.stdout)) as any[]){
  const first=row.blockedCheckpoint;
  assert.equal(first.status,'BLOCKED');
  assert.equal(first.block.schemaPath,'/properties/corrections/items/anyOf/0/properties/failureExcerpt');
  assert.equal(row.suppressed.key,first.block.requestKey);
  assert.equal(row.suppressed.status,'BLOCKED');
  assert.equal(row.suppressed.roles.filter((r:string)=>r==='coverage').length,1);
  assert.equal(row.status,'SUCCESS',row.error);assert.equal(row.artifactExists,true);
  assert.equal(row.roles.filter((r:string)=>r==='coverage').length,2);
  assert.equal(row.verificationId,first.verification);assert.equal(row.candidateId,first.candidate);
  assert.equal(row.verifiers,1);assert.equal(row.executors,1);
 }
});

test('Next acceptance wiring with stubbed model and platform, not native end-to-end',async t=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr+'\n'+run.stdout);
 const results=JSON.parse(run.stdout.trim());
 for(const name of ['happy','design'])await t.test(name+' completes and persists delivery',()=>{
  assert.equal(results[name].status,'SUCCESS');assert.equal(results[name].savedStatus,'SUCCESS');
  assert.equal(results[name].artifactExists,true);assert.ok(results[name].contractDigest);
 });
 await t.test('omitted coverage cannot sign SUCCESS',()=>{
  assert.notEqual(results.omission.status,'SUCCESS');
  assert.match(JSON.stringify(results.omission.history),/Missing registered requirement: R2/);
 });
 await t.test('no implementation before requirement registration',()=>{
  assert.equal(results['no-contract'].executors,0);assert.notEqual(results['no-contract'].status,'SUCCESS');
 });
 await t.test('interrupted or invalid re-verification cannot reuse previous PASS',()=>{
  assert.notEqual(results.stale.status,'SUCCESS');assert.equal(results.stale.verificationId,'');
  assert.match(JSON.stringify(results.stale.history),/Missing current verification/);
 });
 await t.test('failed behavior cannot be redefined as semantic success',()=>{
  assert.equal(results.downgrade.executors,1);assert.notEqual(results.downgrade.status,'SUCCESS');
  assert.match(JSON.stringify(results.downgrade.history),/Cannot rewrite or downgrade/);
 });
});

test('an inaccessible review retries the same checks once and never publishes an unread verdict',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--review-inputs'],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout);
 for(const row of Object.values(result) as any[]){
  assert.equal(row.roles.filter((role:string)=>role==='coverage').length,2);
  assert.equal(row.executors,1);
  assert.equal(row.verifiers,1);
  assert.equal(row.history.filter((h:any)=>h.decision.kind==='verify').length,1);
 }
 assert.equal(result['review-access-retry'].status,'SUCCESS');
 const blocked=result['review-access-blocked'];
 assert.equal(blocked.status,'NO_NEW_OBSERVATION');
 assert.equal(blocked.artifactExists,false);
 assert.equal(blocked.history.at(-1).result.recovery.kind,'read-review-inputs');
 assert.equal(blocked.history.at(-1).result.recovery.nextAction,'finalize');
});

test('a diagnostic planning timeout is retryable for a changed observation but stays bound for the same objective',()=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file,'--intent-retry'],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const rows=JSON.parse(run.stdout);
 for(const [name,attempts] of [['intent-retry-new',2],['intent-retry-same',1]] as const){
  const row=rows[name],verified=row.history.filter((h:any)=>h.decision.kind==='verify');
  assert.equal(row.roles.filter((role:string)=>role==='verifier').length,attempts,row.error);
  assert.equal(verified[0].result.status,'ERROR');assert.equal(verified[1].result.status,attempts===2?'DIAGNOSTIC_PASS':'ERROR');
  assert.equal(row.verificationId,'');assert.equal(row.artifactExists,false);
 }
});

test('a stopped Verifier hands one candidate read directly to its Supervisor within the original budgets',()=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file,'--supervisor-observe'],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const rows=JSON.parse(run.stdout);
 const success=rows['supervisor-observe-complete'],limited=rows['supervisor-observe-budget'];
 assert.equal(success.status,'SUCCESS',success.error);
 assert.deepEqual(success.history.map((h:any)=>h.decision.kind),['delegate','verify','observe','verify','finalize']);
 const observed=success.history[2];
 assert.equal(observed.origin,'supervisor-authorized-observation');
 assert.equal(observed.decision.authorization.supervisorRef,success.recoveryDecisions[0].evidence);
 assert.equal(observed.result.purpose,'OBSERVATION');
 assert.equal(observed.result.state,'OBSERVED');
 assert.equal(success.roles.filter((role:string)=>role==='controller').length,4);
 assert.equal(success.roles.filter((role:string)=>role==='verifier').length,2);
 assert.equal(success.reviewEvents.length,1);
 assert.equal(success.usedDecisions,success.decisionLimit);
 assert.equal(limited.status,'BUDGET_EXHAUSTED',limited.error);
 assert.deepEqual(limited.history.map((h:any)=>h.decision.kind),['delegate','verify']);
 assert.equal(limited.usedDecisions,limited.decisionLimit);
 assert.equal(limited.artifactExists,false);
 for(const row of [success,limited])assert.equal(row.originalDeadline-row.startedAt,60000);
});

test('a draftless Verifier timeout splits the group; resume with a changed budget only calls the missing leaf',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--verifier-timeout'],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout)['verifier-empty-timeout'];
 const {first,unchanged}=result.planningRecovery;
 assert.deepEqual(result.planningCalls,[['R1','R2'],['R1'],['R2'],['R2']]);
 for(const stop of [first,unchanged]){
  assert.equal(stop.status,'BLOCKED');
  assert.equal(stop.calls,3);
  assert.equal(stop.verification,'');
  assert.equal(stop.candidate,result.candidateId);
  assert.match(stop.error,/Pending requirements: R2/);
 }
 assert.equal(result.executors,1);
 assert.equal(result.status,'SUCCESS',result.error);
 assert.equal(result.artifactExists,true);
});

test('scoped verification runs only assigned requirements and cannot authorize delivery',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--scope-probe'],{
  encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const results=JSON.parse(run.stdout);
 for(const [name,status] of [['scope-probe-complete','DIAGNOSTIC_PASS'],['scope-probe-fails','DIAGNOSTIC_FAIL']]){
  const row=results[name],probe=row.probe;
  assert.equal(row.history.find((h:any)=>h.decision.kind==='verify')?.result.status,status,JSON.stringify(row.history));
  assert.deepEqual(probe.snapshots[0],{kind:'finalize',formal:'',plans:0,delivered:false});
  assert.ok(row.history.find((h:any)=>h.decision.kind==='finalize')?.result.rejected?.length);
  assert.equal(probe.diagnostics.length,1);
  const report=probe.diagnostics[0];
  assert.equal(report.candidateId,row.candidateId);
  assert.equal(report.contractDigest,row.contractDigest);
  const observed=report.observations.filter((o:any)=>o.required===true);
  assert.deepEqual(observed.map((o:any)=>[o.check,o.requirementIds,o.status,o.stdout]),
   [['check-R1',['R1'],name==='scope-probe-complete'?'PASS':'FAIL',name==='scope-probe-complete'?'2\n':'1\n']]);
 }
 const complete=results['scope-probe-complete'];
 assert.deepEqual(complete.planningCalls,[['R1'],['R2']]);
 assert.deepEqual(complete.probe.commands,['--first','--first','--second']);
 assert.deepEqual(complete.probe.snapshots[1],{kind:'verify',formal:'',plans:0,delivered:false});
 assert.equal(complete.probe.formal.length,1);
 assert.equal(complete.probe.formal[0].verificationId,complete.verificationId);
 assert.deepEqual(complete.probe.formal[0].observations.filter((o:any)=>o.required).map((o:any)=>[o.check,o.stdout]),
  [['check-R1','2\n'],['check-R2','3\n']]);
 assert.ok(complete.probe.formal[0].observations.filter((o:any)=>o.required).every((o:any)=>o.verificationId===complete.verificationId));
 assert.equal(complete.status,'SUCCESS',complete.error);
 assert.equal(complete.artifactExists,true);
 const failed=results['scope-probe-fails'];
 assert.deepEqual(failed.probe.commands,['--first']);
 assert.deepEqual(failed.planningCalls,[['R1']]);
 for(const name of ['scope-probe-fails','scope-probe-unknown','scope-probe-duplicate','scope-probe-overreach']){
  const row=results[name];
  assert.equal(row.artifactExists,false);
  assert.notEqual(row.status,'SUCCESS');
  assert.equal(row.verificationId,'');
  assert.equal(row.planRecords.length,0);
  assert.deepEqual(row.probe.formal,[]);
  if(name!=='scope-probe-fails')assert.deepEqual(row.probe.commands,[],name);
  if(name==='scope-probe-unknown'||name==='scope-probe-duplicate'){
   assert.equal(row.status,'BLOCKED',row.error);
   assert.match(row.error,/unique proper subset of the registered requirement IDs/);
   assert.equal(row.roles.at(-1),'controller-format');
   assert.equal(row.verifiers,0,name);
  }
 }
});

test('a stopped Verifier resumes an incomplete check once with Supervisor approval',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--verifier-fragments'],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,run.stderr);
 const results=JSON.parse(run.stdout);
 const complete=results['verifier-fragment-completes'],stalled=results['verifier-fragment-stalls'];
 for(const row of [complete,stalled]){
  assert.deepEqual(row.fragmentCalls,[
   {ids:['R1'],restored:false,priorDecisions:[]},
   {ids:['R1'],restored:true,priorDecisions:['continue']}
  ],row.error);
  assert.equal(row.verifiers,2);
  assert.equal(row.executors,1);
 }
 assert.equal(complete.status,'SUCCESS',complete.error);
 assert.ok(complete.verificationId);
 assert.equal(complete.artifactExists,true);
 assert.equal(complete.history.find((entry:any)=>entry.decision.kind==='verify').result.observations[0].status,'PASS');
 assert.equal(stalled.status,'BLOCKED',stalled.error);
 assert.equal(stalled.verificationId,'');
 assert.equal(stalled.artifactExists,false);
 assert.equal(stalled.recoveryDecisions.length,2);
});

test('executor browser handoff seals the candidate for independent verification and final coverage',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--browser-handoff'],{encoding:'utf8',timeout:10000});
 assert.equal(run.status,0,run.stderr);
 const cases=JSON.parse(run.stdout);
 const row=cases['auto-browser-handoff'];
 assert.equal(row.status,'SUCCESS',row.error);
 assert.equal(row.stopConfirmed,true);
 assert.equal(row.roles.filter((role:string)=>role==='executor').length,1);
 const handoff=JSON.parse(row.history[0].result.executorResponse);
 assert.equal(handoff.reason,'BROWSER_ENVIRONMENT_UNAVAILABLE');
 assert.equal(handoff.nativeStatus,'CANCELLED');
 assert.equal(handoff.managedBrowserPending,true);
 assert.equal(row.roles.includes('verifier'),true);
 assert.equal(row.roles.includes('coverage'),true);
 assert.equal(row.artifactExists,true);
 const unconfirmed=cases['auto-browser-handoff-unconfirmed'];
 assert.equal(unconfirmed.status,'STOP_UNCONFIRMED');
 assert.equal(unconfirmed.stopConfirmed,false);
 assert.equal(unconfirmed.roles.includes('verifier'),false);
 assert.equal(unconfirmed.artifactExists,false);
});

test('first stopped role failure waits for the live Supervisor before retry, subdivision or redelegation',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--role-supervision'],{encoding:'utf8',timeout:30000});
 assert.equal(run.status,0,run.stderr);
 const results=JSON.parse(run.stdout);
 const resumed=results['role-review-resume'];
 assert.equal(resumed.pendingBeforeResume.status,'BLOCKED');
 assert.match(resumed.pendingBeforeResume.error,/Supervisor did not authorize/);
 assert.equal(resumed.pendingBeforeResume.roles.at(-1),'executor');
 assert.deepEqual(resumed.reviewEvents[1].rolesBeforeDecision,resumed.pendingBeforeResume.roles);
 assert.equal(resumed.reviewEvents[1].call,resumed.pendingBeforeResume.pending);
 assert.equal(resumed.recoveryDecisions[0]?.action,'replan',JSON.stringify({status:resumed.status,error:resumed.error,events:resumed.reviewEvents,roles:resumed.roles}));

 for(const role of ['executor','verifier','coverage']){
  const row=results['role-supervision-'+role];
  assert.equal(row.reviewEvents.length,1);
  const review=row.reviewEvents[0];
  assert.equal(review.role,role);
  assert.equal(review.rolesBeforeDecision.at(-1),role);
  assert.equal(review.rolesBeforeDecision.filter((value:string)=>value===role).length,1);
  assert.equal(row.recoveryDecisions[0]?.action,review.action,JSON.stringify({role,status:row.status,error:row.error,events:row.reviewEvents,roles:row.roles}));
  assert.ok(row.recoveryDecisions[0].evidence);
  if(role==='coverage'){
   assert.match(review.proposal,/retry 1 of 2/);
   assert.equal(review.action,'continue');assert.equal(row.roles[review.rolesBeforeDecision.length],role);
   assert.equal(row.status,'SUCCESS',row.error);
  }else{
   assert.equal(review.action,'replan');assert.equal(row.roles[review.rolesBeforeDecision.length],'controller');
   assert.equal(row.roles.filter((r:string)=>r===role).length,1);
   assert.equal(row.artifactExists,false);
  }
 }
});

test('a controller reads a sealed candidate observation before any verifier and still needs full verification',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--observe-probe'],{
  encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const row=JSON.parse(run.stdout)['scope-probe-observe'],probe=row.probe;
 assert.equal(row.status,'SUCCESS',row.error);
 const observed=row.history.filter((h:any)=>h.decision.kind==='observe').map((h:any)=>h.result);
 assert.equal(observed.length,2);
 for(const o of observed){
  assert.equal(o.purpose,'OBSERVATION');
  assert.equal(o.state,'OBSERVED');
  assert.deepEqual(o.requirementIds,['R1']);
  assert.equal(o.candidateId,row.candidateId);
  assert.equal(o.contractDigest,row.contractDigest);
  assert.equal(o.facts.path,'app.mjs');
  assert.match(o.facts.text,/console\.log/);
  assert.ok(!o.verificationId&&!o.status);
 }
 assert.equal(observed[0].observationId,observed[1].observationId);
 assert.equal(probe.candidateReports.length,1);
 assert.equal(probe.candidateReports[0].rawRef,observed[0].rawRef);
 const before=probe.observationViews.find((v:any)=>v.kind==='finalize');
 assert.deepEqual([before.verifiers,before.formalReports,before.hasExactRef,before.hasObservationDir],[0,0,true,false]);
 assert.equal(before.report.rawRef,observed[0].rawRef);
 assert.match(before.report.factsExcerpt,/console\.log/);
 assert.deepEqual(probe.observationViews.find((v:any)=>v.kind==='verifier'),{kind:'verifier',hasExactRef:true,promptIncludesRef:true});
 assert.ok(row.history.find((h:any)=>h.decision.kind==='finalize')?.result.rejected?.length);
 assert.deepEqual(row.planningCalls,[['R1','R2']]);
 assert.deepEqual(probe.commands,['--first','--second']);
 assert.deepEqual(probe.formal[0].observations.filter((o:any)=>o.required).map((o:any)=>[o.check,o.stdout]),
  [['check-R1','2\n'],['check-R2','3\n']]);
 assert.equal(row.verificationId,probe.formal[0].verificationId);
 assert.equal(row.artifactExists,true);
});

test('verifier receives actionable protocol feedback and returns a repeated failure to the Controller',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--verifier-protocol'],{encoding:'utf8',timeout:15000});
 assert.equal(run.status,0,run.stderr);
 const results=JSON.parse(run.stdout);
 const repaired=results['verifier-protocol-repair'];
 assert.equal(repaired.status,'SUCCESS',repaired.error);
 assert.equal(repaired.verifiers,2);
 assert.equal(repaired.reviewEvents.length,1);
 const repeated=results['verifier-protocol-repeat'];
 assert.equal(repeated.status,'STOPPED',repeated.error);
 assert.equal(repeated.verifiers,2);
 assert.equal(repeated.reviewEvents.length,2);
 assert.match(repeated.reviewEvents[1].proposal,/Return it to the Controller/);
 assert.match(repeated.history.find((h:any)=>h.decision.kind==='verify').result.error,/Browser evidence must be one argv string/);
});

test('a passing diagnostic covering the failed requirements triggers a fresh full verification',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--scope-probe','--diagnostic-recovery'],{encoding:'utf8',timeout:15000});
 assert.equal(run.status,0,run.stderr);
 const cases=JSON.parse(run.stdout);
 const result=cases['scope-probe-auto-recovery'];
 const verifications=result.history.filter((entry:any)=>entry.decision.kind==='verify');
 assert.deepEqual(verifications.map((entry:any)=>entry.result.status),['FAIL','DIAGNOSTIC_PASS','PASS']);
 const recovery=verifications[2];
 assert.equal(recovery.origin,'runtime-diagnostic-recovery');
 assert.equal(recovery.decision.authorization.diagnosticId,verifications[1].result.diagnosticId);
 assert.equal(recovery.decision.authorization.verificationId,verifications[0].result.verificationId);
 assert.equal(recovery.result.observations.length,2);
 assert.equal(result.roles.filter((role:string)=>role==='controller').length,4);
 assert.equal(result.artifactExists,false);
 const incomplete=cases['scope-probe-auto-recovery-incomplete'];
 assert.deepEqual(incomplete.history.filter((entry:any)=>entry.decision.kind==='verify').map((entry:any)=>entry.result.status),
  ['FAIL','DIAGNOSTIC_PASS']);
 assert.equal(incomplete.status,'STOPPED');
});
