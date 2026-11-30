import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {checkDiagnosticRedispatch,publishedDiagnosticEvidence,stalledBrowserRoutes,validateBrowserRecovery} from '../../src/orchestration/supervisor-live.js';
import {mergeContract,validateAssignedPlan} from '../../src/acceptance/acceptance.js';
import {repeatedUnobservedTransitions,requireIntermediateObservation,changedAssertionTarget,readFailedPaths,rejectRepeatedPaths} from '../../src/verification/failed-paths.js';

test('first recorded failure blocks unchanged execution even under a new check name or with a different suffix',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-failed-path-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'verifications','1-123');
 await fs.mkdir(dir,{recursive:true});
 const bindings={verificationId:'1-123',candidateId:'c',contractDigest:'contract',planDigest:'p'};
 const step=(action:string,value:string)=>({action,selector:'#app',value,expected:''});
 const start=step('click',''),check=step('assertVisible',''),after=step('press','Enter');
 const browser={id:'flow',method:'browser',timeoutMs:1000,service:{file:'index.html'},steps:[start,check,after]};
 const plan=JSON.stringify({checks:[browser]});
 const observation={...bindings,status:'FAIL',check:'flow',observations:[{action:'openFile'},start,{...check,status:'FAIL'}]};
 await fs.writeFile(path.join(dir,'plan.json'),plan);
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...bindings,status:'FAIL',observations:[observation]}));
 const record={...bindings,environment:'env',fileDigest:createHash('sha256').update(plan).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
 const failures=await readFailedPaths(root,[record],'c','contract','env');
 assert.throws(()=>rejectRepeatedPaths({checks:[{...browser,id:'renamed',steps:[start,check]}]},failures),/through step 2/);
 assert.doesNotThrow(()=>rejectRepeatedPaths({checks:[{...browser,steps:[start,after,check]}]},failures));
 assert.deepEqual(await readFailedPaths(root,[record],'updated','contract','env'),[]);
 assert.deepEqual(await readFailedPaths(root,[record],'c','contract','other'),[]);
});

test('duplicate guard covers executable CLI commands and HTTP requests',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-command-http-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const method of ['command','http']){
  const verificationId=method==='command'?'1-100':'2-200';
  const dir=path.join(root,'verifications',verificationId);
  await fs.mkdir(dir,{recursive:true});
  const bindings={verificationId,candidateId:'c',contractDigest:'contract',planDigest:'p'};
  const get={action:'GET',selector:'/items',value:'',expected:'{"status":200}'};
  const check=method==='command'?{id:'test',method,argv:['node','test.js'],expectedExit:0,expectedStdout:'ok',timeoutMs:1000}:
   {id:'test',method,service:{argv:['node','server.js']},steps:[get,{...get,selector:'/unused'}],timeoutMs:1000};
  const bytes=JSON.stringify({checks:[check]});
  await fs.writeFile(path.join(dir,'plan.json'),bytes);
  const observation={...bindings,check:'test',status:'FAIL',error:'AssertionError',observations:[{method:'GET',status:404}]};
  await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...bindings,status:'FAIL',observations:[observation]}));
  const record={...bindings,environment:'env',fileDigest:createHash('sha256').update(bytes).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
  const failures=await readFailedPaths(root,[record],'c','contract','env');
  const next=method==='http'?{...check,steps:[get]}:check;
  assert.throws(()=>rejectRepeatedPaths({checks:[next]},failures),/repeats the failed execution/);
  const changed=method==='command'?{...check,expectedExit:1}:{...check,steps:[{...get,expected:'{"status":404}'}]};
  assert.equal(changedAssertionTarget({checks:[changed]},failures)?.kind,'changed-assertion-target');
 }
});

test('changing only a failed numeric target requests supervision; a newly observed transition is distinct',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-target-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'verifications','1-123');
 await fs.mkdir(dir,{recursive:true});
 const binding={verificationId:'1-123',candidateId:'c',contractDigest:'contract',planDigest:'p'};
 const start={action:'press',selector:'#board',value:'ArrowLeft',expected:''};
 const target={action:'assertCount',selector:'.occupied',value:'',expected:'3'};
 const browser={id:'flow',method:'browser',timeoutMs:1000,service:{file:'index.html'},steps:[start,target]};
 const bytes=JSON.stringify({checks:[browser]});
 await fs.writeFile(path.join(dir,'plan.json'),bytes);
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...binding,status:'FAIL',observations:[
  {...binding,check:'flow',status:'FAIL',observations:[start,{...target,status:'FAIL'}]}]}));
 const record={...binding,environment:'env',fileDigest:createHash('sha256').update(bytes).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
 const failures=await readFailedPaths(root,[record],'c','contract','env');
 const inspect=(steps:any[])=>changedAssertionTarget({checks:[{...browser,steps}]},failures);
 assert.equal(inspect([start,{...target,expected:'4'}])?.kind,'changed-assertion-target');
 assert.equal(inspect([start,target]),undefined);
 assert.equal(inspect([{...start,value:'ArrowRight'},{...target,expected:'4'}]),undefined);
 assert.equal(inspect([start,{action:'assertText',value:'',selector:'#score',expected:'8'},{...target,expected:'4'}]),undefined);
});

test('a rejected form-search route needs a concrete correction before another verifier retry',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-search-retry-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const original='Search by entering a term and submitting.';
 const contract=mergeContract(undefined,[{id:'search',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
 const check={id:'results',required:true,method:'browser',evidenceKind:'behavior',sourceRefs:['search.html'],sourceQuote:original,
  assertion:{subject:'search',exercise:'submit a term',expected:'display matches'},timeoutMs:2000,service:{file:'search.html'},requirementIds:['search'],
  steps:[{action:'press',selector:'#term',value:'Escape',expected:''},{action:'assertText',selector:'#results',value:'',expected:'match',timeoutMs:1000}]};
 const plan={contractDigest:contract.digest,coverage:'Search results',checks:[check]};
 const diagnosticId='diagnostic-00000000-0000-4000-8000-000000000001',dir=path.join(root,'diagnostics',diagnosticId);
 await fs.mkdir(dir,{recursive:true});
 const receipt={purpose:'DIAGNOSTIC',diagnosticId,candidateId:'fixed',environment:'env',contractDigest:contract.digest,
  planDigest:validateAssignedPlan(plan,contract,original,['search']),requirementIds:['search']};
 const reportRef=path.join(dir,'report.json'),planRef=path.join(dir,'plan.json');
 const report={...receipt,status:'FAIL',unchanged:true,planRef,reportRef,observations:[{...receipt,check:check.id,method:'browser',
  required:true,status:'FAIL',failureKind:'ASSERTION_FAILED',observations:[check.steps[0],{...check.steps[1],status:'FAIL'}]}]};
 await fs.writeFile(planRef,JSON.stringify({...plan,...receipt}));await fs.writeFile(reportRef,JSON.stringify(report));
 const state={originalRequest:original,candidateId:'fixed',planEnvironment:'env',acceptanceContract:contract,
  history:[{result:{...receipt,status:'DIAGNOSTIC_FAIL',reportRef}}]};
 const {paths}=await publishedDiagnosticEvidence(root,state,true);
 assert.equal(paths.length,1);
 assert.deepEqual(stalledBrowserRoutes(paths,undefined),[]);
 const conflict=stalledBrowserRoutes(paths,{priorRevision:1,currentRevision:3,rule:'invalid input',previousDirection:'retry',requirementIds:['search']});
 const advice={action:'replan',owner:'verifier',target:'search',verificationRequirementIds:['search']} as const;
 const review=(steps?:any[])=>validateBrowserRecovery(conflict,{...advice,...steps?{browserRetry:{diagnosticId,steps}}:{}} as any);
 assert.throws(()=>review(),/concrete corrected/);
 assert.throws(()=>review(check.steps),/repeats/);
 assert.throws(()=>review([check.steps[0],{...check.steps[1],timeoutMs:undefined}]),/repeats/);
 review([check.steps[0],{...check.steps[1],timeoutMs:1500}]);
 rejectRepeatedPaths({checks:[{...check,requirementIds:['unrelated']}]},conflict);
 assert.throws(()=>review([{...check.steps[0],value:''},check.steps[1]]),/Missing action value/);
 const corrected=[{...check.steps[0],value:'Enter'},check.steps[1]];
 review(corrected);
 assert.throws(()=>rejectRepeatedPaths({checks:[{...check,id:'renamed'}]},conflict),/repeats/);
 rejectRepeatedPaths({checks:[{...check,steps:corrected}]},conflict);
 assert.deepEqual((await publishedDiagnosticEvidence(root,{...state,planEnvironment:'other'},true)).paths,[]);
 await fs.writeFile(planRef,JSON.stringify({...plan,...receipt,checks:[{...check,steps:corrected}]}));
 assert.deepEqual((await publishedDiagnosticEvidence(root,state,true)).paths,[]);
});

test('form diagnostics retain bound evidence and distinguish an input from its effect',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-form-history-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const original='Submit a form and display its receipt.';
 const contract=mergeContract(undefined,[{id:'submit',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
 const state={candidateId:'candidate',planEnvironment:'env',acceptanceContract:contract,originalRequest:original,history:[] as any[]};
 const before={action:'assertText',selector:'#status',value:'',expected:'draft'};
 const final={...before,expected:'sent'};
 const click={action:'click',selector:'#submit',value:'',expected:''};
 const confirmed={action:'assertVisible',selector:'#confirmation',value:'',expected:'true'};
 async function publish(n:number,input:typeof click,status:'PASS'|'FAIL'){
  const diagnosticId='diagnostic-00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const dir=path.join(root,'diagnostics',diagnosticId),reportRef=path.join(dir,'report.json'),planRef=path.join(dir,'plan.json');
  const check={id:'submit-'+n,method:'browser',required:true,evidenceKind:'behavior',sourceRefs:['form.html'],sourceQuote:original,
   assertion:{subject:'form',exercise:'submit',expected:'sent'},timeoutMs:5000,service:{file:'form.html'},requirementIds:['submit'],steps:[before,input,final]};
  const plan={checks:[check],coverage:original,contractDigest:contract.digest};
  const bound={purpose:'DIAGNOSTIC',candidateId:'candidate',environment:'env',contractDigest:contract.digest,diagnosticId,
   requirementIds:['submit'],planDigest:validateAssignedPlan(plan,contract,original,['submit'])};
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(planRef,JSON.stringify({...plan,...bound}));
  const report={...bound,status,unchanged:true,planRef,reportRef,observations:[{...bound,required:true,method:'browser',check:check.id,status,
   failureKind:status==='FAIL'?'ASSERTION_FAILED':undefined,observations:[{...before,actual:'draft'},input,{...final,status,actual:status==='FAIL'?'draft':'sent'}]}]};
  await fs.writeFile(reportRef,JSON.stringify(report));state.history.push({result:{...bound,reportRef,status:'DIAGNOSTIC_'+status}});
  return reportRef;
 }
 const first=await publish(1,click,'PASS');
 state.history.push(...Array.from({length:8},()=>({result:{purpose:'OBSERVATION'}})));
 const evidence=await publishedDiagnosticEvidence(root,state,true);
 const request={verificationRequirementIds:['submit'],evidenceRefs:[first]};
 assert.throws(()=>checkDiagnosticRedispatch(request,evidence.requirements,state),/already have passing/);
 checkDiagnosticRedispatch({...request,diagnosticGap:'Observe the confirmation identifier after a second submission.'},evidence.requirements,state);
 checkDiagnosticRedispatch({...request,verificationRequirementIds:[]},evidence.requirements,state);
 assert.deepEqual((await publishedDiagnosticEvidence(root,{...state,planEnvironment:'changed'})).requirements,{});
 await publish(2,click,'FAIL');
 await publish(3,{action:'press',selector:'#name',value:'Enter',expected:''},'FAIL');
 const latest=await publishedDiagnosticEvidence(root,state,true),route=latest.paths.at(-1)!;
 assert.deepEqual(repeatedUnobservedTransitions([route],latest.paths),[route]);
 checkDiagnosticRedispatch(request,latest.requirements,state);
 assert.throws(()=>requireIntermediateObservation([before,click,final],route.outcome!),/intermediate effect/);
 assert.throws(()=>requireIntermediateObservation([before,confirmed,click,confirmed,final],route.outcome!),/intermediate effect/);
 assert.throws(()=>requireIntermediateObservation([before,click,{action:'captureText',selector:'#notice',expected:''},final],route.outcome!),/intermediate effect/);
 requireIntermediateObservation([before,click,confirmed,final],route.outcome!);
 requireIntermediateObservation([before,click,confirmed],route.outcome!);
});
