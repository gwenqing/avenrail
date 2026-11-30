import assert from 'node:assert/strict';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {mergeContract,validatePlan} from '../../src/acceptance/acceptance.js';
import {collectRoleDraft,prepareRoleCall,readRoleOutput} from '../../src/agents/role-runner.js';
import {defaultRoleSeconds} from '../../src/agents/role-limits.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';
import {executeVerification,verificationIntentDigest} from '../../src/verification/verification.js';
import {digest,fileManifest} from '../../src/workspace/project.js';

test('a submitted partial plan can be executed for its exact diagnostic scope without another planner call',async t=>{
 const original='Print alpha for A. Print beta for B.';
 const contract=mergeContract(undefined,[
  {id:'A',text:'Print alpha for A.',sourceQuote:'Print alpha for A.',evidenceKind:'behavior'},
  {id:'B',text:'Print beta for B.',sourceQuote:'Print beta for B.',evidenceKind:'behavior'}
 ],original);
 const plan=(id:string)=>({contractDigest:contract.digest,coverage:'Checks mode A',reuseGuards:[],checks:[{
  id,requirement:'Print alpha for A.',sourceQuote:'Print alpha for A.',requirementIds:['A'],sourceRefs:['entry.mjs'],
  evidenceKind:'behavior',required:true,method:'command',argv:[process.execPath,'entry.mjs','A'],
  assertion:{subject:'CLI output',exercise:'Run mode A',expected:'alpha'},
  expectedExit:0,expectedStdout:'alpha',timeoutMs:5000,service:null,steps:[]
 }]});
 assert.throws(()=>validatePlan(plan('submitted-a'),contract,original),/Required acceptance evidence missing: B/);
 const decision={request:'Check mode A',expectedObservation:'Mode A prints alpha',verificationRequirementIds:['A']};
 for(const scenario of ['confirmed','tampered','unconfirmed','legacy'] as const)await t.test(scenario,async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-submitted-diagnostic-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'project');await fs.mkdir(project);
  await fs.writeFile(path.join(project,'entry.mjs'),"console.log(process.argv[2] === 'A' ? 'alpha' : 'beta');\n");
  const before=await fileManifest(project),candidateId=digest(JSON.stringify(before)),environment='fixture-env';
  const signal=new AbortController().signal,deadline=Date.now()+20000,metrics=createRuntimeMetrics(undefined);
  const prepared=await prepareRoleCall({root,work:root,project,index:1,role:'verifier',prompt:original,
   sandbox:'read-only',planSchema:{},deadline,signal,metrics,roleSeconds:defaultRoleSeconds});
  const bytes=JSON.stringify(plan('submitted-a'));
  await fs.writeFile(path.join(prepared.scratch,'plan.json'),bytes);
  let ref=path.join(prepared.dir,'plan-artifact.json');
  if(scenario==='unconfirmed'){
   const stopped:import('../../src/backends/types.js').NativeResult={status:'DEADLINE',work:root,stopConfirmed:true};
   await collectRoleDraft(prepared,stopped,candidateId);
   assert.ok(stopped.planDraft);ref=stopped.planDraft.path;
   await assert.rejects(fs.access(path.join(prepared.dir,'plan-artifact.json')),{code:'ENOENT'});
  }else{
   assert.equal(await readRoleOutput(prepared,'{"planFile":"plan.json"}'),bytes);
  }
  const receipt={candidateId,contractDigest:contract.digest,environment,...(scenario==='legacy'?{}:{intentDigest:verificationIntentDigest(decision)}),sha256:digest(await fs.readFile(ref)),ref};
  if(scenario==='tampered')await fs.appendFile(ref,' ');
  const run=commandRunner({work:root,deadline:()=>deadline,signal,onStop:()=>{},logDir:path.join(root,'command-logs')});
  let plannerCalls=0,executions=0;
  const result=await executeVerification({
   state:{candidateId,acceptanceContract:contract,revision:1,deadline,inputManifest:null,
    trustedVerificationEvidence:[],planRecords:[],planEnvironment:environment},
   root,work:root,project,productRoot:root,prompt:original,before,submittedPlans:[receipt],
   d:decision,prepared:{platformObservations:[]},
   model:async role=>{assert.equal(role,'verifier');plannerCalls++;return JSON.stringify(plan('fresh-a'));},
   command:async(argv,cwd,timeout)=>{
    assert.deepEqual(argv,[process.execPath,'entry.mjs','A']);executions++;
    return run({argv,cwd,timeoutMs:timeout,network:'none'});
   },
   verificationContext:()=>({}),lastModelWork:()=>prepared.modelWork,knownRawRefs:()=>[],
   onStop:()=>{},isStopped:()=>true,signal,metrics,
  });
  assert.equal(result.kind,'diagnostic');
  if(result.kind!=='diagnostic')throw Error('Expected an isolated diagnostic result');
  const report=result.diagnostic;
  assert.equal(plannerCalls,scenario==='confirmed'?0:1);
  assert.equal(executions,1);
  assert.deepEqual(report.submittedPlan,scenario==='confirmed'?receipt:null);
  assert.equal(report.status,'PASS');assert.deepEqual(report.requirementIds,['A']);
  const observations=report.observations.filter((o:any)=>o.required===true);
  assert.equal(observations.length,1);assert.equal(observations[0].stdout,'alpha\n');
  assert.equal(observations[0].check,scenario==='confirmed'?'submitted-a':'fresh-a');
  assert.equal(report.candidateId,candidateId);assert.equal(report.contractDigest,contract.digest);
  assert.equal(path.dirname(path.dirname(report.reportRef)),path.join(root,'diagnostics'));
  assert.deepEqual(JSON.parse(await fs.readFile(report.reportRef,'utf8')),JSON.parse(JSON.stringify(report)));
  assert.ok(!('reusablePlan' in result));assert.ok(!('verificationId' in report));
 });
});


test('changing what the Controller wants to observe reruns planning on the same candidate and registered scope',async t=>{
 const original='Open the app and use the arrow keys.';
 const contract=mergeContract(undefined,[
  {id:'interaction',text:original,sourceQuote:original,evidenceKind:'behavior'},
  {id:'delivery',text:'Open the app',sourceQuote:'Open the app',evidenceKind:'artifact'},
 ],original);
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-observation-intent-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project');await fs.mkdir(project);
 await fs.writeFile(path.join(project,'entry.mjs'),[
  "import {PassThrough} from 'node:stream';","import {emitKeypressEvents} from 'node:readline';",
  "const input=new PassThrough(); emitKeypressEvents(input); let pos=0;",
  "input.on('keypress',(_char,key)=>{if(key.name==='right')pos++;if(key.name==='left')pos--;});",
  "if(process.argv[2]==='right')input.write(Buffer.from([27,91,67]));",
  "if(process.argv[2]==='left')input.write(Buffer.from([27,91,68]));",
  "console.log('position='+pos);",
 ].join('\n'));
 const before=await fileManifest(project),candidateId=digest(JSON.stringify(before)),environment='fixture-env';
 const signal=new AbortController().signal,metrics=createRuntimeMetrics(undefined),deadline=Date.now()+30000;
 const runs:string[]=[],planners:string[]=[];
 const receipts: {candidateId:string;contractDigest:string;environment:string;ref:string;sha256:string;intentDigest?:string}[]=[];
 const run=commandRunner({work:root,deadline:()=>deadline,signal,onStop:()=>{},logDir:path.join(root,'command-logs')});
 async function verify(request:string,expectedObservation:string|undefined,mode:'load'|'right'|'left',useReceipt=true){
  const decision={request,expectedObservation,verificationRequirementIds:['interaction']};
  const expected='position='+({load:0,right:1,left:-1}[mode]);
  const result=await executeVerification({root,work:root,project,productRoot:root,prompt:original,before,d:decision,
   state:{candidateId,acceptanceContract:contract,revision:1,deadline,inputManifest:null,trustedVerificationEvidence:[],planRecords:[],planEnvironment:environment},
   submittedPlans:useReceipt?receipts:[],prepared:{platformObservations:[]},signal,metrics,
   verificationContext:()=>({}),lastModelWork:()=>project,knownRawRefs:()=>[],isStopped:()=>true,onStop:()=>{},
   model:async(role,prompt,_sandbox,_schema,_thread,intent)=>{
    assert.equal(role,'verifier');assert.ok(prompt.includes(request));
    if(expectedObservation)assert.ok(prompt.includes('Controller expected observation: '+expectedObservation));
    assert.equal(intent,verificationIntentDigest(decision));planners.push(mode);
    const bytes=JSON.stringify({contractDigest:contract.digest,coverage:'Observe '+mode,reuseGuards:[],checks:[{
     id:'observe-'+mode,requirement:original,sourceQuote:original,requirementIds:['interaction'],sourceRefs:['entry.mjs'],
     evidenceKind:'behavior',required:true,method:'command',argv:[process.execPath,'entry.mjs',mode],expectedExit:0,expectedStdout:expected,
     assertion:{subject:'position',exercise:mode,expected},timeoutMs:5000,steps:[],service:null,
    }]});
    const prepared=await prepareRoleCall({root,work:root,project,index:receipts.length+1,role:'verifier',prompt,sandbox:'read-only',
     planSchema:{},deadline,signal,metrics,roleSeconds:defaultRoleSeconds});
    await fs.writeFile(path.join(prepared.scratch,'plan.json'),bytes);
    const output=await readRoleOutput(prepared,'{"planFile":"plan.json"}');
    receipts.push({candidateId,contractDigest:contract.digest,environment,ref:path.join(prepared.dir,'plan-artifact.json'),sha256:digest(output),intentDigest:intent});
    return output;
   },
   command:async(argv,cwd,timeout)=>{
    runs.push(argv[2]);
    return run({argv,cwd,timeoutMs:timeout,network:'none'});
   },
  });
  assert.equal(result.kind,'diagnostic');if(result.kind!=='diagnostic')throw Error('Expected diagnostic');
  assert.equal(result.diagnostic.status,'PASS');assert.equal(result.diagnostic.observations[0].stdout.trim(),expected);
  return result.diagnostic;
 }
 const request='Observe the current position, using the right arrow if an input is needed.';
 const loaded=await verify(request,'Initial position is zero.','load');
 const moved=await verify(request,'After the requested arrow, the position changes.','right');
 assert.notEqual(moved.intentDigest,loaded.intentDigest);assert.notEqual(moved.planDigest,loaded.planDigest);
 assert.equal(moved.submittedPlan,null);
 const cached=await verify(request,'After the requested arrow, the position changes.','right',false);
 assert.equal(cached.planDigest,moved.planDigest);assert.notEqual(cached.diagnosticId,moved.diagnosticId);
 assert.notEqual(cached.observations[0].stdoutFile,moved.observations[0].stdoutFile);
 assert.equal(await fs.readFile(cached.observations[0].stdoutFile,'utf8'),cached.observations[0].stdout);
 const changedRequest=await verify('Exercise the left arrow.', 'After the requested arrow, the position changes.','left');
 assert.notEqual(changedRequest.intentDigest,moved.intentDigest);assert.equal(changedRequest.submittedPlan,null);
 const exact=await verify(request,'Initial position is zero.','load');
 assert.equal(exact.submittedPlan?.intentDigest,loaded.intentDigest);assert.notEqual(exact.diagnosticId,loaded.diagnosticId);
 await verify(request,undefined,'right');await verify(request,undefined,'right');
 assert.deepEqual(planners,['load','right','left','right','right']);
 assert.deepEqual(runs,['load','right','right','left','load','right','right']);
});
