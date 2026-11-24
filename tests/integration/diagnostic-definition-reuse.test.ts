import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('a formal verifier explicitly selects the original diagnostic check and reruns it alongside missing requirements',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--scope-probe','--sealed-definitions'],
  {encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const row=JSON.parse(run.stdout)['scope-probe-complete'];
 assert.equal(row.status,'SUCCESS',row.error);
 assert.deepEqual(row.planningCalls,[['R1'],['R1','R2']]);
 assert.deepEqual(row.probe.commands,['--first','--first','--second']);
 assert.ok(row.history.find((h:any)=>h.decision.kind==='finalize').result.rejected?.length);
 assert.ok(row.priorDefinitionSelection.same);
 assert.deepEqual(row.priorDefinitionSelection.unassessed,['R2']);
 assert.ok(row.priorDefinitionSelection.priorRequest);
 assert.match(row.priorDefinitionSelection.checkFile,/^prior-check-[a-f0-9]{64}\.json$/);
 assert.equal(row.probe.formal.length,1);
 assert.ok(row.artifactExists);
});

test('a new executed definition reopens the original full timeout once; repeating it preserves the Supervisor hold',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',fixture,'--scope-probe','--definition-recovery'],
  {encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const row=JSON.parse(run.stdout)['scope-probe-definition-recovery'];
 const decisions=row.history.filter((h:any)=>h.decision.kind==='verify');
 assert.equal(decisions.length,5,JSON.stringify(row.history));
 assert.deepEqual(decisions.map((h:any)=>h.result.status),['ERROR','DIAGNOSTIC_PASS','ERROR','DIAGNOSTIC_PASS','ERROR']);
 assert.deepEqual(row.planningCalls.filter((ids:string[])=>ids.length===2),[['R1','R2'],['R1','R2']]);
 assert.deepEqual(row.probe.commands,['--first','--first']);
 assert.equal(row.definitionStops.length,2);
 const [oldStop,newStop]=row.definitionStops;
 assert.equal(oldStop.recovery,'replan');
 assert.equal(newStop.recovery,'replan');
 assert.equal(newStop.scope.base,oldStop.key);
 assert.equal(newStop.scope.ids.length,1);
 assert.notEqual(newStop.key,oldStop.key);
 assert.equal(decisions[2].result.error,decisions[4].result.error);
 assert.equal(row.artifactExists,false);
});
