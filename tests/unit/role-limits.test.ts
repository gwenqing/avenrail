import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {defaultRoleSeconds,legacyRoleSeconds,resolveRoleSeconds,parseRoleSeconds,applyRoleSeconds,describeRoleFailure} from '../../src/agents/role-limits.js';
import {prepareRoleCall} from '../../src/agents/role-runner.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';

test('new tasks have a usable controller budget; partial overrides preserve other roles',()=>{
 assert.deepEqual(resolveRoleSeconds(undefined,undefined),{controller:300,executor:600,verifier:300});
 assert.deepEqual(resolveRoleSeconds(undefined,{controller:600}),{controller:600,executor:600,verifier:300});
 assert.deepEqual(defaultRoleSeconds,{controller:300,executor:600,verifier:300});
});
test('CLI role flags validate missing, duplicate, zero and nonfinite values',()=>{
 assert.equal(parseRoleSeconds(['--max-seconds','7200']),undefined);
 assert.deepEqual(parseRoleSeconds(['--controller-seconds','600','--verifier-seconds','450']),{controller:600,verifier:450});
 for(const args of [['--controller-seconds'],['--controller-seconds','--executor-seconds','60'],['--controller-seconds','1','--controller-seconds','2'],...['0','-1','NaN','Infinity','bad'].map(v=>['--verifier-seconds',v])])assert.throws(()=>parseRoleSeconds(args));
 assert.throws(()=>resolveRoleSeconds(undefined,{other:12} as any),/Unknown/);
});
test('resume explicitly changes role time without resetting deadline, counters or failures',()=>{
 const state:any={revision:2,startedAt:1,deadline:7200000,limits:{decisions:64,work:24,roleSeconds:{...legacyRoleSeconds}},decisions:0,controllerCalls:1,calls:[{status:'DEADLINE'}],history:[{error:'prior failure'}],candidateId:'candidate'};
 const before=structuredClone(state);
 const same=resolveRoleSeconds(state.limits.roleSeconds,undefined);applyRoleSeconds(state,same,true);assert.equal(state.limitChanges,undefined);
 applyRoleSeconds(state,resolveRoleSeconds(state.limits.roleSeconds,{controller:600}),true);
 assert.deepEqual(state.limits.roleSeconds,{controller:600,executor:600,verifier:180});assert.deepEqual(state.limitChanges[0].previous,before.limits.roleSeconds);assert.equal(state.limitChanges[0].next.controller,600);
 for(const key of ['deadline','startedAt','decisions','controllerCalls','calls','history','candidateId'])assert.deepEqual(state[key],before[key]);
 assert.equal(state.limits.decisions,64);assert.equal(state.limits.work,24);
});
test('legacy checkpoints keep old role defaults without an explicit override',()=>{
 const state:any={revision:1,limits:{decisions:24,work:12}};
 applyRoleSeconds(state,resolveRoleSeconds(legacyRoleSeconds,undefined),true);
 assert.deepEqual(state.limits.roleSeconds,legacyRoleSeconds);assert.equal(state.limitChanges,undefined);
});
test('prepared native deadlines honor explicit limits and remain capped by total deadline',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-role-budget-'));const project=path.join(root,'project');await fs.mkdir(project);
 try{
  const started=Date.now();const base={root,work:root,project,prompt:'Fixture only',sandbox:'read-only' as const,planSchema:{},signal:new AbortController().signal,metrics:createRuntimeMetrics(undefined),roleSeconds:resolveRoleSeconds(undefined,{controller:600})};
  const first=await prepareRoleCall({...base,index:1,role:'controller',deadline:started+7200000});
  assert.equal(first.limitSeconds,600);assert.ok(first.request.deadline>=started+600000);assert.ok(first.request.deadline<=Date.now()+600000);
  const deadline=Date.now()+500;const capped=await prepareRoleCall({...base,index:2,role:'controller-format',deadline});assert.equal(capped.request.deadline,deadline);
  const verifier=await prepareRoleCall({...base,index:3,role:'coverage',deadline:Date.now()+7200000});assert.equal(verifier.limitSeconds,300);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('executor relative writes land in the captured project and scratch stays outside it',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-executor-root-'));
 try {
  const work=path.join(root,'workspace'),project=path.join(work,'project');
  for(const index of [1,2]){
   const call=await prepareRoleCall({root:path.join(root,'run'),work,project,index,role:'executor',
    prompt:'Implement the requested module.',sandbox:'workspace-write',planSchema:{},signal:new AbortController().signal,
    metrics:createRuntimeMetrics(undefined),roleSeconds:resolveRoleSeconds(undefined,undefined),deadline:Infinity});
   assert.equal(call.request.work,project);
   assert.equal(call.request.scratch,path.join(root,'run','model-scratch',String(index)));
   const file=path.join(call.request.work,'module.txt');
   if(index===2)assert.equal(await fs.readFile(file,'utf8'),'1');
   await fs.writeFile(file,String(index));
   assert.deepEqual(await fs.readdir(work),['project']);
   assert.deepEqual(await fs.readdir(project),['module.txt']);
  }
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('role timeout and total deadline produce distinct actionable diagnostics',()=>{
 const base={role:'controller',status:'DEADLINE',limitSeconds:90,callDeadline:90000,totalDeadline:7200000,rawRef:'/record/summary.json'};
 const role=describeRoleFailure(base);assert.equal(role.category,'ROLE_TIMEOUT');assert.match(role.necessaryCondition,/--controller-seconds/);assert.match(role.necessaryCondition,/--max-seconds changes only/);
 const total=describeRoleFailure({...base,totalDeadline:90000});assert.equal(total.category,'TASK_DEADLINE');assert.match(total.necessaryCondition,/resume does not extend/);
 const auth=describeRoleFailure({...base,status:'BLOCKED',nativeFailure:{category:'AUTH',necessaryCondition:'Restore native login'}});assert.equal(auth.category,'AUTH');assert.equal(auth.necessaryCondition,'Restore native login');
});
test('actual CLI wiring forwards role overrides to run and resume; invalid flags never start a task',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/role-cli.mjs',import.meta.url));
 const run=(args:string[])=>{const r=spawnSync(process.execPath,['--no-warnings','--experimental-vm-modules',fixture,...args],{encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
 const first=run(['run','--prompt','Fixture task','--controller-seconds','600','--executor-seconds','1200']);assert.deepEqual(first.captures[0].roleSeconds,{controller:600,executor:1200});
 const resumed=run(['resume','fixture-run','--controller-seconds','600']);assert.equal(resumed.captures[0].resumeId,'fixture-run');assert.deepEqual(resumed.captures[0].roleSeconds,{controller:600});
 const bad=run(['run','--prompt','Fixture task','--controller-seconds','0']);assert.deepEqual(bad.captures,[]);assert.equal(bad.exitCode,4);assert.match(bad.messages[0].error,/positive finite/);assert.match(bad.messages[1].reason,/positive finite/);
 const unlimited=run(['run','--prompt','Fixture task','--unlimited','--executor','claude','--model','sonnet']);
 assert.equal(unlimited.captures[0].unlimited,true);
 assert.equal(unlimited.captures[0].executor,'claude');
 assert.equal(unlimited.captures[0].model,'sonnet');
 assert.equal(unlimited.captures[0].supervised,true);
 const supervised=run(['run','--prompt','Fixture task','--supervisor-model','gpt-6-luna','--stall-seconds','120']);
 assert.equal(supervised.captures[0].supervisorModel,'gpt-6-luna');assert.equal(supervised.captures[0].stallSeconds,120);
 assert.equal(run(['run','--prompt','Fixture task','--no-supervisor']).captures[0].supervised,undefined);
 const reset=run(['resume','fixture-run','--unlimited','--model','default']);
 assert.equal(reset.captures[0].unlimited,true);
 assert.equal(reset.captures[0].model,null);
 assert.equal(run(['run','--prompt','Fixture task','--model','--unlimited']).exitCode,4);
});

test('verifier relative output lands in plan scratch and its input snapshot remains readable',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-verifier-cwd-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'source');
 await fs.mkdir(project);
 await fs.writeFile(path.join(project,'north.txt'),'NORTH_READY\n');
 for(const [index,readRoots] of [undefined,[]].entries()){
  const call=await prepareRoleCall({root:path.join(root,'run'),work:path.join(root,'workspace'),project,index:index+1,
   role:'verifier',prompt:'Inspect the file',sandbox:'read-only',planSchema:{},readRoots,deadline:Infinity,
   signal:new AbortController().signal,metrics:createRuntimeMetrics(undefined),roleSeconds:defaultRoleSeconds});
  const snapshot=path.join(call.modelWork,'project');
  assert.ok(call.request.readRoots.includes(snapshot));
  const child=spawnSync(process.execPath,['-e',"require('fs').writeFileSync('plan.json',require('fs').readFileSync(process.argv[1]))",path.join(snapshot,'north.txt')],{cwd:call.request.work});
  assert.equal(child.status,0,child.stderr?.toString());
  assert.equal(await fs.readFile(path.join(call.scratch,'plan.json'),'utf8'),'NORTH_READY\n');
  assert.deepEqual(await fs.readdir(call.modelWork),['project']);
 }
});
