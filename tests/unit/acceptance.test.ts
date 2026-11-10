import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {mergeContract,validateContract,validatePlan,bindObservation,acceptancePlanSchema,type EvidenceKind} from '../../src/acceptance/acceptance.js';
import {coverageGate,finalizationBinding} from '../../src/acceptance/coverage.js';

function fixture(kind:EvidenceKind='behavior') {
 const original = kind==='semantic' ? '只做设计，说明接口与取舍，不写实现。' : '正确密码登录成功；错误密码拒绝。';
 const requirements = kind==='semantic'
  ? [{id:'design',text:'说明接口与取舍',sourceQuote:'只做设计，说明接口与取舍，不写实现。',evidenceKind:kind}]
  : [{id:'valid',text:'正确密码登录成功',sourceQuote:'正确密码登录成功',evidenceKind:kind},
     {id:'invalid',text:'错误密码拒绝',sourceQuote:'错误密码拒绝',evidenceKind:kind}];
 const contract = mergeContract(undefined,requirements,original);
 const checks = requirements.map(r=>({id:'check-'+r.id,requirement:r.text,requirementIds:[r.id],evidenceKind:kind,
  assertion:{subject:kind==='semantic'?'DESIGN.md':'login.mjs',exercise:kind==='semantic'?'Review interface decisions':r.id==='valid'?'Submit correct password':'Submit wrong password',expected:r.text},
  required:true,method:kind==='semantic'?'semantic':'command',sourceRefs:[kind==='semantic'?'DESIGN.md':'login.mjs'],sourceQuote:r.sourceQuote,
  argv:kind==='semantic'?[]:[process.execPath,'login.mjs',r.id],expectedExit:0,expectedStdout:r.id==='valid'?'allowed':'denied',timeoutMs:5000,service:null,steps:[]}));
 const plan = {contractDigest:contract.digest,coverage:'Original requirements',checks};
 const planDigest = validatePlan(plan,contract,original),candidateId='candidate-1',verificationId='verification-1';
 const report = {candidateId,verificationId,contractDigest:contract.digest,planDigest,status:'PASS',
  observations:checks.map(c=>bindObservation({status:'PASS'},c,contract,planDigest,candidateId,verificationId))};
 const review = {complete:true,unverified:[],conflicts:[],corrections:[] as any[],requirements:requirements.map(r=>({
  requirementId:r.id,text:r.text,sourceQuote:r.sourceQuote,method:kind==='semantic'?'semantic':'machine',checkIds:['check-'+r.id],
  evidencePaths:kind==='semantic'?['DESIGN.md']:[],verdict:'PASS',limitation:''}))};
 return {contract,plan,original,report,review,files:{'login.mjs':'source-hash','DESIGN.md':'design-hash'},priorReports:[] as any[]};
}
const rejects = (input:any,pattern?:RegExp) => {
 const result = coverageGate(input);
 assert.equal(result.accepted,false,JSON.stringify(result));
 if(pattern) assert.match(result.rejects.join('\n'),pattern);
};

test('registered behavior with actual bound passing checks can complete',()=>{
 assert.equal(coverageGate(fixture()).accepted,true);
});
test('design-only semantic review remains admissible without running software',()=>{
 assert.equal(coverageGate(fixture('semantic')).accepted,true);
});
test('file references and semantic PASS cannot certify registered behavior',()=>{
 const input=fixture();
 for(const row of input.review.requirements){row.method='semantic';row.evidencePaths=['login.mjs'];row.checkIds=[];}
 rejects(input,/evidence floor|passing checks/);
});
test('artifact-only check cannot be mapped to a behavioral requirement',()=>{
 const input=fixture();input.plan.checks[0].evidenceKind='artifact';
 assert.throws(()=>validatePlan(input.plan,input.contract,input.original),/does not satisfy/);
 rejects(input,/does not satisfy/);
});
test('semantic check cannot masquerade as behavioral evidence',()=>{
 const input=fixture();input.plan.checks[0].method='semantic';
 rejects(input,/kind\/method/);
});
test('complete=true does not hide an omitted registered requirement',()=>{
 const input=fixture();input.review.requirements.pop();rejects(input,/Missing registered requirement: invalid/);
});
test('missing, unknown and duplicate requirement IDs fail closed',()=>{
 for(const mode of ['missing','unknown','duplicate']){
  const input=fixture();
  if(mode==='missing')delete (input.review.requirements[0] as any).requirementId;
  if(mode==='unknown')input.review.requirements[0].requirementId='invented';
  if(mode==='duplicate')input.review.requirements.push(input.review.requirements[0]);
  rejects(input,/Unknown or duplicate/);
 }
});
test('a passing check for another requirement is not interchangeable',()=>{
 const input=fixture();input.review.requirements[1].checkIds=['check-valid'];rejects(input,/requirement-bound/);
});
test('optional checks cannot replace necessary evidence',()=>{
 const input=fixture();input.plan.checks[1].required=false;rejects(input,/evidence missing: invalid/);
});
test('failed actual check cannot be overwritten by report PASS or a correction',()=>{
 const input=fixture();input.report.observations[1].status='FAIL';
 input.review.corrections=[{verificationId:'old',checkId:'old-check',reason:'Wrong checker',sourceQuote:'错误密码拒绝'}];
 rejects(input,/Required check did not pass/);
});
test('semantic requirements need an executed scoped review, not just an existing file',()=>{
 const input=fixture('semantic');input.report.observations=[];rejects(input,/observation|did not pass/);
});
test('old reports without acceptance bindings are not grandfathered into success',()=>{
 const input=fixture();delete (input.report as any).contractDigest;rejects(input,/not bound/);
 rejects({...fixture(),contract:undefined},/contract/);
});
test('candidate, verification, contract and plan bindings are checked per observation',()=>{
 for(const key of ['candidateId','verificationId','contractDigest','planDigest']){
  const input=fixture();input.report.observations[0][key]='different';rejects(input,/Unbound or changed/);
 }
});
test('plan mutations after execution invalidate the stored digest',()=>{
 const input=fixture();input.plan.checks[0].argv=[process.execPath,'-e','console.log("allowed")'];rejects(input,/not bound/);
});
test('changing observation mappings or assertion details is rejected',()=>{
 for(const change of [
  (o:any)=>{o.requirementIds=['invalid'];},
  (o:any)=>{o.evidenceKind='artifact';},
  (o:any)=>{o.assertion.expected='Anything';},
  (o:any)=>{o.required=false;},
 ]){const input=fixture();change(input.report.observations[0]);rejects(input,/Unbound or changed/);}
});
test('duplicate observations cannot hide a preceding failure',()=>{
 const input=fixture();input.report.observations.unshift({...input.report.observations[0],status:'FAIL'});rejects(input,/Duplicate observation/);
});
test('runtime platform success is not product-behavior evidence',()=>{
 const input=fixture();input.report.observations[0].method='platform';rejects(input,/Unbound|did not pass/);
});
test('binding overwrites forged identity fields from a tool payload',()=>{
 const input=fixture(),c=input.plan.checks[0];
 const o=bindObservation({status:'PASS',candidateId:'forged',requirementIds:['invented'],method:'platform'},c,input.contract,input.report.planDigest,'actual','v');
 assert.equal(o.candidateId,'actual');assert.deepEqual(o.requirementIds,['valid']);assert.equal(o.method,'command');
});
test('omitting an ID in a task-view update preserves its obligation',()=>{
 const input=fixture();const next=mergeContract(input.contract,[input.contract.requirements[0]],input.original);
 assert.deepEqual(next,input.contract);
});
test('registered text, quotes and evidence floors cannot be rewritten after failure',()=>{
 const input=fixture();
 for(const change of [
  {evidenceKind:'semantic'}, {evidenceKind:'artifact'}, {text:'File exists'}, {sourceQuote:'正确密码登录成功'},
 ]) assert.throws(()=>mergeContract(input.contract,[{...input.contract.requirements[1],...change}],input.original),/rewrite or downgrade/);
});
test('synthetic original placeholder is rejected with actionable migration feedback',()=>{
 const input=fixture();
 assert.throws(()=>mergeContract(undefined,[{...input.contract.requirements[0],id:'original'}],input.original),/omit this placeholder.*new IDs/);
});
test('unsourced requirement feedback identifies the exact quote and requirement',()=>{
 const input=fixture();
 assert.throws(()=>mergeContract(undefined,[{...input.contract.requirements[0],sourceQuote:'Invented quote'}],input.original),/Unmatched sourceQuote.*valid.*Invented quote.*contiguous exact substring/);
});
test('new original requirements advance the contract and invalidate old evidence',()=>{
 const input=fixture();const next=mergeContract(input.contract,[{id:'additional',text:'Reject wrong password with no side effect',sourceQuote:'错误密码拒绝',evidenceKind:'behavior'}],input.original);
 assert.equal(next.version,2);assert.notEqual(next.digest,input.contract.digest);rejects({...input,contract:next},/another acceptance contract/);
});
test('contract is bound to original input and rejects tampering',()=>{
 const input=fixture();assert.throws(()=>validateContract(input.contract,'Another request'),/stale/);
 const changed=structuredClone(input.contract);changed.requirements[0].evidenceKind='semantic';assert.throws(()=>validateContract(changed,input.original),/digest mismatch/);
});
test('empty, malformed, unsourced and duplicate requirement registrations are rejected',()=>{
 const input=fixture(),r=input.contract.requirements[0];
 for(const updates of [[],null,[null],[r,r],[{...r,id:'original'}],[{...r,sourceQuote:'Invented'}],[{...r,evidenceKind:'unknown'}]]){
  assert.throws(()=>mergeContract(undefined,updates,input.original));
 }
});
test('malformed plans fail closed rather than treating absent fields as passing',()=>{
 for(const mutate of [
  (p:any)=>{p.checks[0].requirementIds=[];}, (p:any)=>{p.checks[0].required='true';},
  (p:any)=>{p.checks[0].assertion=null;}, (p:any)=>{p.checks[0].sourceQuote='invented';},
  (p:any)=>{p.checks.push(p.checks[0]);}, (p:any)=>{p.checks[0].timeoutMs=0;},
 ]) {const input=fixture();mutate(input.plan);rejects(input);}
});
test('semantic PASS still requires existing candidate evidence',()=>{
 const input=fixture('semantic');input.review.requirements[0].evidencePaths=['missing.md'];rejects(input,/lacks candidate evidence/);
});
test('unverified original scope and prior failed checks still block delivery',()=>{
 const input=fixture();input.priorReports=[{verificationId:'old',observations:[{check:'old',status:'FAIL'}]}];rejects(input,/conflicting observation/);
 const missing=fixture();(missing.review.unverified as any[]).push({text:'Original missing scope',sourceQuote:'错误密码拒绝',required:true});rejects(missing,/Incomplete/);
});
test('finalization preserves source, writer and contract protections',()=>{
 const input=fixture(),files={'app.js':'digest'};
 const state={originalRequest:input.original,acceptanceContract:input.contract,stopConfirmed:true,candidateId:input.report.candidateId,verificationId:input.report.verificationId,verification:input.report};
 const decision={candidateId:state.candidateId,verificationId:state.verificationId};
 assert.equal(finalizationBinding(state,decision,files,files).accepted,true);
 for(const changed of [{...state,acceptanceContract:undefined},{...state,stopConfirmed:false},{...state,verification:{...input.report,contractDigest:'old'}}]){
  assert.equal(finalizationBinding(changed,decision,files,files).accepted,false);
 }
 assert.equal(finalizationBinding(state,decision,{'app.js':'changed'},files).accepted,false);
});
test('plan schema extension preserves the original tool schema without mutating it',()=>{
 const base={required:['checks'],properties:{checks:{items:{required:['id'],properties:{id:{type:'string'}}}}}};
 const extended=acceptancePlanSchema(base);
 assert.deepEqual(base.required,['checks']);assert.ok(extended.required.includes('contractDigest'));
 assert.ok(extended.properties.checks.items.required.includes('requirementIds'));
});
test('actual good/bad login fixtures demonstrate a behavioral check distinguishes them',async()=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-acceptance-'));
 try{
  for(const broken of [false,true]){
   await fs.writeFile(path.join(dir,'login.mjs'),broken?"console.log('allowed');\n":"console.log(process.argv[2]==='valid'?'allowed':'denied');\n");
   const input=fixture();
   input.report.observations=input.plan.checks.map(c=>{
    const r=spawnSync(c.argv[0],c.argv.slice(1),{cwd:dir,encoding:'utf8',timeout:5000});
    const observation={status:!r.error&&r.status===c.expectedExit&&r.stdout.includes(c.expectedStdout)?'PASS':'FAIL',exit:{code:r.status},stdout:r.stdout,stderr:r.stderr};
    return bindObservation(observation,c,input.contract,input.report.planDigest,input.report.candidateId,input.report.verificationId);
   });
   // Even a dishonest aggregate PASS cannot override the actual failing observation.
   assert.equal(coverageGate(input).accepted,!broken);
  }
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('noncontiguous check quote reports the exact check and repair guidance without accepting it',()=>{
 const input=fixture();input.plan.checks[0].sourceQuote='正确密码登录成功错误密码拒绝';
 assert.throws(()=>validatePlan(input.plan,input.contract,input.original),/Unmatched check sourceQuote: check-valid.*正确密码登录成功错误密码拒绝.*contiguous exact substring/);
 input.plan.checks[0].sourceQuote='正确密码登录成功';
 assert.equal(validatePlan(input.plan,input.contract,input.original),input.report.planDigest);
});

test('invalid plan metadata identifies every malformed field and remains rejected',()=>{
 const input=fixture();const check=input.plan.checks[0];check.sourceRefs=[];check.timeoutMs=0;(check as any).assertion=null;
 assert.throws(()=>validatePlan(input.plan,input.contract,input.original),/check-valid; repair fields: sourceRefs.*timeoutMs.*assertion/);
 for(const refs of [[],[''],['login.mjs','login.mjs']]){const bad=fixture();bad.plan.checks[0].sourceRefs=refs;assert.throws(()=>validatePlan(bad.plan,bad.contract,bad.original),/sourceRefs/);}
});
