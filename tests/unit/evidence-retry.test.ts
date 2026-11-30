import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inspectableFiles} from '../../src/orchestration/inspection.js';
import {decisionOutputSchema} from '../../src/orchestration/decision-schema.js';
import {validateDecision} from '../../src/orchestration/next.js';
import {assertPlanPreflight,planPreflight} from '../../src/acceptance/plan-preflight.js';
import {writeBrowserEvidence,resolveEvidenceArgs} from '../../src/verification/browser-evidence.js';
import {recordSupervisorOrder,pendingSupervisorOrder,supervisorVerificationDecision,repeatedPreflightAfterReplan,validateRecoveryChange,supervisorRequiresImplementation,currentVerificationDirective,handoffIssue,liveHandoff,makeLiveRequest} from '../../src/orchestration/supervisor-live.js';
import {diagnoseLiveHandoff,fixtureReceiptRecovery,rejectedFixtureEvidence} from '../../src/orchestration/supervisor-runtime.js';
import {digest,fileIdentity} from '../../src/workspace/project.js';

test('offer inspection only for fresh readable file content, including after unrelated actions or resumption',()=>{
 const facts={files:{'app.js':'v1','CHANGELOG':'v2','README':'r','large.dat':'x'},sizes:{'large.dat':40000},contents:{README:'already recorded'}};
 const history=[{decision:{kind:'inspect'},result:{files:{'app.js':'v1'},contents:{'app.js':'seen'}}},{decision:{kind:'verify'}}];
 const targets=inspectableFiles(facts,history);
 assert.deepEqual([...targets],['CHANGELOG']);
 assert.equal(inspectableFiles({files:{}},[]).size,0);
 assert.ok(inspectableFiles({...facts,files:{...facts.files,'app.js':'v3'}},history).has('app.js'));
 const binding={original:'Deliver the app',revision:1,candidateId:'c',verificationId:'',canFinalize:false,previousQuotes:[],reusableIds:[]};
 const variants=decisionOutputSchema({...binding,canInspect:true,inspectPaths:[...targets]}).properties.action.anyOf;
 assert.deepEqual(variants.find((v:any)=>v.properties.kind.enum.includes('inspect')).properties.request.enum,['CHANGELOG']);
 const decision={kind:'inspect',basedOnRevision:1,reason:'read',evidenceRefs:[],request:'CHANGELOG'};
 assert.equal(validateDecision(decision,1,true,targets).request,'CHANGELOG');
 for(const request of ['app.js','inspect host cache','/tmp/CHANGELOG'])assert.throws(()=>validateDecision({...decision,request},1,true,targets),/unread candidate-relative/);
});

test('capture input is scoped to a successful browser prerequisite in the current invocation',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-captures-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const capture={action:'captureText',value:'before',selector:'.row',expected:''};
 const browser={id:'ui',method:'browser',steps:[capture]};
 const check={method:'command',id:'oracle',argv:['node','compare.cjs','{browserEvidence:ui}'],dependsOn:['ui']};
 assert.deepEqual(planPreflight({checks:[browser,check]}),[]);
 for(const checks of [[check,browser],[browser,{...check,dependsOn:[]}],[{...browser,method:'semantic'},check],
   [{...browser,steps:[capture,capture]},check],[browser,{...check,argv:['{browserEvidence:ui}']}]]){
   assert.ok(planPreflight({checks}).some(i=>i.severity==='error'));
 }
 const binding={candidateId:'c',verificationId:'v',planDigest:'p'};
 const observations=[{...capture,url:'file:///artifact/a',actual:['untrusted "$HOME"']}];
 assert.equal(await writeBrowserEvidence(dir,'ui',binding,{status:'FAIL',observations}),undefined);
 const file=await writeBrowserEvidence(dir,'ui',binding,{status:'PASS',observations});
 assert.ok(file);
 const args=resolveEvidenceArgs(check,new Map([['ui',file]]));
 assert.deepEqual(args,[...check.argv.slice(0,2),file]);
 const json=JSON.parse(await fs.readFile(file,'utf8'));
 assert.equal(json.attemptId,binding.verificationId);
 const diagDir=path.join(dir,'diagnostic');await fs.mkdir(diagDir);
 const diagnostic=await writeBrowserEvidence(diagDir,'ui',{candidateId:'c',purpose:'DIAGNOSTIC',diagnosticId:'d',planDigest:'p'},{status:'PASS',observations});
 assert.ok(diagnostic);
 const raw=JSON.parse(await fs.readFile(diagnostic,'utf8'));
 assert.equal(raw.attemptId,'d');assert.equal(raw.diagnosticId,'d');assert.equal('verificationId' in raw,false);
 assert.equal(json.candidateId,'c');assert.equal(json.check,'ui');assert.deepEqual(json.captures[0].text,observations[0].actual);
 assert.throws(()=>resolveEvidenceArgs(check,new Map()),/Missing fresh/);
});

test('an audited initial write and independent observation can proceed without a redundant supervisor decision',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-live-evidence-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const s={id:'r',root,revision:0,stopConfirmed:true,scopeAudit:{contractDigest:'d',accepted:true},acceptanceContract:{digest:'d'},durableCheckpoint:{files:{}},history:[]};
 const handoff=liveHandoff(root);
 const call=(state:any,stage:string)=>handoff(state,stage,undefined,new AbortController().signal,Date.now()+250,async()=>{});
 assert.equal(await call(s,'action:delegate'),'');
 assert.equal(await call({...s,candidateId:'c',history:[{decision:{kind:'verify',candidateId:'c'},result:{status:'ERROR',error:'prior plan rejected'}}]},'semantic'),'');
 await assert.rejects(fs.access(path.join(root,'live-request.json')));
});

test('fixture setup on an offline candidate needs a real operation and subsequent observation',()=>{
 const setup={action:'setupFixture',selector:'__sample.load',expected:'',value:'[["a","b"]]'};
 const press={action:'press',selector:'body',expected:'',value:'Enter'};
 const read={action:'captureText',selector:'.item',expected:'',value:'after'};
 const count={action:'assertCount',selector:'.item',expected:'2',value:''};
 const issues=(steps:any[],service:any={file:'index.html'})=>planPreflight({checks:[{id:'ui',method:'browser',service,steps}]});
 assert.deepEqual(issues([setup,press,read,count]),[]);
 assert.deepEqual(issues([{...setup,selector:'window.__sample.load'},press,count]),[]);
 for(const steps of [[setup],[setup,count],[setup,press,setup,count],[setup,{...press,action:'reload'},count],
   [{...setup,selector:'window.eval'},press,count],[{...setup,selector:'__sample.constructor'},press,count],
   [{...setup,value:'{}'},press,count]])assert.ok(issues(steps).length);
 assert.ok(issues([setup,press,count],{argv:['node','serve.js']}).length);
});

test('supervisor matches a rejected fixture to sealed source and redirects the controller without a model',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-fixture-evidence-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const bytes=Buffer.from('<script>\nwindow.arcadeTest = Object.freeze({load(){}});\n</script>');
 const draft={checks:[{id:'play',method:'browser',service:{file:'game.html'},
  steps:[{action:'setupFixture',selector:'arcadeTest.load',value:'[]',expected:''}]}]};
 let error='';
 assert.throws(()=>assertPlanPreflight(draft),err=>{
  error=String(err);
  return error.startsWith('Error: CHECKER_PLAN_INVALID:');
 });
 const files={'game.html':fileIdentity(bytes,0o600)};
 const candidateId=digest(JSON.stringify(files));
 const candidate=path.join(root,'candidates',candidateId);
 const file=path.join(candidate,'source','game.html');
 await fs.mkdir(path.dirname(file),{recursive:true});
 await fs.writeFile(file,bytes,{mode:0o600});
 await fs.writeFile(path.join(candidate,'manifest.json'),JSON.stringify({candidateId,files}));
 const state={id:'game',root,revision:2,candidateId,stopConfirmed:true,originalRequest:'Deliver a playable game',
  acceptanceContract:{digest:'contract',requirements:[]},
  history:[{revision:2,decision:{kind:'verify',candidateId},result:{status:'ERROR',error}}]};
 const issue=handoffIssue(state);
 assert.ok(issue);
 const request=makeLiveRequest(state,'controller',issue);
 const directory=path.join(root,'review');
 const advice=await diagnoseLiveHandoff(directory,root,request,state,
  {backend:'codex',model:null,deadline:0,signal:AbortSignal.abort(),stallMs:1,maxMs:1});
 assert.equal(advice.action,'replan');
 assert.match(advice.guidance,/arcadeTest\.load.*line 2.*__namespace\.method/);
 assert.ok(advice.evidenceRefs.includes(file));
 const repeatState={...state,revision:4,acceptanceContract:{digest:'contract',requirements:[{id:'input'},{id:'output'}]},
  liveReviews:[{result:{request,advice,ref:path.join(directory,'advice.json')}}],
  history:[...state.history,{...state.history[0],revision:3}]};
 const repeatedRequest=makeLiveRequest(repeatState,'controller',handoffIssue(repeatState)!);
 let attempts=0;
 const revised=await diagnoseLiveHandoff(directory,root,repeatedRequest,repeatState,
  {backend:'codex',model:null,deadline:Date.now()+10000,signal:new AbortController().signal,stallMs:1000,maxMs:1000},
  async()=>++attempts===1?{...advice,target:repeatedRequest.issue.evidenceIds[0]}:
   {...advice,owner:'verifier',target:{target:'input',verificationRequirementIds:['input']},nextAction:'Observe one visible result after a real input.'});
 assert.equal(attempts,2);
 assert.deepEqual(revised.verificationRequirementIds,['input']);
 assert.equal(revised.owner,'verifier');
 await fs.writeFile(file,'changed after sealing');
 assert.equal(await rejectedFixtureEvidence(root,state),undefined);
});

test('a failed assertion consuming a fixture receipt directs fresh verification of one shared requirement',()=>{
 const receipt={phase:'fixture-setup',hook:'__sample.read'};
 const browser={method:'browser',status:'PASS',requirementIds:['move','reset'],
  observations:[{action:'setupFixture',actual:receipt}]};
 const command={method:'command',required:true,status:'FAIL',requirementIds:['move','reset'],stderr:'missing position: '+JSON.stringify(receipt)};
 const report={purpose:'DIAGNOSTIC',status:'FAIL',observations:[browser,command]};
 const advice=fixtureReceiptRecovery(report,['render','move','reset']);
 assert.equal(advice?.owner,'verifier');
 assert.deepEqual(advice?.verificationRequirementIds,['move']);
 assert.equal(fixtureReceiptRecovery({...report,observations:[browser,{...command,stderr:'actual value differs'}]},['move']),undefined);
 assert.equal(fixtureReceiptRecovery({...report,status:'PASS'},['move']),undefined);
});

test('repeated preflight after a bound replan needs an actionable change across renamed checks',()=>{
 const state:any={id:'r',candidateId:'c',planEnvironment:'env',revision:2,verificationId:'',
  acceptanceContract:{digest:'d',requirements:[{id:'submit'},{id:'cancel'}]},liveReviews:[],history:[]};
 function rejection(revision:number,name:string,requirement:string){
  const issue={check:name,step:revision+1,severity:'error',code:'INVALID_BROWSER_STEP',message:'press: missing action value',requirementIds:[requirement]};
  return {revision,decision:{kind:'verify',candidateId:'c'},result:{status:'ERROR',error:'Error: CHECKER_PLAN_INVALID: '+JSON.stringify([issue])}};
 }
 state.history=[rejection(1,'first','submit')];
 const request=makeLiveRequest(state,'controller',handoffIssue(state)!);
 const advice={action:'replan',owner:'controller',target:'submit',nextAction:'Try the earlier plan again'};
 state.liveReviews.push({result:{request,advice}});
 assert.equal(repeatedPreflightAfterReplan(state),undefined);
 state.history.push(rejection(2,'different-check','cancel'));
 assert.equal(repeatedPreflightAfterReplan(state),undefined);
 state.history[1]=rejection(2,'different-check','submit');
 state.revision=3;
 const repeated=repeatedPreflightAfterReplan(state);
 assert.deepEqual(repeated?.requirementIds,['submit']);
 assert.throws(()=>validateRecoveryChange(repeated,advice as any,['submit','cancel']),/different recovery/);
 const redirected={...advice,nextAction:'Measure visible form state after a click',owner:'verifier'};
 assert.throws(()=>validateRecoveryChange(repeated,redirected as any,['submit','cancel']),/Bind/);
 const scoped={...redirected,verificationRequirementIds:['submit']};
 validateRecoveryChange(repeated,scoped as any,['submit','cancel']);
 const nextRequest=makeLiveRequest(state,'controller',handoffIssue(state)!);
 state.liveReviews.push({result:{request:nextRequest,advice:scoped}});
 assert.deepEqual(currentVerificationDirective(state),['submit']);
 state.liveReviews.at(-1).result.advice={...redirected,owner:'executor'};
 assert.equal(supervisorRequiresImplementation(state),true);
 state.candidateId='changed';
 assert.equal(repeatedPreflightAfterReplan(state),undefined);
 assert.equal(supervisorRequiresImplementation(state),false);
});

test('a supervisor order survives replanning and restart until scoped evidence arrives or it is replaced',()=>{
 const s:any={id:'job',candidateId:'v1',planEnvironment:'env',revision:3,verificationId:'',status:'RUNNING',stopConfirmed:true,
  acceptanceContract:{digest:'k',requirements:[{id:'save'},{id:'restore'}]},liveReviews:[],history:[]};
 const request=makeLiveRequest(s,'controller',{kind:'failed-check',detail:'output missing',evidenceIds:['failed']});
 const receipt:any={request,ref:'repair',advice:{action:'replan',owner:'executor',target:'save',nextAction:'Repair persistence',evidenceRefs:['source']}};
 recordSupervisorOrder(s,receipt);
 const restored=JSON.parse(JSON.stringify({...s,revision:8,history:[{revision:4,decision:{kind:'inspect'},result:{files:{}}}]}));
 assert.equal(supervisorRequiresImplementation(restored),true);
 recordSupervisorOrder(restored,{...receipt,request:{...request,revision:8},advice:{...receipt.advice,action:'continue'}});
 assert.equal(supervisorRequiresImplementation(restored),true);
 recordSupervisorOrder(restored,{...receipt,ref:'diagnostic',request:{...request,revision:8},
  advice:{...receipt.advice,owner:'verifier',verificationRequirementIds:['save'],nextAction:'Reopen and inspect the saved record'}});
 const d=supervisorVerificationDecision(restored);
 assert.ok(d);
 assert.equal(d.request,'Reopen and inspect the saved record');
 assert.equal(d.authorization?.supervisorRef,'diagnostic');
 restored.history.push({revision:8,decision:d,result:{status:'ERROR'}});
 restored.revision++;
 assert.equal(supervisorVerificationDecision(restored),undefined);
 assert.deepEqual(currentVerificationDirective(restored),['save']);
 assert.equal(pendingSupervisorOrder({...restored,planEnvironment:'other'}),undefined);
 const result={purpose:'DIAGNOSTIC',status:'DIAGNOSTIC_FAIL',candidateId:'v1',contractDigest:'k',environment:'env',
  requirementIds:['save'],observations:[{required:true,status:'FAIL',requirementIds:['save']}]};
 restored.history.push({revision:9,decision:d,result});
 assert.equal(pendingSupervisorOrder(restored),undefined);
 assert.equal(currentVerificationDirective(restored),undefined);
});
