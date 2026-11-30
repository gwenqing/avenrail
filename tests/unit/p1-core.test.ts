import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildDecisionContext} from '../../src/orchestration/decision-context.js';
import {createRuntimeMetrics,recordNativeUsage,type RuntimeMetrics} from '../../src/state/runtime-metrics.js';
import {createRunStore,type RunState} from '../../src/state/run-store.js';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {coverageIdentity} from '../../src/acceptance/coverage.js';

const request='Return 2. Preserve input.';
test('controller view hides only the synthetic original placeholder and keeps full original scope',()=>{
 const original='Return 2. Preserve input.';
 const taskView={requirements:[{id:'original',text:original,sourceQuote:original},{id:'legacy',text:'Return 2.',sourceQuote:'Return 2.'}],preserve:['Keep input'],unknowns:['Unknown'],nextWork:[]};
 const run={root:'/records',originalRequest:original,taskView,history:[],calls:[],deadline:100};
 const before=structuredClone(run);
 const view=buildDecisionContext(run,{files:{}},'/facts',0);
 assert.equal(view.originalRequest,original);assert.equal(view.acceptanceContract,null);
 assert.deepEqual(view.taskView.requirements,[taskView.requirements[1]]);
 assert.deepEqual(view.taskView.preserve,taskView.preserve);assert.deepEqual(view.taskView.unknowns,taskView.unknowns);
 assert.deepEqual(run,before);
});
const contract=mergeContract(undefined,[{id:'R1',text:'Return 2.',sourceQuote:'Return 2.',evidenceKind:'behavior'}],request);
type ContextFixture=RunState & {
 id:string;root:string;originalRequest:string;history:object[];deadline:number;decisions:number;workCalls:number;
 limits:{decisions:number;work:number};taskView:{requirements:typeof contract.requirements;preserve:string[];unknowns:string[];nextWork:string[]};
 previousErrors?:{at:number;error:string}[];executorBackend?:string;backendChanges?:object[];resumptions?:object[];
 productVersions?:{id:string;revision:number}[];
};
function state():ContextFixture {
 return {id:'fixture',root:'/records/fixture',revision:5,originalRequest:request,candidateId:'candidate',verificationId:'',verification:null,acceptanceContract:structuredClone(contract),stopConfirmed:true,status:'RUNNING',calls:[],history:[],deadline:2000,decisions:5,workCalls:1,limits:{decisions:24,work:12},taskView:{requirements:contract.requirements,preserve:['Do not mutate input'],unknowns:['External API unavailable'],nextWork:[]}};
}
function report(s:RunState):import('../../src/state/run-state.js').VerificationRecord {return {observations:[],candidateId:s.candidateId,verificationId:'v1',contractDigest:s.acceptanceContract!.digest,planDigest:'plan',status:'PASS'};}

test('context keeps original scope, contract, constraints, budget and stop evidence unchanged',()=>{
 const s=state();s.originalRequest=request+'X'.repeat(30000);s.stopConfirmed=false;
 const before=structuredClone(s),view=buildDecisionContext(s,{files:{}},'/facts',1000);
 assert.equal(view.originalRequest,s.originalRequest);assert.deepEqual(view.acceptanceContract,s.acceptanceContract);
 assert.deepEqual(view.taskView.preserve,s.taskView.preserve);assert.deepEqual(view.taskView.unknowns,s.taskView.unknowns);
 assert.equal(view.remainingMs,1000);assert.equal(view.deadline,2000);assert.equal(view.stopConfirmed,false);assert.deepEqual(s,before);
});
test('context bounds successful history but retains every old failure, including before later PASS',()=>{
 const s=state();s.history=Array.from({length:100},(_,i)=>({revision:i,decision:{kind:'verify',request:'check'},result:{candidateId:'old',verificationId:'v'+i,status:i===0?'FAIL':'PASS',observations:[{check:'behavior',required:true,status:i===0?'FAIL':'PASS',stdout:'X'.repeat(20000)}]}}));
 const v=buildDecisionContext(s,{files:{}},'/facts');
 assert.equal(v.recentHistory.length,4);assert.ok(v.historicalIssues.some(x=>x.check==='behavior'&&x.revision===0));
 assert.equal(v.records.historyCount,100);assert.ok(JSON.stringify(v).length<JSON.stringify(s).length/10);
 assert.match(v.historicalIssues.find(x=>x.check==='behavior').rawRef,/#revision=0$/);
});
test('context retains all coverage rejections and missing requirements without tail truncation',()=>{
 const s=state();const rejects=Array.from({length:100},(_,i)=>'Missing R'+i);
 s.verification=report(s);s.verificationId=s.verification.verificationId;
 s.lastCoverageReview={...coverageIdentity(s.verification),accepted:false,rejects,review:{unverified:[{required:true,text:'Do not drop'}],conflicts:['old failure']}};
 s.history=[{revision:0,decision:{kind:'finalize'},result:{rejected:rejects}}];
 const v=buildDecisionContext(s,{files:{}},'/facts');
 assert.deepEqual(v.lastCoverageReview!.rejects,rejects);assert.deepEqual(v.historicalIssues[0].rejected,rejects);
 assert.deepEqual(v.lastCoverageReview!.unverified?.[0],{required:true,text:'Do not drop'});
});
test('a new passing verification does not inherit an earlier coverage rejection',()=>{
 const s=state(),old=report(s),coverageRef=old.verificationId+'/coverage.json';
 s.verification={...old,verificationId:'v2'};s.verificationId='v2';
 const rejects=['Earlier requirement gap'];
 s.lastCoverageReview={...coverageIdentity(old),accepted:false,rejects};
 s.history=[{revision:3,decision:{kind:'finalize',candidateId:old.candidateId,verificationId:old.verificationId},result:{rejected:rejects,coverageRef}}];
 const view=buildDecisionContext(s,{files:{}},'/facts');
 assert.equal(view.lastCoverageReview,null);
 assert.equal(view.historicalIssues[0].verificationId,'v1');
 assert.equal(view.historicalIssues[0].rawRef,coverageRef);
 s.lastCoverageReview=JSON.parse(JSON.stringify({accepted:false,rejects})); // Legacy review without a binding.
 assert.equal(buildDecisionContext(s,{files:{}},'/facts').lastCoverageReview,null);
});
test('context preserves native failures and prior runtime errors, not only check failures',()=>{
 const s=state();s.calls=[{role:'executor',work:'/work',stopConfirmed:true,status:'BLOCKED',failure:{category:'AUTH'},dir:'/calls/1'}];s.previousErrors=[{at:1,error:'Interrupted'}];
 const v=buildDecisionContext(s,{files:{}},'/facts');
 assert.ok(v.historicalIssues.some(x=>x.failure?.category==='AUTH'));assert.ok(v.historicalIssues.some(x=>x.type==='previous-runtime-error'));
});
test('inspect excerpts retain newly read contents and actual history references',()=>{
 const s=state();s.history=[{revision:3,decision:{kind:'inspect',request:'app.ts'},result:{contents:{'app.ts':'actual inspected content'}}}];
 const v=buildDecisionContext(s,{files:{}},'/facts');
 assert.match(JSON.stringify(v.recentHistory),/actual inspected content/);assert.match(v.recentHistory[0].rawRef,/#revision=3$/);
});
test('large project facts have explicit truncation and a full facts reference',()=>{
 const files=Object.fromEntries(Array.from({length:500},(_,i)=>['f'+i,'digest']));
 const v=buildDecisionContext(state(),{files,contents:{'README.md':'X'.repeat(10000)}},'/records/facts.json');
 assert.equal(v.facts.files.length,200);assert.equal(v.facts.fileCount,500);assert.equal(v.facts.filesTruncated,true);
 assert.match(v.facts.contents['README.md']!,/excerpt/);assert.equal(v.facts.rawRef,'/records/facts.json');
});
test('legacy checkpoint keeps its task requirements visible for explicit migration',()=>{
 const s=state();delete s.acceptanceContract;
 const v=buildDecisionContext(s,{files:{}},'/facts');assert.deepEqual(v.taskView,s.taskView);assert.equal(v.acceptanceContract,null);
});
test('same-candidate plan drafts stay visible without granting acceptance',()=>{
 const s=state();s.calls=JSON.parse(JSON.stringify([{status:'GENERATED',planDraft:{candidateId:'candidate',status:'UNACCEPTED_DRAFT',path:'/draft'}},{status:'GENERATED',planDraft:{candidateId:'other',path:'/old'}}])); // Legacy drafts have no fragment receipt.
 const v=buildDecisionContext(s,{files:{}},'/facts');assert.equal(v.priorPlanDrafts.length,1);assert.equal(v.priorPlanDrafts[0].status,'UNACCEPTED_DRAFT');assert.equal(v.verification,null);
});
test('metrics distinguish observed zero usage from unknown and do not invent cost',async()=>{
 const m=createRuntimeMetrics(undefined);
 await m.measure('role','controller',async span=>{span.invoked=true;recordNativeUsage(span,{status:'GENERATED',usage:{input_tokens:0,output_tokens:12,cached_input_tokens:0}});});
 await m.measure('role','executor',async span=>{span.invoked=true;recordNativeUsage(span,{status:'BLOCKED'});});
 const summary=m.summary();assert.equal(summary.attemptedNativeCalls,2);assert.equal(summary.cost,'UNKNOWN');
 assert.deepEqual(summary.tokens.input,{known:0,unknownCalls:1});assert.deepEqual(summary.tokens.output,{known:12,unknownCalls:1});
});
test('metrics use monotonic duration and preserve failure outcome',async()=>{
 let tick=10;const m=createRuntimeMetrics(undefined,0,{wall:()=>100,monotonic:()=>tick});
 await assert.rejects(m.measure('command','failure',async()=>{tick=50;throw Error('fixture');}),/fixture/);
 assert.equal(m.data.spans[0].durationMs,40);assert.equal(m.data.spans[0].status,'ERROR');
});
test('resume retains metrics, marks in-flight spans interrupted and accounts for legacy unknowns',()=>{
 const prior:RuntimeMetrics={version:1,firstRecordedAt:1,uninstrumentedPriorCalls:3,contexts:[],spans:[{id:1,category:'role',name:'executor',startedAt:2,durationMs:null,status:'RUNNING',invoked:true}]};
 const m=createRuntimeMetrics(prior,20);assert.equal(m.data.spans[0].status,'INTERRUPTED');assert.equal(m.summary().tokens.input.unknownCalls,1);
 assert.equal(m.summary().uninstrumentedPriorCalls,3);assert.equal(prior.spans[0].status,'RUNNING');
 assert.equal(createRuntimeMetrics(undefined,4).summary().uninstrumentedPriorCalls,4);
});
test('nested durations are explicitly inclusive rather than a fabricated wall-time sum',async()=>{
 let tick=0;const m=createRuntimeMetrics(undefined,0,{wall:()=>0,monotonic:()=>tick});
 await m.measure('role','outer',async()=>{tick=10;await m.measure('snapshot','inner',async()=>{tick=20;});tick=30;});
 assert.equal(m.data.spans[0].durationMs,30);assert.equal(m.data.spans[1].durationMs,10);assert.match(m.summary().timing,/not total wall time/);
});
test('telemetry ignores prompt text and rejects invalid native token numbers as unknown',async()=>{
 const m=createRuntimeMetrics(undefined);
 await m.measure('role','controller',async span=>{span.invoked=true;recordNativeUsage(span,{status:'GENERATED',usage:{input_tokens:-1,output_tokens:NaN,prompt:'PRIVATE_CONTENT'}});});
 assert.doesNotMatch(JSON.stringify(m.data),/PRIVATE_CONTENT/);assert.equal(m.summary().tokens.input.unknownCalls,1);
});
test('queued state snapshots are captured before subsequent in-memory mutation',async()=>{
 const s=state(),writes:any[]=[];let release!:()=>void;const barrier=new Promise<void>(r=>{release=r;});
 const store=createRunStore('/records',s,async(_,value)=>{await barrier;writes.push(value);});
 const first=store.save();s.status='STOPPED';const second=store.save();release();await Promise.all([first,second]);
 assert.deepEqual(writes.map(x=>x.status),['RUNNING','STOPPED']);
});
test('a failed persistence operation cannot be followed by a saved SUCCESS snapshot',async()=>{
 const s=state();let writes=0;const store=createRunStore('/records',s,async()=>{writes++;throw Error('disk failure');});
 await assert.rejects(store.save(),/disk failure/);s.status='SUCCESS';await assert.rejects(store.save(),/disk failure/);assert.equal(writes,1);
});
test('starting verification invalidates old PASS without resetting budgets, artifacts or history',()=>{
 const s=state();s.verification=report(s);s.verificationId='v1';s.partial='/partial';s.history=[{failure:'keep'}];
 const store=createRunStore('/records',s,async()=>{});store.invalidateVerification();
 assert.equal(s.verification,null);assert.equal(s.verificationId,'');assert.equal(s.deadline,2000);assert.equal(s.decisions,5);assert.equal(s.partial,'/partial');assert.equal(s.history.length,1);
});
test('new contract invalidates prior verification and obsolete coverage',()=>{
 const s=state();s.verification=report(s);s.lastCoverageReview={...coverageIdentity(s.verification),accepted:true};
 const next=mergeContract(s.acceptanceContract,[{id:'R2',text:'Preserve input.',sourceQuote:'Preserve input.',evidenceKind:'behavior'}],request);
 createRunStore('/records',s,async()=>{}).publishContract(next);assert.equal(s.verification,null);assert.equal(s.lastCoverageReview,null);assert.equal(s.acceptanceContract!.version,2);
});
test('candidate publication rejects an unconfirmed writer',()=>{
 const s=state();s.stopConfirmed=false;const store=createRunStore('/records',s,async()=>{});
 assert.throws(()=>store.publishCandidate('other'),/confirmed stop/);assert.equal(s.candidateId,'candidate');
});
test('verification publication rejects wrong candidate, contract, or unknown writer',()=>{
 for(const mode of ['candidate','contract','writer']){
  const s=state(),r=report(s);if(mode==='candidate')r.candidateId='other';if(mode==='contract')r.contractDigest='other';if(mode==='writer')s.stopConfirmed=false;
  assert.throws(()=>createRunStore('/records',s,async()=>{}).publishVerification(r),/stale or unconfirmed/);assert.equal(s.verification,null);
 }
});
test('a failed verification is recorded as failure, never converted to PASS',()=>{
 const s=state(),r=report(s);r.status='FAIL';const store=createRunStore('/records',s,async()=>{});store.publishVerification(r);
 assert.equal(s.verification!.status,'FAIL');assert.throws(()=>store.publishDelivery('/delivery',{}),/unbound/);assert.equal(s.status,'RUNNING');
});
test('delivery publication requires current passing binding and confirmed stop',()=>{
 const s=state(),store=createRunStore('/records',s,async()=>{});store.publishVerification(report(s));s.stopConfirmed=false;
 assert.throws(()=>store.publishDelivery('/delivery',{}),/unbound/);s.stopConfirmed=true;store.publishDelivery('/delivery',{accepted:true});assert.equal(s.status,'SUCCESS');
});
test('recorded calls retain session identity but never infer task success from GENERATED',()=>{
 const s=state(),store=createRunStore('/records',s,async()=>{});store.recordCall('executor',{role:'executor',dir:'/calls/1',work:'/work',status:'GENERATED',threadId:'session',stopConfirmed:true});
 assert.equal(s.executorThread,'session');assert.equal(s.status,'RUNNING');assert.equal(s.verification,null);
 store.recordCall('controller',JSON.parse('{"status":"GENERATED"}')); // Older call without stop evidence.
assert.equal(s.stopConfirmed,false);
});

// Native switch regression: the resumed Controller mistook historical PASS for completed delivery.
test('context explains invalidated verification after backend switch without deleting historical PASS',()=>{
 const s=state();s.executorBackend='claude';s.backendChanges=[{at:1,from:'codex',to:'claude',invalidatedVerificationId:'old-pass'}];s.resumptions=[{at:2,remainingMs:1000}];
 s.history=[{revision:1,decision:{kind:'verify'},result:{status:'PASS',verificationId:'old-pass'}}];
 const before=structuredClone(s),view=buildDecisionContext(s,{files:{}},'/facts',0);
 assert.equal(view.verification,null);assert.equal(view.verificationId,'');assert.deepEqual(view.continuity.backendChanges,s.backendChanges);assert.deepEqual(view.continuity.resumptions,s.resumptions);
 assert.equal(view.continuity.executorBackend,'claude');assert.match(view.continuity.verificationPolicy,/Historical PASS reports are not delivery authorization/);
 const result=view.recentHistory[0].result;assert.ok(result && typeof result==='object' && 'status' in result);assert.equal(result.status,'PASS');assert.deepEqual(s,before);
});

test('resumed controller sees actual runtime source transitions while prior errors remain',()=>{
 const s=state();s.productVersions=[{id:'oldest',revision:0},{id:'before-fix',revision:2},{id:'current',revision:5}];s.history=[{revision:2,decision:{kind:'finalize'},result:{error:'Previous internal gate diagnostic'}}];
 const before=structuredClone(s),view=buildDecisionContext(s,{files:{}},'/facts',0);
 assert.deepEqual(view.continuity.runtimeVersions,s.productVersions.slice(-2));assert.ok(view.historicalIssues.some(issue=>issue.error==='Previous internal gate diagnostic'));assert.match(view.continuity.runtimeVersionPolicy,/does not prove a fix/);assert.deepEqual(s,before);
});

test('failed inline command keeps the product exception after a long source line in controller context',()=>{
 const s=state();
 const stderr='evalmachine.<anonymous>:29\n'+'x'.repeat(8000)+'\nReferenceError: setMap is not defined\n    at Object.mechanicChecks';
 s.verification={...report(s),status:'FAIL',observations:[{status:'FAIL',stderr,stderrFile:'/records/err'}]};
 const observation=buildDecisionContext(s,{files:{}},'/facts').verification!.observations[0];
 assert.match(observation.stderr!,/^evalmachine/);
 assert.match(observation.stderr!,/ReferenceError: setMap is not defined/);
 assert.ok(observation.stderr!.length<=1600);
 assert.equal(observation.stderrFile,'/records/err');
});
