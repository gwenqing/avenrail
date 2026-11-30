import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {collectRoleDraft,prepareRoleCall,readRoleOutput,type RolePreparation} from '../../src/agents/role-runner.js';
import {defaultRoleSeconds} from '../../src/agents/role-limits.js';
import {acceptancePlanSchema,bindPlanSchema,mergeContract} from '../../src/acceptance/acceptance.js';
import {readPlanArtifact} from '../../src/acceptance/plan-artifact.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';
import {planSchema} from '../../src/verification/verification-tools.js';
import {verifierFragmentScope} from '../../src/agents/role-runner.js';
import {verificationIntentDigest} from '../../src/verification/verification.js';
import {digest,fileManifest} from '../../src/workspace/project.js';

test('restored checks require fresh verifier confirmation and intact scoped dependencies',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-review-draft-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');
 await fs.mkdir(project);
 await fs.writeFile(path.join(project,'label.cjs'),'module.exports=value=>value.trim()||"unknown";\n');
 const original='Trim surrounding spaces. Return unknown for empty input.';
 const contract=mergeContract(undefined,[
  {id:'trim',text:'Trim surrounding spaces',sourceQuote:'Trim surrounding spaces',evidenceKind:'behavior'},
  {id:'empty',text:'Return unknown for empty input',sourceQuote:'Return unknown for empty input',evidenceKind:'behavior'}
 ],original);
 const environment='test-environment',candidateId=digest(JSON.stringify(await fileManifest(project)));
 const intent=verificationIntentDigest({request:'Check both labels',expectedObservation:'Trimmed and fallback text'})!;
 const fragmentScope=verifierFragmentScope(candidateId,contract.digest,environment,intent);
 assert.equal(verifierFragmentScope(candidateId,contract.digest,environment),digest(JSON.stringify([candidateId,contract.digest,environment])));
 let attempt=0;
 const prepare=(priorPlanFragments?:RolePreparation['priorPlanFragments'],requirements=contract.requirements,boundIntent=intent)=>prepareRoleCall({
  root,work:root,project,index:++attempt,role:'verifier',prompt:original,sandbox:'read-only',priorPlanFragments,fragmentScope,
  draftBinding:{original,contract,candidateId,environment,intentDigest:boundIntent},planSchema:bindPlanSchema(acceptancePlanSchema(planSchema),{...contract,requirements}),
  roleSeconds:defaultRoleSeconds,deadline:Infinity,signal:new AbortController().signal,metrics:createRuntimeMetrics(undefined)
 });
 const checks=contract.requirements.map((r,i)=>({
  id:r.id,requirement:r.text,requirementIds:[r.id],evidenceKind:r.evidenceKind,required:true,method:'command',
  sourceRefs:['project/label.cjs:1'],sourceQuote:r.sourceQuote,assertion:{subject:'label.cjs',exercise:r.text,expected:i?'unknown':'row'},
  argv:[process.execPath,'-e',"console.log(require('./label.cjs')("+JSON.stringify(i?'':'  row  ')+"));"],
  expectedExit:0,expectedStdout:i?'unknown':'row',timeoutMs:1000,...(i?{dependsOn:['trim']}:{})
 }));
 const [trim,empty]=checks;
 async function archive(items:unknown[],header?:object){
  const p=await prepare();
  if(header)await fs.writeFile(path.join(p.scratch,'plan.json'),JSON.stringify({...header,checks:items}));
  else for(const [i,item] of items.entries())await fs.writeFile(path.join(p.scratch,'item-'+i+'.json'),JSON.stringify(item));
  const r:any={status:'DEADLINE',stopConfirmed:true};
  await collectRoleDraft(p,r,candidateId);
  return (r.planDraft??r.planFragments) as NonNullable<RolePreparation['priorPlanFragments']>;
 }
 const fragments=await archive([empty,trim]);
 const mismatch=await prepare(fragments,contract.requirements,verificationIntentDigest({request:'Check both labels',expectedObservation:'Different observed value'})!);
 await assert.rejects(fs.access(path.join(mismatch.scratch,'plan.json')),{code:'ENOENT'});
 const ready=await prepare(fragments);
 const confirmation={planFile:'plan.json'};
 const checkDraft=()=>spawnSync(process.execPath,['./draft-check.mjs'],{cwd:ready.scratch,encoding:'utf8'});
 const checkItem=path.join(ready.scratch,'item-recovered-1.json'),originalItem=await fs.readFile(checkItem,'utf8');
 await fs.writeFile(checkItem,'{');
 const invalid=checkDraft();
 assert.equal(invalid.status,1);assert.match(invalid.stderr,/item-recovered-1.json/);
 await fs.writeFile(checkItem,originalItem);
 const valid=checkDraft();assert.equal(valid.status,0,valid.stderr);
 const expanded=JSON.parse(await readPlanArtifact(ready.scratch,confirmation));
 assert.deepEqual(expanded.checks,checks);
 assert.deepEqual(expanded.reuseGuards,['label.cjs']);
 assert.match(ready.request.prompt,/independently review/i);
 const stopped:any={status:'DEADLINE',stopConfirmed:true};
 await collectRoleDraft(ready,stopped,candidateId);
 assert.equal(stopped.planDraft,undefined);
 assert.ok(stopped.planFragments);
 await assert.rejects(fs.access(path.join(ready.dir,'plan-artifact.json')),{code:'ENOENT'});

 const confirmed=await prepare(stopped.planFragments);
 await assert.rejects(readRoleOutput(confirmed,'{}'));
 await assert.rejects(fs.access(path.join(confirmed.dir,'plan-artifact.json')),{code:'ENOENT'});
 assert.deepEqual(JSON.parse(await readRoleOutput(confirmed,JSON.stringify(confirmation))),expanded);

 // A real timeout can leave a valid independent check and an unbound dependent.
 // Keep any recoverable files for editing without proposing an apparently complete manifest.
 for(const items of [[trim],[{...trim,dependsOn:['empty']},empty],[trim,{...empty,dependsOn:['unwritten']}],
     [trim,{...empty,sourceRefs:['removed.cjs']}],[trim,{...empty,requirementIds:['unknown']}]]) {
  const p=await prepare(await archive(items));
  await fs.access(path.join(p.scratch,'item-recovered-1.json'));
  await assert.rejects(fs.access(path.join(p.scratch,'plan.json')),{code:'ENOENT'});
 }
 // A program can cite real source files yet depend on the preceding scratch.
 const oldCommand={...empty,argv:[process.execPath,'-e','process.stdout.write(require("fs").readFileSync(process.argv[1]))',path.join(root,'model-scratch','1','result.txt')]};
 const stale=await prepare(await archive([trim,oldCommand]));
 await fs.access(path.join(stale.scratch,'item-recovered-2.json'));
 await assert.rejects(fs.access(path.join(stale.scratch,'plan.json')),{code:'ENOENT'});
 const split=await prepare(fragments,[contract.requirements[0]]);
 await assert.rejects(fs.access(path.join(split.scratch,'plan.json')),{code:'ENOENT'});

 const full=await archive(checks,{contractDigest:contract.digest,coverage:'Both behavior classes',reuseGuards:['label.cjs']});
 const fullRetry=await prepare(full);
 assert.deepEqual(JSON.parse(await readPlanArtifact(fullRetry.scratch,confirmation)).reuseGuards,['label.cjs']);
 const missingGuard=await archive(checks,{contractDigest:contract.digest,coverage:'Both behavior classes',reuseGuards:['deleted.cjs']});
 await assert.rejects(fs.access(path.join((await prepare(missingGuard)).scratch,'plan.json')),{code:'ENOENT'});
 await fs.appendFile(full.path,' ');
 await assert.rejects(fs.access(path.join((await prepare(full)).scratch,'plan.json')),{code:'ENOENT'});

 const existing=path.join(root,'model-scratch',String(attempt+1));
 await fs.mkdir(existing);
 await fs.writeFile(path.join(existing,'plan.json'),'model-owned');
 const collision=await prepare(fragments);
 assert.equal(await fs.readFile(path.join(collision.scratch,'plan.json'),'utf8'),'model-owned');
 assert.equal(collision.prefilledDigest,undefined);
 await fs.writeFile(path.join(project,'label.cjs'),'module.exports=()=>1;\n');
 const changed=await prepare(fragments);
 await assert.rejects(fs.access(path.join(changed.scratch,'plan.json')),{code:'ENOENT'});
});
