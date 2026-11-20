import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {saveCheckpoint,restoreWorkspace,extendBudget} from '../../src/state/checkpoint.js';
import {readOnlyRetry,VerificationRetryProgress} from '../../src/orchestration/recovery.js';
import {loadTaskEnvironment} from '../../src/runtime/task-environment.js';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {buildBatchedPlan,applyPlanGroupSize} from '../../src/acceptance/plan-batches.js';
import {disableExternalTools} from '../../src/agents/native-tools.js';

test('lost workspace restores only a confirmed, hash-verified checkpoint and clears stale sessions',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-durable-'));
 try{
  const work=path.join(root,'work'),project=path.join(work,'project');await fs.mkdir(project,{recursive:true});
  await fs.writeFile(path.join(project,'app.txt'),'retained source');await fs.writeFile(path.join(project,'.env'),'SECRET=must-not-export');
  const saved=await saveCheckpoint(root,project),state={root,stopConfirmed:true,durableCheckpoint:saved,executorSession:{id:'old'},executorThread:'old'};
  await fs.rename(work,work+'-old');await restoreWorkspace(state,work);
  assert.equal(await fs.readFile(path.join(project,'app.txt'),'utf8'),'retained source');assert.equal(state.executorSession,undefined);
  await assert.rejects(fs.stat(path.join(project,'.env')),{code:'ENOENT'});
  await fs.rm(work,{recursive:true});await assert.rejects(restoreWorkspace({...state,stopConfirmed:false},work),/unconfirmed/);
  await fs.writeFile(path.join(root,'checkpoints',saved.id,'source/app.txt'),'tampered');await assert.rejects(restoreWorkspace(state,work),/changed/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('explicit additional budget retains identity, original cutoff, spent calls and failures',()=>{
 const state:any={id:'same',status:'DEADLINE',stopConfirmed:true,deadline:Date.now()-1000,limits:{decisions:24,work:12},calls:[{status:'DEADLINE'}],history:[{error:'original'}]};
 const before=structuredClone(state);extendBudget(state,30,5,2);
 assert.equal(state.id,before.id);assert.equal(state.originalDeadline,before.deadline);assert.ok(state.deadline>Date.now());
 assert.deepEqual(state.calls,before.calls);assert.deepEqual(state.history,before.history);assert.equal(state.limits.decisions,29);assert.equal(state.limits.work,14);
 assert.equal(state.budgetExtensions.length,1);assert.throws(()=>extendBudget({...state,status:'SUCCESS'},30),/unfinished/);
});
test('read-only transport failures retry within bounds; writers, auth failures and cancellation do not',()=>{
 const base={role:'controller',status:'BLOCKED',category:'PROTOCOL',stopConfirmed:true,attempt:0,remainingMs:10000,aborted:false};
 assert.equal(readOnlyRetry(base),true);assert.equal(readOnlyRetry({...base,attempt:2}),false);
 for(const patch of [{role:'executor'},{category:'AUTH'},{category:'QUOTA'},{stopConfirmed:false},{aborted:true},{remainingMs:0}])assert.equal(readOnlyRetry({...base,...patch}),false);
});
test('scoped calls disable every enumerated MCP without copying sensitive configuration',()=>{
 const args=disableExternalTools([{name:'browser',enabled:true,headers:{Authorization:'SECRET'}},{name:'node_repl',enabled:false}]);
 assert.deepEqual(args,['-c','mcp_servers.browser={command="/usr/bin/false",enabled=false}']);
 assert.throws(()=>disableExternalTools([{name:'ambiguous.name'}]),/unsupported/);
 assert.equal(JSON.stringify(args).includes('SECRET'),false);assert.throws(()=>disableExternalTools({servers:[]}),/Invalid/);
});
test('explicit task environment rejects host-control variables and preserves literal values',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-env-'));const file=path.join(root,'env');
 try{await fs.writeFile(file,"APP_TEXT='literal $HOME value'\nDB_PORT=5432\n");const env=await loadTaskEnvironment(file);assert.equal(env.values.APP_TEXT,'literal $HOME value');assert.equal(env.values.DB_PORT,'5432');
 for(const name of ['NODE_OPTIONS','PATH','OPENAI_API_KEY','CODEX_HOME']){await fs.writeFile(file,name+'=forbidden');await assert.rejects(loadTaskEnvironment(file),/reserved/);}
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('batched plans retain valid groups, repair only failed group, and never reuse observations',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-plans-'));const original=Array.from({length:20},(_,i)=>'Requirement '+i+'.').join('\n');
 const requirements=Array.from({length:20},(_,i)=>({id:'R'+i,text:'Requirement '+i+'.',sourceQuote:'Requirement '+i+'.',evidenceKind:'behavior'}));
 const contract=mergeContract(undefined,requirements,original);let generated=0;
 const generate=async(group:any)=>{generated++;return {contractDigest:contract.digest,coverage:'fixture',reuseGuards:[],checks:group.requirements.map((r:any,index:number)=>({id:r.id,...(index?{dependsOn:[group.requirements[index-1].id]}:{phase:'preparation'}),requirement:r.text,sourceQuote:r.sourceQuote,sourceRefs:['app.js'],requirementIds:[r.id],evidenceKind:'behavior',assertion:{subject:'app',exercise:'call',expected:'result'},method:'command',required:true,argv:['node','app.js'],expectedExit:0,expectedStdout:'OK',timeoutMs:1000,service:null,steps:[]}))};};
 try{const input={root,candidateId:'candidate',environment:'environment',contract,original,failedCheckIds:[],generate};const first=await buildBatchedPlan(input);assert.equal(generated,2);assert.equal(first.checks.length,20);assert.deepEqual(first.checks.find((c:any)=>c.id==='g1-R17')?.dependsOn,['g1-R16']);
  assert.deepEqual(await buildBatchedPlan(input),first);assert.equal(generated,2);
  await buildBatchedPlan({...input,failedCheckIds:['g1-R19']});assert.equal(generated,3);
  assert.equal('observations' in first,false);
  const smaller=await buildBatchedPlan({...input,groupSize:4});assert.equal(generated,8);
  assert.equal(smaller.checks.length,20);assert.equal(new Set(smaller.checks.flatMap((c:any)=>c.requirementIds)).size,20);
  await buildBatchedPlan({...input,groupSize:4});assert.equal(generated,8);
  await assert.rejects(buildBatchedPlan({...input,groupSize:0}),/group size/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('explicit planning group change records the limit without extending time or dropping scope',()=>{
 const state:any={revision:4,deadline:12345,limits:{decisions:64,work:24},history:[{failure:'ROLE_TIMEOUT'}],acceptanceContract:{requirements:['all original scope']}};
 applyPlanGroupSize(state,4,true);assert.equal(state.limits.planGroupSize,4);assert.equal(state.deadline,12345);
 assert.deepEqual(state.acceptanceContract.requirements,['all original scope']);assert.equal(state.history.length,1);assert.equal(state.limitChanges[0].previous,16);assert.equal(state.limitChanges[0].next,4);
 for(const n of [0,17,1.5,NaN])assert.throws(()=>applyPlanGroupSize(state,n,true),/plan-group-size/);
});

test('unlimited verification detects alternating errors across inspections and renamed checks',()=>{
 const progress=new VerificationRetryProgress();
 const retry=(result:any,kind='verify',candidate='c',contract='contract')=>progress.observe(candidate,contract,kind,result);
 const fail=(id:string,requirement:string)=>({status:'FAIL',observations:[{required:true,check:id,candidateId:'c',contractDigest:'contract',requirementIds:[requirement],method:'command',status:'FAIL'}]});
 assert.equal(retry({status:'ERROR',error:'invalid plan'}),0);
 assert.equal(retry(fail('one','r1')),0);
 assert.equal(retry({status:'ERROR',error:'different diagnostic'}),1);
 assert.equal(retry({},'inspect'),undefined);
 assert.equal(retry(fail('renamed','r1')),2);
 assert.equal(retry(fail('other','r2')),0);
 assert.equal(retry({status:'PASS'}),undefined);
 assert.equal(retry({status:'ERROR'}),0);
 assert.equal(retry({status:'ERROR'},'verify','changed'),0);
 assert.equal(retry({status:'ERROR'},'verify','changed','extended'),0);
});
