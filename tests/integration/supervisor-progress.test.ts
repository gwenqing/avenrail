import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {SupervisorProgress,SupervisorEventTail,SupervisorProgressMonitor} from '../../src/orchestration/supervisor-progress.js';
import {runSupervisedWorker} from '../../src/orchestration/supervisor.js';
import {canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';

const command=(output='completed',id='item-1')=>({type:'item.completed',item:{id,type:'command_execution',status:'completed',exit_code:0,command:'build',aggregated_output:output}});
test('liveness, repeated errors and repeated successful receipts cannot reset progress',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);p.activeCall('1-executor');p.event(command());
 for(now=100;now<=1000;now+=100){
  p.activity();p.event({type:'error',message:'timeout '+now});
  p.event({type:'item.updated',item:{type:'command_execution',aggregated_output:'retry '+now}});
  p.event({...command('completed','new-id-'+now),timestamp:now});
  p.event({type:'item.completed',item:{type:'agent_message',text:'still waiting '+now}});
 }
 const s=p.snapshot(1000);assert.equal(s.stalled,true);assert.equal(s.lastProgressKind,'tool-complete');assert.equal(s.activityIdleMs,100);
});
test('new successful tool results and workflow phases extend the timer; failed tools do not',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);p.activeCall('1-executor');
 now=900;p.event(command('artifact built'));assert.equal(p.snapshot(1000).stalled,false);
 now=1800;p.event(command('tests finished'));assert.equal(p.snapshot(1000).stalled,false);
 now=2700;p.state({revision:3,activity:{phase:'verification'}});assert.equal(p.snapshot(1000).stalled,false);
 now=3500;p.state({revision:3,updatedAt:now,activity:{phase:'verification',at:now}});
 p.event({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:1,aggregated_output:'ERROR '+now}});
 now=3700;assert.equal(p.snapshot(1000).stalled,true);
});
test('Claude tool receipts and successful turn completion work without treating retries as progress',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);p.activeCall('1-executor');
 now=500;p.event({type:'assistant',message:{content:[{type:'tool_use',id:'a',name:'run',input:{command:'build'}}]}});
 p.event({type:'user',message:{content:[{type:'tool_result',tool_use_id:'a',content:'built',is_error:false}]}});
 now=1000;p.event({type:'assistant',message:{content:[{type:'tool_use',id:'b',name:'run',input:{command:'build'}}]}});
 p.event({type:'user',message:{content:[{type:'tool_result',tool_use_id:'b',content:'built',is_error:false}]}});
 now=1500;p.event({type:'result',subtype:'error',is_error:true});assert.equal(p.snapshot(1000).stalled,true);
 p.event({type:'result',subtype:'success',is_error:false});assert.equal(p.snapshot(1000).stalled,false);
 now=2500;p.event({type:'result',subtype:'success',is_error:false});assert.equal(p.snapshot(1000).stalled,true);
});
test('verification receipts count as progress once; timestamp rewrites do not',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);
 const receipt={check:'one',status:'FAIL',candidateId:'c',planDigest:'p'};
 p.observations('1-100',[receipt]);now=900;p.observations('1-100',[{...receipt,at:now,error:'retry '+now}]);
 now=1000;assert.equal(p.snapshot(1000).stalled,true);
 p.observations('1-100',[receipt,{...receipt,check:'two',status:'PASS'}]);assert.equal(p.snapshot(1000).stalled,false);
});
test('incremental tails handle split JSON/UTF8, duplicates, malformed records, truncation and preexisting history',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-progress-tail-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'events.jsonl'),tail=new SupervisorEventTail(),events:any[]=[];
 await fs.writeFile(file,JSON.stringify(command('old'))+'\n');await tail.poll(file,e=>events.push(e));assert.equal(events.length,0);
 const bytes=Buffer.from(JSON.stringify(command('中文'))+'\n'),split=bytes.indexOf(Buffer.from('中'))+1;
 await fs.appendFile(file,bytes.subarray(0,split));await tail.poll(file,e=>events.push(e));assert.equal(events.length,0);
 await fs.appendFile(file,bytes.subarray(split));await tail.poll(file,e=>events.push(e));assert.equal(events[0].item.aggregated_output,'中文');
 await tail.poll(file,e=>events.push(e));assert.equal(events.length,1);
 await fs.appendFile(file,'invalid\n'+JSON.stringify(command('new'))+'\n');await tail.poll(file,e=>events.push(e));assert.equal(events.length,2);
 await fs.writeFile(file,'\n');await tail.poll(file,e=>events.push(e));assert.equal(events.length,2);
 await fs.appendFile(file,JSON.stringify(command('after truncation'))+'\n');await tail.poll(file,e=>events.push(e));assert.equal(events.length,3);
});
test('monitor ignores fresh stderr, worker logs, and timestamp-only state rewrites',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-progress-monitor-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const call=path.join(root,'calls/1-coverage');await fs.mkdir(call,{recursive:true});
 let now=0;const m=new SupervisorProgressMonitor(()=>now);
 for(now=0;now<=1000;now+=100){
  await fs.writeFile(path.join(root,'run.json'),JSON.stringify({revision:1,activity:{phase:'coverage',at:now},updatedAt:now}));
  await fs.appendFile(path.join(call,'stderr.log'),'network retry '+now+'\n');
  await fs.appendFile(path.join(root,'worker.log'),'heartbeat '+now+'\n');
  await m.poll(root,root);
 }
 assert.equal(m.progress.snapshot(1000).stalled,true);assert.ok(m.progress.snapshot(1000).activityIdleMs<200);
});

test('the watchdog tails only the recorded active call and ignores late output after stop',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-active-log-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const current=path.join(root,'calls','3-verifier'),old=path.join(root,'calls','74-verifier');
 for(const dir of [current,old]){
  await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'stdout.jsonl'),'');
 }
 const record=(stopConfirmed:boolean)=>fs.writeFile(path.join(root,'run.json'),JSON.stringify({
  revision:1,stopConfirmed,activity:{phase:'verifier',call:3}}));
 let now=0;const monitor=new SupervisorProgressMonitor(()=>now);
 await record(false);await monitor.poll(root,root);
 now=500;await fs.appendFile(path.join(old,'stdout.jsonl'),JSON.stringify(command('previous attempt'))+'\n');
 await monitor.poll(root,root);assert.equal(monitor.progress.snapshot(1000).idleMs,500);
 await fs.appendFile(path.join(current,'stdout.jsonl'),JSON.stringify(command('current attempt'))+'\n');
 await monitor.poll(root,root);assert.equal(monitor.progress.snapshot(1000).idleMs,0);
 await record(true);await monitor.poll(root,root);
 now=1500;await fs.appendFile(path.join(current,'stdout.jsonl'),JSON.stringify(command('late'))+'\n');
 await monitor.poll(root,root);assert.equal(monitor.progress.snapshot(1000).activeCall,null);
 assert.equal(monitor.progress.snapshot(1000).stalled,true);
});

test('a log flood cannot trickle old tool completions into later watchdog polls',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-progress-flood-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'stdout.jsonl'),tail=new SupervisorEventTail(),events:any[]=[];
 await fs.writeFile(file,'');await tail.poll(file,e=>events.push(e));
 await fs.appendFile(file,JSON.stringify(command('old completion'))+'\n'+(JSON.stringify({type:'error',message:'retry'})+'\n').repeat(20000));
 await tail.poll(file,e=>events.push(e));assert.ok(events.length>0);assert.ok(events.every(e=>e.type==='error'));
 const count=events.length;await tail.poll(file,e=>events.push(e));assert.equal(events.length,count);
 await fs.appendFile(file,JSON.stringify(command('current completion'))+'\n');await tail.poll(file,e=>events.push(e));assert.equal(events.at(-1).item.aggregated_output,'current completion');
});

async function workerFixture(t:any,mode:'noise'|'progress'|'cancel'){
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-progress-worker-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const runtime=path.join(root,'runtime'),directory=path.join(root,'attempt'),id='next-2026-01-01T00-00-00-000Z';
 const run=path.join(root,'runs',id),call=path.join(run,'calls/1-executor');
 await fs.mkdir(path.join(runtime,'src'),{recursive:true});await fs.mkdir(directory);await fs.mkdir(call,{recursive:true});
 await fs.symlink(await fs.realpath(path.join(canonicalRuntime,'node_modules')),path.join(runtime,'node_modules'),'dir');
 const pidFile=path.join(root,'pid');
 await fs.mkdir(path.join(runtime,'src/orchestration'),{recursive:true});await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),`
import fs from 'node:fs';
const dir=${JSON.stringify(directory)},run=${JSON.stringify(run)},call=${JSON.stringify(call)};
fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));
fs.writeFileSync(dir+'/recorded.json',JSON.stringify({id:${JSON.stringify(id)}}));
fs.writeFileSync(call+'/stdout.jsonl','');
let n=0;const timer=setInterval(()=>{
 n++;console.error('retrying transport '+Date.now());
 fs.appendFileSync(call+'/stderr.log','transient error '+Date.now()+'\\n');
 fs.writeFileSync(run+'/run.json',JSON.stringify({revision:1,status:'RUNNING',activity:{phase:'executor',at:Date.now()}}));
 if(${JSON.stringify(mode)}==='progress'){
  fs.appendFileSync(call+'/stdout.jsonl',JSON.stringify({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:0,command:'stage-'+n,aggregated_output:'done'}})+'\\n');
  if(n===12){clearInterval(timer);fs.writeFileSync(dir+'/result.json',JSON.stringify({id:${JSON.stringify(id)}}));}
 }else{
  fs.appendFileSync(call+'/stdout.jsonl',JSON.stringify({type:'error',message:'retry '+n})+'\\n');
 }
},100);
`);
 const abort=new AbortController();let cancel:NodeJS.Timeout|undefined;
 let recorded=false;
 try{
  const result=await runSupervisedWorker({runtime,directory,data:root,record:{},pollMs:20,stallMs:500,signal:abort.signal,deadline:Infinity,onRecorded:async got=>{assert.equal(got,id);recorded=true;if(mode==='cancel')cancel=setTimeout(()=>abort.abort(),200);}});
  const pid=Number(await fs.readFile(pidFile,'utf8'));assert.throws(()=>process.kill(pid,0),/ESRCH/);
  assert.equal(recorded,true);
  const evidence=JSON.parse(await fs.readFile(result.progressRef,'utf8'));assert.equal(evidence.policy,'structured-execution-progress-v2');
  return result;
 }finally{if(cancel)clearTimeout(cancel);}
}
test('real worker emitting endless diagnostic traffic is stopped and records stalled evidence',{timeout:15000},async t=>{
 const result=await workerFixture(t,'noise');assert.equal(result.stalled,true);assert.ok(result.progress.activityIdleMs<500);assert.ok(result.progress.idleMs>=500);
});
test('real worker completing tools keeps progressing beyond the stall interval and exits normally',{timeout:15000},async t=>{
 const result=await workerFixture(t,'progress');assert.equal(result.stalled,false);assert.equal(result.error,undefined);
});
test('cancellation still stops owned processes without mislabeling it as a progress stall',{timeout:15000},async t=>{
 const result=await workerFixture(t,'cancel');assert.equal(result.stalled,false);assert.equal(result.progress.stalled,false);
});


test('only an observed change of failing transition extends the outcome watchdog',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);
 const report=(key:string,expected:string)=>[{check:'board',status:'FAIL',candidateId:'c',contractDigest:'d',
  requirementIds:['r'],method:'browser',evidenceKind:'behavior',observations:[
   {action:'press',selector:'#board',value:key,url:'file:///index.html'},{action:'assertCount',selector:'.piece',expected,status:'FAIL'}]}];
 p.observations('1',report('ArrowLeft','2'));
 now=100;p.observations('2',report('ArrowLeft','3'));assert.equal(p.snapshot(1000).outcomeIdleMs,100);
 now=150;p.observations('3',report('ArrowUp','3'));assert.equal(p.snapshot(1000).outcomeIdleMs,0);
});

test('a bounded role with no new outcome raises a warning within its own allowance despite tool activity',()=>{
 let now=0;const p=new SupervisorProgress(()=>now);
 const s={stopConfirmed:false,activity:{phase:'coverage',call:3,startedAt:1000,deadline:1300},candidateId:'fixed'};
 p.state(s);
 now=149;p.event(command('read source'));assert.equal(p.snapshot(900).roleOutcomeWarning,false);
 now=150;p.event(command('read more source'));p.state(s);assert.equal(p.snapshot(900).roleOutcomeWarning,true);
 assert.equal(p.snapshot(900).stalled,false);
 p.observations('v',[{candidateId:'fixed',contractDigest:'c',check:'row',requirementIds:['r'],status:'PASS'}]);
 assert.equal(p.snapshot(900).roleOutcomeWarning,false);
 p.state({...s,stopConfirmed:true});now=400;assert.equal(p.snapshot(900).roleOutcomeWarning,false);
});

test('resume reports the current role and leaves a stopped verifier in history',()=>{
 const progress=new SupervisorProgress();
 progress.activeCall('7-verifier');
 progress.state({status:'RUNNING',stopConfirmed:true,pendingRoleReview:7,activity:{phase:'BLOCKED'}});
 assert.equal(progress.snapshot(1000).activeCall,null);
 progress.state({status:'RUNNING',stopConfirmed:false,activity:{phase:'controller',call:8}});
 assert.equal(progress.snapshot(1000).activeCall,'8-controller');
});
