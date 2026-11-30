import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mergeContract,validatePlan} from '../../src/acceptance/acceptance.js';
import {scheduleFollowUp,consumeFollowUp,validateFollowUpDecision} from '../../src/orchestration/follow-up.js';
import {recordReusablePlan,loadReusablePlan,loadSealedPlanRetry,planEnvironment} from '../../src/acceptance/plan-reuse.js';
import {reviewObservationIndex} from '../../src/acceptance/review-evidence.js';
import {classifyFailure} from '../../src/runtime/errors.js';
import {observedSuccessMarker} from '../../src/acceptance/success-marker.js';
import {verifiedSuccessMarkerCorrections} from '../../src/acceptance/coverage.js';
import {backendId,sessionFor,selectBackendState} from '../../src/backends/types.js';
import {claudeOutput,codexOutput} from '../../src/backends/output.js';
import {codexIsolation} from '../../src/runtime/isolation.js';
import {scopedFilesystem} from '../../src/runtime/permissions.js';
import {codexPath} from '../../src/backends/codex.js';
const state=()=>({revision:1,status:'RUNNING',stopConfirmed:true,deadline:Date.now()+60000,candidateId:'c1',verificationId:'v1',acceptanceContract:{digest:'contract'},verification:{status:'PASS',candidateId:'c1',verificationId:'v1',contractDigest:'contract'}});
test('conditional delegation authorizes verify then finalize, not acceptance',()=>{
 const s=state(),d={kind:'delegate',onSuccess:'verify-and-finalize'};
 const ticket=scheduleFollowUp(s,d,{candidateId:'c1'},0)!;
 const next=consumeFollowUp(ticket,s,'c1',false);
 assert.equal(next.kind,'verify');assert.equal(next.onSuccess,'finalize');assert.equal(next.taskView,null);
 assert.equal(next.origin,'controller-authorized-follow-up');assert.equal(next.authorization?.controllerRevision,0);
 s.revision++;
 const final=scheduleFollowUp(s,next,{status:'PASS',verificationId:'v1'},0)!;
 assert.equal(consumeFollowUp(final,s,'c1',false).kind,'finalize');
 assert.equal(s.status,'RUNNING');
});
for(const kind of ['inspect','finalize','ask','stop'])test(kind+' cannot authorize an unrelated action',()=>{
 assert.throws(()=>validateFollowUpDecision({kind,onSuccess:'verify'}));
 assert.throws(()=>validateFollowUpDecision({kind,reuseVerificationId:'v1'}));
});
for(const bad of [{error:'failed'},{status:'FAIL'},{status:'ERROR'},{status:'INCONCLUSIVE'},{rejected:['missing']}])test('failed work never chains: '+JSON.stringify(bad),()=>{
 assert.equal(scheduleFollowUp(state(),{kind:'delegate',onSuccess:'verify-and-finalize'},{candidateId:'c1',...bad},0),null);
});
test('legacy decisions default to returning to Controller',()=>{
 assert.equal(scheduleFollowUp(state(),{kind:'delegate'},{candidateId:'c1'},0),null);
 assert.throws(()=>validateFollowUpDecision({kind:'delegate',onSuccess:'finalize'}));
 assert.throws(()=>validateFollowUpDecision({kind:'verify',reuseVerificationId:42}));
});
for(const changed of [{revision:2},{stopConfirmed:false},{status:'STOPPED'},{deadline:0},{candidateId:'c2'},{acceptanceContract:{digest:'new'}}])test('stale continuation rejected '+JSON.stringify(changed),()=>{
 const s=state(),t=scheduleFollowUp(s,{kind:'delegate',onSuccess:'verify'},{candidateId:'c1'},0)!;
 assert.throws(()=>consumeFollowUp(t,{...s,...changed},'c1',false));
});
test('cancelled, changed-byte candidate and stale passing report cannot chain',()=>{
 const s=state(),t=scheduleFollowUp(s,{kind:'verify',onSuccess:'finalize'},{status:'PASS',verificationId:'v1'},0)!;
 assert.throws(()=>consumeFollowUp(t,s,'c2',false));assert.throws(()=>consumeFollowUp(t,s,'c1',true));
 assert.throws(()=>consumeFollowUp(t,{...s,verification:{...s.verification,status:'FAIL'}},'c1',false));
 assert.equal(scheduleFollowUp({...s,verificationId:'v2'},{kind:'verify',onSuccess:'finalize'},{status:'PASS',verificationId:'v1'},0),null);
});
async function planFixture(fn:(input:any)=>Promise<void>){
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-reuse-'));
 const original='Return 2.';
 const contract=mergeContract(undefined,[{id:'R1',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
 const plan={contractDigest:contract.digest,coverage:'Runtime assertion',reuseGuards:['README.md'],checks:[{id:'C1',required:true,requirementIds:['R1'],evidenceKind:'behavior',method:'command',sourceRefs:['app.mjs'],sourceQuote:original,timeoutMs:1000,assertion:{subject:'app.mjs',exercise:'Run',expected:'2'},argv:[process.execPath,'app.mjs'],expectedExit:0,expectedStdout:'2'}]};
 const files={'app.mjs':'old','README.md':'readme','package.json':'pkg','tests/assert.mjs':'test'};
 const environment=planEnvironment('version','isolation','codex');
 const planDigest=validatePlan(plan,contract,original),file=path.join(root,'verifications','v1','plan.json');
 const bytes=JSON.stringify({...plan,candidateId:'old',planDigest});await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);
 const record=recordReusablePlan({plan,sealedBytes:bytes,files,contract,original,candidateId:'old',verificationId:'v1',environment});
 try{await fn({root,id:'v1',records:[record],contract,original,files,environment,file,plan,record});}finally{await fs.rm(root,{recursive:true,force:true});}
}
test('reuses only sealed plan definition, never old observations or candidate',()=>planFixture(async input=>{
 const r=await loadReusablePlan({...input,files:{...input.files,'app.mjs':'repaired'}});
 assert.equal(r.from.candidateId,'old');assert.equal(r.plan.candidateId,undefined);assert.equal(r.plan.observations,undefined);
 assert.deepEqual(r.plan.checks,input.plan.checks);
}));
test('an interrupted-plan retry is bound to its candidate and cannot carry forward observations',()=>planFixture(async input=>{
 const id='15-1234567890000';
 const dir=path.join(input.root,'verifications',id);
 await fs.mkdir(dir);
 await fs.copyFile(input.file,path.join(dir,'plan.json'));
 const observations=[{check:'C1',status:'PASS',verificationId:id,candidateId:'old',
  contractDigest:input.contract.digest,planDigest:input.record.planDigest}];
 await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify(observations));
 const options={root:input.root,id,candidateId:'old',contract:input.contract,original:input.original};
 const result=await loadSealedPlanRetry(options);
 assert.deepEqual(result.plan.checks,input.plan.checks);
 assert.equal(result.plan.observations,undefined);
 await assert.rejects(loadSealedPlanRetry({...options,candidateId:'changed'}),/binding mismatch/);
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...observations[0],status:'PASS',unchanged:true}));
 await assert.rejects(loadSealedPlanRetry(options),/recorded passing attempt/);
 const completed=await loadSealedPlanRetry({...options,records:[{...input.record,verificationId:id}]});
 assert.equal(completed.from.mode,'completed-plan-retry');
 assert.equal(completed.plan.observations,undefined);
 await fs.writeFile(path.join(dir,'observations.json'),JSON.stringify([{...observations[0],status:'FAIL'}]));
 await assert.rejects(loadSealedPlanRetry(options),/failed or blocked/);
}));
test('review prompt indexes carry check references without copying large execution payloads',()=>{
 const payload='x'.repeat(1_400_000);
 const observations=[{check:'browser',method:'browser',status:'PASS',requirementIds:['R1'],
  rawRef:'/record/browser.json',observations:[{body:payload}],stderr:payload}];
 const index=reviewObservationIndex(observations);
 assert.equal(index[0].rawRef,'/record/browser.json');
 assert.deepEqual(index[0].requirementIds,['R1']);
 assert.ok(JSON.stringify(index).length<1000);
 assert.equal(observations[0].observations[0].body.length,1_400_000);
 assert.equal(classifyFailure('Model refresh timed out. Input exceeds the maximum length of 1048576 characters.').category,'INPUT_TOO_LARGE');
});
test('only the observed final stdout marker of an unchanged, successful command can reconcile its old mismatch',()=>{
 const identity={candidateId:'same',contractDigest:'contract',verificationId:'old',planDigest:'old-plan'};
 const argv=[process.execPath,'-e',"console.log('Original assertions passed');"];
 const old={...identity,check:'assertions',method:'command',status:'FAIL',failureKind:'ASSERTION_FAILED',
  argv,exit:{code:0,signal:null},expected:{exit:0,stdoutIncludes:'Outdated success phrase'},stdout:'Original assertions passed\n',
  timedOut:false,confirmed:true,closed:true,groupActive:false,required:true,evidenceKind:'behavior'};
 assert.equal(observedSuccessMarker(old),'Original assertions passed');
 assert.equal(observedSuccessMarker({...old,exit:{code:1,signal:null}}),null);
 assert.equal(observedSuccessMarker({...old,stdout:old.stdout+'Unrelated warning\n'}),null);
 const change={checkId:old.check,previousExpected:old.expected.stdoutIncludes,newExpected:old.stdout.trim()};
 const prior={...identity,observations:[old]};
 const now={...old,verificationId:'new',planDigest:'new-plan',status:'PASS',expected:{exit:0,stdoutIncludes:change.newExpected}};
 const plan={checks:[{id:old.check,method:'command',argv,expectedExit:0,expectedStdout:change.newExpected}]};
 const report={...now,observations:[now],planReuse:{...identity,mode:'success-marker-retry',markerCorrections:[change]}};
 assert.deepEqual(verifiedSuccessMarkerCorrections(plan,report,[prior]),[{verificationId:'old',...change}]);
 assert.deepEqual(verifiedSuccessMarkerCorrections(plan,{...report,observations:[{...now,argv:[...argv,'changed']}]},[prior]),[]);
});
for(const change of ['contract','environment','unknown','config','test','new-test','guard','source','tamper','traversal','symlink'])test('plan reuse refuses '+change,()=>planFixture(async input=>{
 const changed={...input,files:{...input.files}};
 if(change==='contract')changed.contract={...input.contract,digest:'other'};
 if(change==='environment')changed.environment='other';if(change==='unknown')changed.id='v2';
 if(change==='config')changed.files['package.json']='different';if(change==='test')changed.files['tests/assert.mjs']='changed';
 if(change==='new-test')changed.files['new.test.js']='added';if(change==='guard')changed.files['README.md']='changed';
 if(change==='source')delete changed.files['app.mjs'];if(change==='traversal')changed.id='../v1';
 if(change==='tamper')await fs.appendFile(input.file,' ');
 if(change==='symlink'){await fs.rename(input.file,input.file+'.external');await fs.symlink(input.file+'.external',input.file);}
 await assert.rejects(()=>loadReusablePlan(changed));
}));
test('plan environment includes engine, product and isolation identities',()=>{
 assert.notEqual(planEnvironment('v1','s1','codex'),planEnvironment('v1','s1','claude'));
 assert.notEqual(planEnvironment('v1','s1','codex'),planEnvironment('v2','s1','codex'));
});
test('backend session IDs never cross providers; legacy remains Codex-only',()=>{
 assert.equal(sessionFor({executorThread:'old'},'claude'),undefined);
 assert.equal(sessionFor({executorThread:'old'},'codex'),'old');
 assert.equal(sessionFor({executorSession:{backend:'claude',id:'new'}},'codex'),undefined);
 assert.equal(sessionFor({executorSession:{backend:'claude',id:'new'}},'claude'),'new');
 assert.equal(backendId('claude'),'claude');assert.throws(()=>backendId('unknown'));
});
const event=(e:any)=>JSON.stringify(e)+'\n';
const success={type:'result',subtype:'success',is_error:false,session_id:'session',result:'done',usage:{input_tokens:10,output_tokens:2}};
test('Claude terminal and structured output normalize without faking Codex events',()=>{
 const r=claudeOutput(event({type:'system',subtype:'init',session_id:'session'})+event(success));
 assert.equal(r.complete,true);assert.equal(r.outputMessage,'done');assert.equal((r.usage as any).input_tokens,10);
 assert.equal(claudeOutput(event({...success,structured_output:{kind:'verify'}}),true).outputMessage,'{"kind":"verify"}');
 assert.equal(codexOutput(event({type:'item.completed',item:{type:'agent_message',text:'codex'}})),'codex');
});
for(const [name,raw,structured,session] of [
 ['empty',''],['truncated',event(success).trimEnd()],['malformed','bad\n'],['assistant-only',event({type:'assistant',session_id:'session',message:'done'})],
 ['error',event({...success,is_error:true})],['failed',event({...success,subtype:'error_max_turns'})],['duplicate',event(success)+event(success)],
 ['continued',event(success)+event({type:'assistant'})],['changed-session',event({type:'system',session_id:'other'})+event(success)],
 ['wrong-resume',event(success),false,'other'],['no-structured',event(success),true],['no-session',event({...success,session_id:undefined})],
] as const)test('Claude refuses protocol '+name,()=>assert.equal(claudeOutput(raw,structured,session).complete,false));
test('default command isolation preserves original Codex command policy exactly',()=>{
 for(const network of ['none','loopback'] as const){
  const input={cwd:'/task/project',work:'/task',readRoots:['/records/baseline'],argv:['node','app.js'],network};
  const filesystem=scopedFilesystem({readRoots:input.readRoots,writeRoots:[input.cwd,input.work],executables:[process.execPath,codexPath]});
  const profile=['-P','avenrail-command','-c','permissions.avenrail-command.filesystem='+filesystem,...(network==='loopback'?['--enable','network_proxy','-c','permissions.avenrail-command.network.enabled=true','-c','permissions.avenrail-command.network.allow_local_binding=true','-c','permissions.avenrail-command.network.domains={"localhost"="allow","127.0.0.1"="allow","::1"="allow"}']:['-c','permissions.avenrail-command.network.enabled=false'])];
  assert.deepEqual(codexIsolation.launch(input),{executable:codexPath,argv:['sandbox',...profile,'--include-managed-config','--cd',input.cwd,'--',...input.argv]});
 }
});
test('read-only tool policy writes scratch only and denies broker credential',()=>{
 const p=codexIsolation.launch({cwd:'/view/project',work:'/scratch',argv:['node','x'],writeRoots:['/scratch'],readRoots:['/view'],denyRoots:['/view/control/private.json']}).argv.join(' ');
 assert.match(p,/"\/view\/project"="read"/);assert.match(p,/"\/scratch"="write"/);
 assert.match(p,/"\/view\/control\/private.json"="none"/);assert.doesNotMatch(p,/"\/view\/project"="write"/);
});

test('explicit backend switch drops opaque session/verification, never resets run budgets or scope',()=>{
 const s:any={stopConfirmed:true,executorBackend:'codex',executorThread:'native-id',executorSession:{backend:'codex',id:'native-id'},deadline:42,decisions:5,workCalls:2,calls:[{status:'FAIL'}],history:[{error:'old'}],candidateId:'candidate',acceptanceContract:{digest:'contract'},verification:{status:'PASS'}};
 selectBackendState(s,'claude',true,()=>{s.verification=null;});
 assert.equal(s.executorSession,undefined);assert.equal(s.executorThread,undefined);assert.equal(s.verification,null);
 assert.equal(s.deadline,42);assert.equal(s.decisions,5);assert.equal(s.workCalls,2);assert.equal(s.calls.length,1);assert.equal(s.history.length,1);
 assert.equal(s.candidateId,'candidate');assert.equal(s.acceptanceContract.digest,'contract');assert.equal(s.backendChanges.length,1);
 assert.throws(()=>selectBackendState({...s,stopConfirmed:false},'codex',true,()=>{}));
});
test('absolute paths to old run work prevent plan reuse without invalidating the fresh check definition',()=>planFixture(async input=>{
 const plan=structuredClone(input.plan);plan.checks[0].argv=[process.execPath,input.root+'/old/project/app.mjs'];
 const record=recordReusablePlan({plan,sealedBytes:'fixture',files:input.files,contract:input.contract,original:input.original,candidateId:'old',verificationId:'v1',environment:input.environment,ephemeralRoots:[input.root]});
 assert.equal(record.reusable,false);assert.ok(record.reuseBlockers.length);assert.ok(validatePlan(plan,input.contract,input.original));
 await assert.rejects(()=>loadReusablePlan({...input,records:[record]}));
}));

test('backend switch records which PASS was invalidated before clearing it',()=>{
 const s:any={executorBackend:'codex',executorSession:{backend:'codex',id:'session'},executorThread:'session',verificationId:'old-pass',verification:{status:'PASS'},stopConfirmed:true};
 selectBackendState(s,'claude',true,()=>{s.verificationId='';s.verification=null;});
 assert.equal(s.backendChanges[0].invalidatedVerificationId,'old-pass');assert.equal(s.verificationId,'');assert.equal(s.verification,null);assert.equal(s.executorSession,undefined);assert.equal(s.executorThread,undefined);
});
