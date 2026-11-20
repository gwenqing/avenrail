import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {planPreflight,reviewPlanWarnings} from '../../src/acceptance/plan-preflight.js';
import {failureDiagnosis} from '../../src/orchestration/failure-diagnosis.js';
import {mergeContract,validatePlan,bindObservation} from '../../src/acceptance/acceptance.js';
import {auditOriginalScope,currentScopeAudit,validateScopeAudit,requirementProgress} from '../../src/acceptance/scope-audit.js';
import {buildBatchedPlan} from '../../src/acceptance/plan-batches.js';
import {rejectedCoveragePlans} from '../../src/acceptance/coverage.js';
import {browserAddressFailure} from '../../src/verification/verification-tools.js';
import {executeVerification} from '../../src/verification/verification.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';
const original='Require authentication. Return documents. Keep audit history.';
const requirement={id:'auth',text:'Require authentication.',sourceQuote:'Require authentication.',evidenceKind:'behavior' as const};
const contract=mergeContract(undefined,[requirement],original);
const step=(action:string,expected:any={},selector='/documents',value='')=>({action,selector,value,expected:JSON.stringify(expected)});
const session=(name:string)=>step('session',{},'',name);
const check=(steps:any[])=>({id:'auth-check',method:'http',required:true,requirementIds:['auth'],evidenceKind:'behavior',sourceRefs:['server.ts'],sourceQuote:requirement.sourceQuote,timeoutMs:1000,assertion:{subject:'documents',exercise:'anonymous GET',expected:'access denied'},service:{argv:['node','server.js']},steps});
const plan=(steps:any[])=>({contractDigest:contract.digest,coverage:'Authentication',checks:[check(steps)]});

test('preflight rejects forward and cross-check captures before execution; restart retains capture scope',()=>{
 assert.throws(()=>validatePlan(plan([step('POST',{status:200,capture:'login',requestHeaders:{'X-CSRF-Token':'{{login.csrf}}'}})]),contract,original),/UNDEFINED_CAPTURE/);
 const first=check([step('GET',{status:200,capture:'login'})]);
 const second={...check([step('GET',{status:200,requestHeaders:{'X-CSRF-Token':'{{login.csrf}}'}})]),id:'second'};
 assert.ok(planPreflight({checks:[first,second]}).some(i=>i.code==='UNDEFINED_CAPTURE'));
 assert.deepEqual(planPreflight(plan([step('GET',{status:200,capture:'login'}),step('restart'),step('GET',{status:200,requestHeaders:{'X-CSRF-Token':'{{login.csrf}}'}})])),[]);
});
test('CSRF provenance catches wrong session but allows explicit rejection tests',()=>{
 const steps=[session('writer'),step('GET',{status:200,capture:'login'}),session('reviewer')];
 assert.ok(planPreflight(plan([...steps,step('POST',{status:400,requestHeaders:{'X-CSRF-Token':'{{login.csrf}}'}})])).some(i=>i.code==='CROSS_SESSION_CREDENTIAL'));
 assert.deepEqual(planPreflight(plan([...steps,step('POST',{status:403,requestHeaders:{'X-CSRF-Token':'{{login.csrf}}'}})])),[]);
});
test('response semantics reject impossible body assertions but preserve custom error envelopes for review',async()=>{
 assert.ok(planPreflight(plan([step('GET',{status:204,json:{result:true}})])).some(i=>i.code==='BODYLESS_RESPONSE'));
 const suspicious=plan([step('GET',{status:401,json:{document:{text:'private'}}})]);
 await assert.rejects(reviewPlanWarnings(suspicious,original,async()=>JSON.stringify({issues:[{check:'auth-check',step:1,reason:'Denied response should not disclose protected document',sourceQuote:'Require authentication.'}]})),/CHECKER_PLAN_INVALID/);
 const custom=plan([step('GET',{status:401,json:{authentication_required:true}})]);
 await reviewPlanWarnings(custom,original,async()=>JSON.stringify({issues:[]}));
 await assert.rejects(reviewPlanWarnings(custom,original,async()=>JSON.stringify({issues:[{check:'invented',step:1,reason:'bad',sourceQuote:'Require authentication.'}]})),/Unbound/);
});
test('invalid cached plans are diagnosed and regenerated before execution',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-preflight-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 let calls=0;
 const input={root,candidateId:'candidate',environment:'env',contract,original,failedCheckIds:[],generate:async()=>{calls++;return plan([step('GET',{status:401})]);}};
 await buildBatchedPlan(input);
 const [dir]=await fs.readdir(path.join(root,'plan-batches'));
 const file=path.join(root,'plan-batches',dir,'0.json');
 await fs.writeFile(file,JSON.stringify(plan([step('GET',{status:200,requestHeaders:{'X-CSRF-Token':'{{missing.token}}'}})])));
 const repaired=await buildBatchedPlan({...input,generate:async(_c:any,feedback:string)=>{assert.match(feedback,/UNDEFINED_CAPTURE/);return input.generate();}});
 assert.equal(calls,2);assert.deepEqual(planPreflight(repaired),[]);
});
test('failure routing never claims checker errors, blocked work or assertion mismatches are confirmed product defects',()=>{
 for(const [o,category] of [
  [{status:'ERROR',error:'Unknown capture: session.key'},'CHECKER_INVALID'],
  [{status:'ERROR',error:'locator strict mode violation'},'CHECKER_INVALID'],
  [{status:'FAIL',failureKind:'PREPARATION_FAILED'},'PREPARATION_FAILED'],
  [{status:'BLOCKED',blockedBy:['setup']},'DEPENDENCY_BLOCKED'],
  [{status:'INCONCLUSIVE'},'EVIDENCE_INSUFFICIENT'],
  [{status:'FAIL',failureKind:'ASSERTION_FAILED'},'ASSERTION_MISMATCH'],
 ] as const){const before=structuredClone(o);assert.equal(failureDiagnosis(o)?.category,category);assert.deepEqual(o,before);assert.equal(failureDiagnosis(o)?.acceptanceEffect,'NONE');}
 const bound=bindObservation({status:'FAIL',failureKind:'ASSERTION_FAILED'},check([]),contract,'plan','candidate','verification');
 assert.equal(bound.status,'FAIL');assert.equal(bound.diagnosis?.category,'ASSERTION_MISMATCH');
});
test('early scope audit is source-bound, cannot erase scope and expires on contract change',async()=>{
 const deliverable={id:'product',kind:'implementation',description:'Authentication',sourceQuote:'Require authentication.',requirementIds:['auth']};
 const complete={reviewedRequirementIds:['auth'],missing:[],limitations:[],deliverables:[deliverable]};
 const audit=await auditOriginalScope(contract,original,async prompt=>{assert.match(prompt,/BEFORE implementation/);return JSON.stringify(complete);});
 const state={scopeAudit:audit,acceptanceContract:contract,originalRequest:original};assert.equal(currentScopeAudit(state)?.accepted,true);
 const missing={id:'history',text:'Keep audit history.',sourceQuote:'Keep audit history.',evidenceKind:'behavior' as const};
 const incomplete=validateScopeAudit({...complete,complete:false,missing:[missing],deliverables:[{...deliverable,requirementIds:['auth','history']}]},contract,original);assert.equal(incomplete.accepted,false);
 assert.equal(validateScopeAudit({...complete,complete:true,missing:[missing],deliverables:[{...deliverable,requirementIds:['auth','history']}]},contract,original).accepted,false);
 assert.throws(()=>validateScopeAudit({...complete,reviewedRequirementIds:[]},contract,original),/every registered/);
 assert.throws(()=>validateScopeAudit({...complete,complete:false,missing:[{...missing,sourceQuote:'Invented requirement'}]},contract,original),/Unmatched/);
 assert.equal(currentScopeAudit({...state,acceptanceContract:mergeContract(contract,[missing],original)}),null);
});
test('requirement progress exposes missing and blocked evidence, never authorizes delivery or reuses stale evidence',()=>{
 const c=mergeContract(contract,[{id:'history',text:'Keep audit history.',sourceQuote:'Keep audit history.',evidenceKind:'behavior'}],original);
 const o=bindObservation({status:'PASS'},check([]),c,'plan','candidate','verification');
 const report={candidateId:'candidate',contractDigest:c.digest,planDigest:'plan',verificationId:'verification',observations:[o]};
 const progress=requirementProgress(c,report,'candidate')!;
 assert.equal(progress.deliveryApproved,false);assert.deepEqual(progress.requirements.map(r=>r.status),['CHECKS_PASSED','UNVERIFIED']);
 assert.deepEqual(requirementProgress(c,report,'changed')!.requirements.map(r=>r.status),['UNVERIFIED','UNVERIFIED']);
 assert.equal(requirementProgress(c,{...report,observations:[{...o,status:'BLOCKED'}]},'candidate')!.requirements[0].status,'BLOCKED');
});

test('invalid plan is rejected by the real verification entry point before any command or service executes',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-no-effects-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');await fs.mkdir(project);
 let generated=0,executed=0;
 await assert.rejects(executeVerification({
  state:{candidateId:'candidate',acceptanceContract:contract,revision:0,deadline:Date.now()+10000,inputManifest:null,trustedVerificationEvidence:[],planRecords:[],planEnvironment:'test'},
  root,work:root,project,productRoot:root,prompt:original,d:{request:'Verify'},before:{},prepared:{platformObservations:[]},
  model:async()=>{generated++;return JSON.stringify(plan([step('GET',{status:200,requestHeaders:{'X-CSRF-Token':'{{undefined.token}}'}})]));},
  command:async()=>{executed++;throw Error('Must not execute');},verificationContext:()=>({}),lastModelWork:()=>root,knownRawRefs:()=>[],
  signal:new AbortController().signal,onStop:()=>{},isStopped:()=>true,metrics:createRuntimeMetrics(undefined),
 }),/UNDEFINED_CAPTURE/);
 assert.equal(generated,2);assert.equal(executed,0);
 await assert.rejects(fs.access(path.join(root,'verifications')),{code:'ENOENT'});
});

test('a bound evidence gap survives a new verification ID and forces planning past the cache',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-coverage-gap-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const record={candidateId:'candidate',verificationId:'v1',contractDigest:contract.digest,planDigest:validatePlan({...plan([step('GET',{status:401})]),reuseGuards:[]},contract,original),environment:'env',fileDigest:'file',guardFiles:{},reusable:false,reuseBlockers:[],explicitGuards:[],sourcePaths:[]};
 const state={candidateId:'candidate',planEnvironment:'env',acceptanceContract:contract,planRecords:[record,{...record,verificationId:'v2'}]};
 const dir=path.join(root,'verifications','v1');
 await fs.mkdir(dir,{recursive:true});
 const review={...record,accepted:false,review:{unverified:[{required:true,text:'Exercise anonymous access'}]}};
 const save=(value:unknown)=>fs.writeFile(path.join(dir,'coverage.json'),JSON.stringify(value));
 await save(review);
 const gaps=await rejectedCoveragePlans(root,state);
 assert.deepEqual(gaps.get(record.planDigest),['Exercise anonymous access']);
 const input={root,candidateId:'candidate',environment:'env',contract,original,failedCheckIds:[],generate:async()=>plan([step('GET',{status:401})])};
 await buildBatchedPlan(input);
 const rejectedPlanDigests=[...gaps.keys()];
 await assert.rejects(buildBatchedPlan({...input,rejectedPlanDigests}),/repeat a plan rejected/);
 const updated=await buildBatchedPlan({...input,rejectedPlanDigests,generate:async()=>plan([step('POST',{status:403})])});
 assert.equal(updated.checks[0].steps[0].action,'POST');
 await save({...review,planDigest:'unbound'});
 assert.equal((await rejectedCoveragePlans(root,state)).size,0);
 await save({...review,review:{unverified:[{required:false,text:'optional'}]}});
 assert.equal((await rejectedCoveragePlans(root,state)).size,0);
});

test('browser navigation uses the assigned service origin and planning feedback follows the candidate',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-browser-context-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const browserPlan=(value:string,action='goto')=>({...plan([]),checks:[{...check([]),method:'browser',steps:[{
  action,selector:'',value,expected:action==='assertURL'?value:'',
 }]}]});
 const origin='http://127.0.0.1:51983';
 for(const address of ['http://127.0.0.1:{PORT}/','http://127.0.0.1:4173/','file:index.html','//example.org/']){
  for(const action of ['goto','assertURL']){
   const failure=browserAddressFailure(origin,browserPlan(address,action).checks[0].steps);
   assert.equal(failure?.argument,address);
   assert.equal(failure?.serviceOrigin,origin);
  }
 }
 for(const address of ['', '/', origin+'/custom-entry','/docs/view?mode=1#play']){
  for(const action of ['goto','assertURL'])assert.equal(browserAddressFailure(origin,browserPlan(address,action).checks[0].steps),undefined);
 }
 const input={root,candidateId:'candidate',environment:'env',contract,original,failedCheckIds:[],generate:async()=>({...plan([]),contractDigest:'wrong'})};
 await assert.rejects(buildBatchedPlan(input),/acceptance contract/);
 await buildBatchedPlan({...input,candidateId:'other',generate:async(_,feedback)=>{assert.equal(feedback,'');return browserPlan('/');}});
 await buildBatchedPlan({...input,generate:async(_,feedback)=>{assert.match(feedback,/acceptance contract/);return browserPlan('/');}});
});
