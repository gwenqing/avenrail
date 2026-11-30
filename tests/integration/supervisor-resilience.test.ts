import {stageTestRuntime} from '../fixtures/test-runtime.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {SupervisorProgress} from '../../src/orchestration/supervisor-progress.js';
import {watchSupervisorCall} from '../../src/orchestration/supervisor-watchdog.js';
import {runSupervisedWorker} from '../../src/orchestration/supervisor.js';
import {canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';

const tool=(value:string)=>({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:0,command:'date',aggregated_output:value}});
test('call churn, timestamp tool output and renamed repeated checks cannot hide a task outcome stall',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);
 const o={requirementIds:['r'],candidateId:'same',contractDigest:'scope',evidenceKind:'behavior',method:'http',status:'FAIL'};
 for(now=0;now<=1500;now+=100){
  p.state({revision:now,candidateId:'same',acceptanceContract:{digest:'scope'},activity:{phase:'verify',call:now}});
  p.activeCall(now+'-verifier');p.event(tool(String(now)));
  p.observations(now+'-verification',[{...o,check:'renamed-'+now,planDigest:'new-'+now}]);
 }
 const s=p.snapshot(500,1500);assert.equal(s.stalled,true);assert.equal(s.reason,'outcome-stall');assert.ok(s.idleMs<500);
});
test('new content and changed requirement-bound evidence extend the outcome window, repeats do not',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);
 p.state({candidateId:'a'});now=1200;p.state({candidateId:'b'});
 now=2000;assert.equal(p.snapshot(5000,1500).stalled,false);
 const o={check:'c',requirementIds:['r'],candidateId:'b',contractDigest:'scope',evidenceKind:'behavior',method:'http',status:'FAIL'};
 p.observations('v1',[o]);now=3000;p.observations('v2',[{...o,status:'PASS'}]);
 now=4300;assert.equal(p.snapshot(5000,1500).stalled,false);
 now=4500;p.observations('v3',[{...o,status:'PASS'}]);assert.equal(p.snapshot(5000,1500).reason,'outcome-stall');
});

async function nativeFixture(t:any,mode:string,write=false,deadlineMs?:number,cancel=false){
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-watchdog-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const cli=path.join(root,'native-fixture');
 await fs.copyFile(path.join(canonicalRuntime,'tests/fixtures/supervisor-native-stall.mjs'),cli);await fs.chmod(cli,0o700);
 const host=await stageTestRuntime(path.join(root,'host'));
 const script=path.join(root,'driver.mjs');
 await fs.writeFile(script,`
import {supervisorAgent} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor-runtime.ts')).href)};
const abort=new AbortController();
const timer=${cancel?'setTimeout(()=>abort.abort(),800)':'undefined'};
try{
 const value=await supervisorAgent({directory:${JSON.stringify(path.join(root,'call'))},work:${JSON.stringify(path.join(root,'work'))},readRoots:[],prompt:'fixture',schema:{type:'object'},backend:'codex',model:'fixture',write:${write},deadline:${deadlineMs?'Date.now()+'+deadlineMs:'Infinity'},signal:abort.signal,stallMs:1000,maxMs:2500});
 console.log(JSON.stringify({value}));
}catch(e){console.log(JSON.stringify({error:String(e)}));}
finally{clearTimeout(timer);}
`);
 const child=spawn(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),script],{
  cwd:root,env:{...process.env,AVENRAIL_CODEX_PATH:cli,AVENRAIL_FIXTURE_HOME:root,AVENRAIL_FIXTURE_MODE:mode},stdio:['ignore','pipe','pipe']});
 let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
 const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 assert.equal(code,0,err);const result=JSON.parse(out.trim());
 const count=Number(await fs.readFile(path.join(root,'count'),'utf8'));
 for(let i=1;i<=count;i++){
  const pid=Number(await fs.readFile(path.join(root,'pid-'+i),'utf8'));assert.throws(()=>process.kill(pid,0),/ESRCH/);
 }
 const watchdog=JSON.parse(await fs.readFile(path.join(root,'call/watchdog.json'),'utf8'));
 return {root,count,result,watchdog};
}
test('actual native diagnostic hangs despite stderr traffic, is cleaned up, then recovers on one read-only retry',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'recover');assert.equal(r.count,2,JSON.stringify(r.result));assert.deepEqual(r.result.value,{ok:true},JSON.stringify(r.result));
 assert.equal(r.watchdog.reason,'execution-stall');assert.equal(r.watchdog.stopConfirmed,true);
 const attempts=JSON.parse(await fs.readFile(path.join(r.root,'call/attempts.json'),'utf8'));assert.equal(attempts.length,2);
 assert.equal(attempts[1].status,'GENERATED');
});
test('persistent native diagnostic failure stops after two attempts even with unlimited task time',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'noise');assert.equal(r.count,2);assert.match(r.result.error,/execution-stall/);
});
test('an isolated repair write is not automatically replayed by the model-call watchdog',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'noise',true);assert.equal(r.count,1);assert.match(r.result.error,/execution-stall/);
});
test('successful tools cannot keep supervisor diagnosis alive beyond its independent call deadline',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'tools',true);assert.equal(r.count,1);assert.match(r.result.error,/call-deadline/);
});
test('native auth failure is preserved without a transport retry',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'auth');assert.equal(r.count,1);assert.match(r.result.error,/AUTH/);
});
test('an exhausted TLS reconnect reports a stopped network failure long before the role deadline',{timeout:50000},async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-native-tls-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const host=await stageTestRuntime(path.join(root,'host'));
 const cli=path.join(root,'native-fixture'),dir=path.join(root,'call'),driver=path.join(root,'driver.mjs');
 await fs.copyFile(path.join(canonicalRuntime,'tests/fixtures/supervisor-native-stall.mjs'),cli);
 await fs.chmod(cli,0o700);
 await fs.writeFile(driver,`
import {getBackend} from ${JSON.stringify(pathToFileURL(path.join(host,'src/backends/backend.ts')).href)};
import {roleRecoveryIssue} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor-live.ts')).href)};
const started=Date.now();
const cancellation=new AbortController();
const fallback=setTimeout(()=>cancellation.abort(),46000);
process.once('SIGTERM',()=>cancellation.abort());
const result=await getBackend('codex').execute({work:${JSON.stringify(root)},dir:${JSON.stringify(dir)},
 prompt:'fixture',model:'fixture',sandbox:'workspace-write',deadline:started+600000,signal:cancellation.signal});
clearTimeout(fallback);
const issue=roleRecoveryIssue({candidateId:'fixture-candidate'},{...result,dir:${JSON.stringify(dir)},role:'executor'},result.failure?.category,'reconcile');
console.log(JSON.stringify({result,issue,elapsed:Date.now()-started}));
`);
 const child=spawn(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),driver],{
  cwd:root,env:{...process.env,AVENRAIL_CODEX_PATH:cli,AVENRAIL_FIXTURE_HOME:root,AVENRAIL_FIXTURE_MODE:'tls-exhausted'},stdio:['ignore','pipe','pipe']});
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
 let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
 const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
 assert.equal(code,0,err);
 const {result,issue,elapsed}=JSON.parse(out);
 assert.equal(result.status,'BLOCKED');assert.equal(result.stopConfirmed,true);
 assert.equal(result.failure.category,'NETWORK');assert.equal(result.failure.code,'RECONNECT_EXHAUSTED');
 assert.ok(elapsed>=30_000&&elapsed<45_000,String(elapsed));
 assert.equal(JSON.parse(issue.detail).failureCode,'RECONNECT_EXHAUSTED');
 assert.equal(result.noNativeAction,false);
 assert.equal(await fs.readFile(path.join(root,'index.html'),'utf8'),'partial output');
 assert.equal(await fs.readFile(path.join(root,'count'),'utf8'),'1');
 assert.throws(()=>process.kill(result.pid,0),/ESRCH/);
});
test('task deadline wins over a supervisor retry',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'tools',false,1400);assert.equal(r.count,1);assert.match(r.result.error,/task-deadline/);
});
test('parent cancellation joins native cleanup and does not restart a diagnostic',{timeout:15000},async t=>{
 const r=await nativeFixture(t,'tools',false,undefined,true);assert.equal(r.count,1);assert.match(r.result.error,/abort/i);
});
test('unconfirmed model stop forbids retry or a successful result',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-watchdog-stop-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await assert.rejects(watchSupervisorCall({dir:root,work:root,prompt:'fixture',deadline:Infinity,signal:new AbortController().signal},
  async()=>({status:'GENERATED',stopConfirmed:false,work:root,outputMessage:'{}'}),{stallMs:100,maxMs:200}),/STOP_UNCONFIRMED/);
});
test('real worker with endless successful polling is stopped by the outcome watchdog',{timeout:15000},async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-outcome-worker-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'runtime'),directory=path.join(root,'attempt'),id='next-2026-01-01T00-00-00-000Z';
 const run=path.join(root,'runs',id),call=path.join(run,'calls/1-executor');
 await fs.mkdir(path.join(runtime,'src'),{recursive:true});await fs.mkdir(directory);await fs.mkdir(call,{recursive:true});
 await fs.symlink(await fs.realpath(path.join(canonicalRuntime,'node_modules')),path.join(runtime,'node_modules'),'dir');
 await fs.mkdir(path.join(runtime,'src/orchestration'),{recursive:true});await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),`
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(path.join(root,'pid'))},String(process.pid));
fs.writeFileSync(${JSON.stringify(path.join(directory,'recorded.json'))},JSON.stringify({id:${JSON.stringify(id)}}));
fs.writeFileSync(${JSON.stringify(path.join(call,'stdout.jsonl'))},'');
setInterval(()=>fs.appendFileSync(${JSON.stringify(path.join(call,'stdout.jsonl'))},JSON.stringify({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:0,command:'poll',aggregated_output:String(Date.now())}})+'\\n'),50);
`);
 const result=await runSupervisedWorker({runtime,directory,data:root,record:{},pollMs:20,stallMs:500,outcomeStallMs:1500,signal:new AbortController().signal,deadline:Infinity,onRecorded:async()=>{}});
 assert.equal(result.stalled,true);assert.equal(result.progress.reason,'outcome-stall');assert.ok(result.progress.idleMs<500);
 const pid=Number(await fs.readFile(path.join(root,'pid'),'utf8'));assert.throws(()=>process.kill(pid,0),/ESRCH/);
});

test('complete supervision loop bounds unchanged failures and never signs them successful',{timeout:20000},async t=>{
 const parent=path.join(canonicalRuntime,'.local');await fs.mkdir(parent,{recursive:true});
 const root=await fs.mkdtemp(path.join(parent,'supervisor-loop-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'runtime');await fs.mkdir(path.join(runtime,'src'),{recursive:true});
 await fs.symlink(await fs.realpath(path.join(canonicalRuntime,'node_modules')),path.join(runtime,'node_modules'),'dir');
 await fs.mkdir(path.join(runtime,'src/orchestration'),{recursive:true});await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),`import fs from 'node:fs';import path from 'node:path';fs.writeFileSync(path.join(process.argv[2],'result.json'),JSON.stringify({error:'unchanged fixture failure'}));`);
 const cli=path.join(root,'native-fixture');await fs.copyFile(path.join(canonicalRuntime,'tests/fixtures/supervisor-native-stall.mjs'),cli);await fs.chmod(cli,0o700);
 const host=await stageTestRuntime(path.join(root,'host'));
 const driver=path.join(root,'driver.mjs');await fs.writeFile(driver,`
import {runSupervised} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor.ts')).href)};
const result=await runSupervised({prompt:'Read-only fixture',maxSeconds:60,unlimited:true,model:'fixture',dataDir:${JSON.stringify(path.join(root,'data'))}},{runtimeRoot:${JSON.stringify(runtime)},pollMs:20});
console.log(JSON.stringify({status:result.status,phase:result.supervision.phase,attempts:result.supervision.attempts,error:result.supervision.error}));
`);
 const child=spawn(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),driver],{cwd:root,env:{...process.env,AVENRAIL_CODEX_PATH:cli,AVENRAIL_FIXTURE_HOME:root,AVENRAIL_FIXTURE_MODE:'resume'},stdio:['ignore','pipe','pipe']});
 let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
 const code=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(code,0,err);
 const result=JSON.parse(out.trim());assert.equal(result.status,'NEEDS_ATTENTION',out);assert.equal(result.phase,'no-new-evidence',out);assert.equal(result.attempts,2);
 assert.equal(await fs.readFile(path.join(root,'count'),'utf8'),'1','the repeated worker failure must not start a second diagnosis');
 const pid=Number(await fs.readFile(path.join(root,'pid-1'),'utf8'));assert.throws(()=>process.kill(pid,0),/ESRCH/);
});
