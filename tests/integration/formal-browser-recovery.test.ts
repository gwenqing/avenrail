import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mergeContract,validatePlan} from '../../src/acceptance/acceptance.js';
import {diagnoseLiveHandoff,inspectedFileEvidence} from '../../src/orchestration/supervisor-runtime.js';
import {makeLiveRequest,pendingSupervisorOrder,recordSupervisorOrder,supervisorVerificationDecision} from '../../src/orchestration/supervisor-live.js';
import {browserProgress,reviewedBrowserCheck} from '../../src/verification/browser-retry.js';

test('formal browser failure requires an executable retry and reuses the sealed file read to investigate pending steps',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-search-form-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const source='<form id="query"></form>\n<script>\nwindow.searchTools={seed(){}};\n</script>';
 const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
 const files={'search.html':hash(source)+':x000'};
 const original='Submit a search and display the results.',id='4-100',candidateId=hash(JSON.stringify(files)),environment='test';
 const snapshot=path.join(root,'candidates',candidateId);
 await fs.mkdir(path.join(snapshot,'source'),{recursive:true});
 await fs.writeFile(path.join(snapshot,'source','search.html'),source);
 await fs.writeFile(path.join(snapshot,'manifest.json'),JSON.stringify({candidateId,files}));
 const contract=mergeContract(undefined,[{id:'search',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
 const press={action:'press',selector:'#term',value:'Escape',expected:''};
 const assertion={action:'assertText',selector:'#results',value:'',expected:'match'};
 const pending={action:'click',selector:'#detail',value:'',expected:''};
 const check={id:'results',required:true,method:'browser',evidenceKind:'behavior',sourceRefs:['search.html'],sourceQuote:original,
  assertion:{subject:'results',exercise:'submit search',expected:'match'},timeoutMs:2000,service:{file:'search.html'},requirementIds:['search'],steps:[press,assertion,pending]};
 const plan={contractDigest:contract.digest,checks:[check],coverage:'Search results'};
 const planDigest=validatePlan(plan,contract,original),dir=path.join(root,'verifications',id),file=path.join(dir,'report.json');
 const sealed=JSON.stringify({...plan,candidateId,planDigest});
 await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'plan.json'),sealed);
 const bound={candidateId,contractDigest:contract.digest,verificationId:id,planDigest};
 const row={...bound,method:'browser',check:'results',required:true,requirementIds:['search'],status:'FAIL',failureKind:'ASSERTION_FAILED',
  observations:[press,{...assertion,status:'FAIL',actual:'empty'}]};
 const report={...bound,status:'FAIL',unchanged:true,planRef:path.join(dir,'plan.json'),observations:[{...row,browserProgress:browserProgress(row,check.steps)}]};
 await fs.writeFile(file,JSON.stringify(report));
 const observationId='observation-'+'a'.repeat(64)+'-00000000-0000-4000-8000-000000000001';
 const rawRef=path.join(root,'observations',observationId,'report.json'),spec={kind:'file',path:'search.html'};
 const read={purpose:'OBSERVATION',observationId,state:'OBSERVED',candidateId,contractDigest:contract.digest,environment,
  requirementIds:['search'],rawRef,spec,facts:{...spec,sha256:'a'.repeat(64)}};
 await fs.mkdir(path.dirname(rawRef),{recursive:true});await fs.writeFile(rawRef,JSON.stringify(read));
 const state={id:'run',root,candidateId,planEnvironment:environment,originalRequest:original,revision:5,acceptanceContract:contract,
  stopConfirmed:true,status:'RUNNING',verificationId:id,history:[{revision:3,decision:{kind:'observe'},result:read},{revision:4,decision:{kind:'verify'},result:report}],
  planRecords:[{...bound,environment,fileDigest:createHash('sha256').update(sealed).digest('hex')}]};
 const req=makeLiveRequest(state,'controller',{kind:'failed-check',detail:'Search failed',evidenceIds:[id]});
 const options={backend:'codex' as const,model:null,deadline:Date.now()+30000,signal:new AbortController().signal,stallMs:100,maxMs:100};
 const advice={action:'replan',target:'search',owner:'verifier',guidance:'Inspect the submitted form.',nextAction:'Use the submit key.',
  expectedObservation:'Results include a match.',ifContradicted:'Investigate the query.',evidenceRefs:[file]};
 const corrected=[{...press,value:'Enter'},assertion];
 let calls=0;
 const review=await diagnoseLiveHandoff(path.join(root,'review'),root,req,state,options,async()=>++calls===1?advice:
  {...advice,browserRetry:{diagnosticId:id,steps:corrected}});
 assert.equal(calls,2);assert.equal(review.browserRetry?.entry,'search.html');
 recordSupervisorOrder(state,{request:req,advice:review,ref:'order'});
 assert.equal(supervisorVerificationDecision(state)?.authorization?.supervisorRef,'order');
 const approval={...review.browserRetry!,entry:'search.html',requirementId:'search'};
 assert.throws(()=>reviewedBrowserCheck(plan,approval),/approved browser retry/);
 assert.equal(reviewedBrowserCheck({...plan,checks:[{...check,steps:corrected}]},approval).check.id,'results');
 let attempts=0;
 const reuse=await diagnoseLiveHandoff(path.join(root,'reuse'),root,req,state,options,async input=>{
  if(++attempts===2){assert.ok(input.prompt.includes(rawRef));assert.match(input.prompt,/#detail/);}
  return {...advice,target:{target:'search',verificationRequirementIds:['search'],observation:spec}};
 });
 const recovering=structuredClone(state);
 recordSupervisorOrder(recovering,{request:req,ref:'observation',advice:{...review,browserRetry:undefined,observation:{kind:'file',path:'search.html'},verificationRequirementIds:['search']}});
 assert.ok(pendingSupervisorOrder(recovering)?.advice.observation);
 const afterRead={...recovering,revision:6,history:[...recovering.history,{revision:5,decision:{authorization:{supervisorRef:'observation'}},result:read}]};
 recordSupervisorOrder(afterRead,{request:{...req,revision:6},ref:'scope-only',advice:{...review,browserRetry:undefined,verificationRequirementIds:['search']}});
 const resumed=pendingSupervisorOrder(JSON.parse(JSON.stringify(afterRead)));
 assert.equal(resumed?.ref,'order');
 assert.throws(()=>reviewedBrowserCheck(plan,{...approval,...resumed!.advice.browserRetry}),/approved browser retry/);
 assert.equal(pendingSupervisorOrder({...afterRead,candidateId:'changed'}),undefined);
 assert.equal(reuse.action,'continue');assert.equal(reuse.owner,'controller');assert.equal(reuse.observation,undefined);
 assert.ok(reuse.evidenceRefs.includes(rawRef));assert.match(reuse.nextAction,/#detail/);
 const inspect={revision:3,decision:{kind:'inspect',candidateId},result:{files,contents:{'search.html':source}}};
 const inspectedState={...state,history:[inspect,state.history[1]]};
 const invalid={...advice,browserRetry:{diagnosticId:id,steps:[{action:'setupFixture',selector:'app.__query.prepare',value:'[]',expected:'ready'},assertion]}};
 let callsAfterInspect=0;
 const recover=async(state:any)=>diagnoseLiveHandoff(path.join(root,'inspect-reuse'),root,req,state,options,async input=>{
  if(++callsAfterInspect===2){assert.match(input.prompt,/steps\[0\].*setupFixture.expected/);assert.match(input.prompt,/setupFixture.selector/);}
  return invalid;
 });
 const recovered=await recover(inspectedState);
 assert.equal(recovered.action,'continue');assert.equal(recovered.owner,'controller');assert.equal(recovered.observation,undefined);
 const sourceRef=recovered.evidenceRefs.find(ref=>path.dirname(ref)===path.join(root,'context-facts'));
 assert.ok(sourceRef);const receipt=JSON.parse(await fs.readFile(sourceRef,'utf8'));
 assert.equal(receipt.revision,3);assert.equal(receipt.text,source);assert.equal(receipt.candidateId,candidateId);
 assert.match(recovered.nextAction,/#detail/);
 const stale={...inspect,result:{...inspect.result,contents:{'search.html':'different contents'}}};
 const staleState={...state,history:[stale,state.history[1]]};
 assert.equal(inspectedFileEvidence(staleState,'search.html'),undefined);
 const fresh=await recover(staleState);assert.deepEqual(fresh.observation,spec);assert.equal(fresh.action,'replan');
 const setup={action:'setupFixture',selector:'__searchTools.seed',value:'[]',expected:''};
 const setupPlan={...plan,checks:[{...check,steps:[setup,press,assertion]}]};
 const setupDigest=validatePlan(setupPlan,contract,original);
 const setupBytes=JSON.stringify({...setupPlan,candidateId,planDigest:setupDigest});
 const missing={...row,planDigest:setupDigest,observations:[{...setup,status:'FAIL',error:'Error: page.evaluate: Error: Missing application fixture namespace'}]};
 const missingReport={...report,planDigest:setupDigest,observations:[missing]};
 await fs.writeFile(path.join(dir,'plan.json'),setupBytes);
 await fs.writeFile(file,JSON.stringify(missingReport));
 const fixtureState={...state,history:[{revision:4,decision:{kind:'verify'},result:missingReport}],
  planRecords:[{...bound,environment,planDigest:setupDigest,fileDigest:hash(setupBytes)}]};
 const repair=await diagnoseLiveHandoff(path.join(root,'fixture-mismatch'),root,req,fixtureState,options,async()=>assert.fail('unexpected model call'));
 assert.equal(repair.owner,'executor');assert.ok(repair.evidenceRefs.includes(path.join(snapshot,'source','search.html')));

});
