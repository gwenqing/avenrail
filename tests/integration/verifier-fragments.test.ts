import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {collectRoleDraft,prepareRoleCall,readRoleOutput,type RolePreparation} from '../../src/agents/role-runner.js';
import {defaultRoleSeconds} from '../../src/agents/role-limits.js';
import {acceptancePlanSchema,bindPlanSchema,mergeContract,validatePlan} from '../../src/acceptance/acceptance.js';
import {readPlanArtifact} from '../../src/acceptance/plan-artifact.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';
import {planSchema} from '../../src/verification/verification-tools.js';

test('an interrupted Verifier can review partial checks and seal them in the manifest order',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-verifier-fragments-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');
 await fs.mkdir(project);
 await fs.writeFile(path.join(project,'label.cjs'),'module.exports = value => value.trim() || "unknown";\n');
 const original='Trim surrounding spaces. Return unknown for empty input.';
 const contract=mergeContract(undefined,[
  {id:'trim',text:'Trim surrounding spaces',sourceQuote:'Trim surrounding spaces',evidenceKind:'behavior'},
  {id:'empty',text:'Return unknown for empty input',sourceQuote:'Return unknown for empty input',evidenceKind:'behavior'}
 ],original);
 const schema=bindPlanSchema(acceptancePlanSchema(planSchema),contract);
 schema.description='Fixture schema for both label checks';
 const prepare=(index:number,priorPlanFragments?:RolePreparation['priorPlanFragments'],fragmentScope='label-scope')=>prepareRoleCall({
  root,work:root,project,index,role:'verifier',prompt:original,sandbox:'read-only',planSchema:schema,fragmentScope,priorPlanFragments,
  roleSeconds:defaultRoleSeconds,deadline:Infinity,signal:new AbortController().signal,metrics:createRuntimeMetrics(undefined)
 });
 const initial=await prepare(1);
 assert.match(initial.request.prompt,/checkFile/);
 assert.ok(!initial.request.prompt.includes(schema.description),'The full schema should be available on demand');
 const schemaRef=path.join(initial.dir,'plan-schema.json');
 assert.ok(initial.request.prompt.includes(schemaRef));
 assert.deepEqual(JSON.parse(await fs.readFile(schemaRef,'utf8')),schema);

 const [trimRule,emptyRule]=contract.requirements;
 const check=(rule:typeof trimRule,expectedStdout:string,program:string|{sourceFile:string})=>({
  id:'check-'+rule.id,requirement:rule.text,requirementIds:[rule.id],evidenceKind:rule.evidenceKind,
  assertion:{subject:'label.cjs',exercise:rule.text,expected:expectedStdout},required:true,
  method:'command',sourceRefs:['label.cjs'],sourceQuote:rule.sourceQuote,argv:[process.execPath,'-e',program],
  expectedExit:0,expectedStdout,timeoutMs:5000,service:null,steps:[]
 });
 const trimSource="console.log(require('./label.cjs')('  row  '));\n";
 const emptySource="console.log(require('./label.cjs')(''));\n";
 const trimCheck=check(trimRule,'row',trimSource),emptyCheck=check(emptyRule,'unknown',emptySource);
 await fs.writeFile(path.join(initial.scratch,'check-rule.js'),trimSource);
 await fs.writeFile(path.join(initial.scratch,'item-first.json'),JSON.stringify(check(trimRule,'row',{sourceFile:'check-rule.js'})));
 await fs.writeFile(path.join(initial.scratch,'check-empty.js'),emptySource);
 await fs.writeFile(path.join(initial.scratch,'item-second.json'),'{"id":"unfinished",');

 const candidateId='label-candidate';
 const stopped:{status:string;stopConfirmed:boolean;planDraft?:unknown;planFragments?:RolePreparation['priorPlanFragments']}=
  {status:'DEADLINE',stopConfirmed:true};
 await collectRoleDraft(initial,stopped,candidateId);
 assert.equal(stopped.planDraft,undefined);
 assert.ok(stopped.planFragments);
 assert.equal(stopped.planFragments.candidateId,candidateId);
 assert.equal(stopped.planFragments.status,'UNACCEPTED_FRAGMENTS');
 const fragments=JSON.parse(await fs.readFile(stopped.planFragments.path,'utf8'));
 assert.deepEqual(fragments.checks,[trimCheck]);
 assert.deepEqual(fragments.sources,{'check-empty.js':emptySource});
 const confirmation={planFile:'plan.json'};
 await assert.rejects(readPlanArtifact(initial.scratch,confirmation));
 await assert.rejects(fs.access(path.join(initial.dir,'plan-artifact.json')));

 const resumed=await prepare(2,stopped.planFragments);
 const restoredItem='item-recovered-1.json';
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(resumed.scratch,restoredItem),'utf8')),trimCheck);
 assert.equal(await fs.readFile(path.join(resumed.scratch,'check-empty.js'),'utf8'),emptySource);
 await fs.writeFile(path.join(resumed.scratch,'item-second.json'),JSON.stringify(check(emptyRule,'unknown',{sourceFile:'check-empty.js'})));
 const header={contractDigest:contract.digest,coverage:'Both input classes'};
 const manifest=(names:string[])=>JSON.stringify({...header,checks:names.map(checkFile=>({checkFile}))});
 const files=['item-second.json',restoredItem];
 const manifestPath=path.join(resumed.scratch,'plan.json');
 await fs.writeFile(manifestPath,manifest(files));
 const result=JSON.parse(await readRoleOutput(resumed,JSON.stringify(confirmation)));

 const legacy=path.join(root,'legacy');
 await fs.mkdir(legacy);
 await fs.writeFile(path.join(legacy,'plan.json'),JSON.stringify({...header,checks:[emptyCheck,trimCheck]}));
 const inline=JSON.parse(await readPlanArtifact(legacy,confirmation));
 assert.deepEqual(result,inline);
 assert.equal(validatePlan(result,contract,original),validatePlan(inline,contract,original));
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(resumed.dir,'plan-artifact.json'),'utf8')),inline);
 await fs.writeFile(manifestPath,manifest([...files].reverse()));
 const swapped=JSON.parse(await readPlanArtifact(resumed.scratch,confirmation));
 assert.deepEqual(swapped.checks,[trimCheck,emptyCheck]);
 assert.notEqual(validatePlan(swapped,contract,original),validatePlan(result,contract,original));

 const changedScope=await prepare(3,stopped.planFragments,'another-scope');
 assert.deepEqual(await fs.readdir(changedScope.scratch),[]);
});
