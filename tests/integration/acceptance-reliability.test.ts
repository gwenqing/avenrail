import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {planPreflight,reviewPlanWarnings} from '../../src/acceptance/plan-preflight.js';
import {formalVerificationAfterDiagnostic} from '../../src/orchestration/recovery.js';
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

test('browser drafts reject misplaced pixel conditions before execution and accept a matching capture',()=>{
 const capture={action:'capturePixels',selector:'#game',value:'before',expected:''};
 const condition=JSON.stringify({color:'#008800',minDeltaY:2});
 const assertion={...capture,action:'assertPixels',expected:condition};
 const draft=(last:any)=>({...plan([]),checks:[{...check([capture,last]),method:'browser',service:{file:'index.html'}}]});
 assert.throws(()=>validatePlan(draft({...assertion,value:condition,expected:''}),contract,original),/INVALID_BROWSER_STEP.*expected/);
 assert.throws(()=>validatePlan(draft({...assertion,value:'missing'}),contract,original),/Missing earlier capture/);
 assert.doesNotThrow(()=>validatePlan(draft(assertion),contract,original));
});

test('repair preserves other checks and merges only the requested replacement on the same candidate',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-repair-check-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const first=check([step('GET',{status:200})]);
 const failed={...first,id:'anonymous',dependsOn:[first.id],steps:[step('GET',{status:403})]};
 const input={root,candidateId:'candidate',environment:'env',contract,original,failedCheckIds:[] as string[]};
 await buildBatchedPlan({...input,generate:async()=>({...plan([]),checks:[first,failed]})});
 const replacement={...failed,steps:[step('GET',{status:401})]};
 const repaired=await buildBatchedPlan({...input,failedCheckIds:['anonymous'],generate:async(_,feedback)=>{
  assert.match(feedback,/Repair only these check IDs/);
  return {...plan([]),checks:[replacement]};
 }});
 assert.deepEqual(repaired.checks,[first,replacement]);
});

test('browser retry review distinguishes a repeated failing suffix from a new waypoint',async()=>{
 const keys=['ArrowRight','Space'].map(value=>({action:'keyDown',selector:'',value,expected:''}));
 const finish={action:'assertVisible',selector:'#finish',value:'',expected:''};
 const trace=[...keys,finish].map(s=>({...s,observed:'null'}));
 const previous=[{affectedRequirementIds:['auth'],browserFailureWindow:trace,error:'not visible',evidenceRef:'report.json'}];
 const make=(steps:any[])=>({...plan([]),checks:[{...check(steps),method:'browser'}]});
 let reviews=0;
 const review=async(prompt:string)=>{reviews++;assert.match(prompt,/REPEATED_BROWSER_FAILURE/);return '{"issues":[]}';};
 await reviewPlanWarnings(make([...keys,finish]),original,review,previous);
 await reviewPlanWarnings(make([...keys,{...finish,selector:'#waypoint'},finish]),original,review,previous);
 assert.equal(reviews,1);
});
test('a displacement measured across several inputs gets review, and a fresh baseline clears that warning',()=>{
 const capture={action:'capturePixels',value:'before',selector:'#game',expected:''};
 const delta={...capture,action:'assertPixels',expected:'{"color":"#abcdef","minDeltaY":2}'};
 const move={action:'keyDown',selector:'',value:'ArrowRight',expected:''};
 const jump={...move,action:'press',value:'Space'};
 const warnings=(steps:any[])=>planPreflight({checks:[{...check(steps),method:'browser'}]}).map(x=>x.code);
 assert.deepEqual(warnings([capture,move,jump,delta]),['MULTI_ACTION_PIXEL_DELTA']);
 assert.deepEqual(warnings([move,capture,jump,delta]),[]);
});

test('repair can insert a required browser observation for its former failing check in a multi-group plan',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-repair-prerequisite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const second={...requirement,id:'docs',text:'Return documents.',sourceQuote:'Return documents.'};
 const both=mergeContract(undefined,[requirement,second],original);
 const input={root,candidateId:'c',environment:'e',contract:both,original,failedCheckIds:[] as string[],groupSize:1};
 const make=(r:any)=>({...check([step('GET',{status:200})]),id:'check',requirementIds:[r.id],sourceQuote:r.sourceQuote});
 await buildBatchedPlan({...input,generate:async group=>({contractDigest:both.digest,coverage:'check',checks:[make(group.requirements[0])]})});
 const repair=make(requirement);
 const capture={...repair,id:'capture',method:'browser',service:{file:'index.html'},
  steps:[{action:'assertVisible',selector:'body',value:'',expected:''}]};
 const consumer={...repair,method:'command',argv:['node','oracle.cjs','{browserEvidence:capture}'],expectedExit:0,expectedStdout:'ok',dependsOn:['capture'],service:null,steps:[]};
 const generate=async()=>({contractDigest:both.digest,coverage:'repair',checks:[capture,consumer]});
 const fixed=await buildBatchedPlan({...input,failedCheckIds:['g0-check'],generate});
 assert.deepEqual(fixed.checks.map((c:any)=>c.id),['g0-capture','g0-check','g1-check']);
 assert.deepEqual(fixed.checks[1].dependsOn,['g0-capture']);
 assert.equal(fixed.checks[1].argv.at(-1),'{browserEvidence:g0-capture}');
 assert.deepEqual(fixed.checks[2],{...make(second),id:'g1-check'});
});

test('repair keeps a failed browser ID and accepts its new downstream oracle without accepting unrelated checks',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-downstream-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const input={root,candidateId:'fixed',contract,original,environment:'env',failedCheckIds:[] as string[]};
 const browser={...check([]),method:'browser',service:{file:'index.html'},steps:[{action:'assertVisible',selector:'#status',expected:'',value:''}]};
 const cmd={...browser,id:'verify-state',method:'command',argv:['node','oracle.js','{browserEvidence:auth-check}'],expectedExit:0,expectedStdout:'ok',steps:[],service:null,dependsOn:[browser.id]};
 const draft=(checks:any[])=>({...plan([]),checks});
 await buildBatchedPlan({...input,generate:async()=>draft([browser])});
 const failedCheckIds=[browser.id];
 await assert.rejects(buildBatchedPlan({...input,failedCheckIds,generate:async()=>draft([browser,{...cmd,argv:['node','other.js']}])}),/must produce or assert fresh/);
 const fixed=await buildBatchedPlan({...input,failedCheckIds,generate:async()=>draft([browser,cmd])});
 assert.deepEqual(fixed.checks.map((c:any)=>c.id),[browser.id,cmd.id]);
 assert.deepEqual(fixed.checks[1],cmd);
});

test('a bound diagnostic after a rejected first formal plan returns to full acceptance',()=>{
 const both=mergeContract(undefined,[requirement,{...requirement,id:'docs',text:'Return documents.',sourceQuote:'Return documents.'}],original);
 const binding={candidateId:'candidate',contractDigest:both.digest,environment:'env'};
 const rejection={decision:{kind:'verify'},result:{...binding,status:'ERROR',error:'Error: CHECKER_PLAN_INVALID: bad assertion'}};
 const receipt={...binding,purpose:'DIAGNOSTIC',diagnosticId:'probe',planDigest:'plan',requirementIds:['auth']};
 const diagnostic={...receipt,unchanged:true,status:'PASS',reportRef:'report.json',
  observations:[{...receipt,status:'PASS',required:true,evidenceKind:'behavior'}]};
 const state={candidateId:'candidate',acceptanceContract:both,planEnvironment:'env',revision:4,stopConfirmed:true,history:[rejection]};
 const fresh=formalVerificationAfterDiagnostic(state,diagnostic);
 assert.equal(fresh?.kind,'verify');
 assert.equal(fresh?.authorization?.diagnosticId,'probe');
 assert.equal(fresh?.verificationId,'');
 assert.ok(!Object.hasOwn(fresh!,'verificationRequirementIds'));
 assert.equal(formalVerificationAfterDiagnostic({...state,history:[]},diagnostic),undefined);
 assert.equal(formalVerificationAfterDiagnostic({...state,history:[{...rejection,decision:{kind:'verify',verificationRequirementIds:['auth']}}]},diagnostic),undefined);
 assert.equal(formalVerificationAfterDiagnostic(state,{...diagnostic,observations:[]}),undefined);
 assert.equal(formalVerificationAfterDiagnostic(state,{...diagnostic,environment:'different'}),undefined);
});

test('repeated invalid formal steps split a planning group and retain the entire contract on replay',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-split-preflight-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const docs={...requirement,id:'docs',text:'Return documents.',sourceQuote:'Return documents.'};
 const both=mergeContract(undefined,[requirement,docs],original);
 const assignments:string[][]=[];
 const input={root,candidateId:'c',environment:'env',contract:both,original,failedCheckIds:[],
  generate:async(group:typeof both)=>{
   assignments.push(group.requirements.map(r=>r.id));
   return {contractDigest:both.digest,coverage:'Document access',checks:group.requirements.map(r=>({
    ...check([step('GET',group.requirements.length>1?{status:999}:{status:200})]),
    id:r.id,requirementIds:[r.id],sourceQuote:r.sourceQuote}))};
  }};
 const result=await buildBatchedPlan(input);
 assert.deepEqual(assignments,[['auth','docs'],['auth','docs'],['auth'],['docs']]);
 assert.deepEqual(result.checks.map((c:any)=>c.requirementIds),[['auth'],['docs']]);
 validatePlan(result,both,original);
 const replay=await buildBatchedPlan({...input,generate:async()=>{throw Error('split must reuse the validated groups');}});
 assert.deepEqual(replay,result);
});
