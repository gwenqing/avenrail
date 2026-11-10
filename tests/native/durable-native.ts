/** Opt-in real Codex execution, actual process interruption, cold resume and independent HTTP verification. */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runNext} from '../../src/orchestration/next.js';
import {webCheck} from '../../src/verification/verification-tools.js';
const args=process.argv.slice(2),opt=(name:string,fallback='')=>{const i=args.indexOf('--'+name);return i<0?fallback:args[i+1];};
if(!args.includes('--run-native')&&!opt('verify-run'))throw Error('--run-native required: real model usage');
const output=path.resolve(opt('output')),data=path.resolve(opt('data',path.join(output,'records')));
const hardCrash=args.includes('--hard-crash');
const prompt='Build a dependency-free Node.js local inventory reservation service. Deliver server.mjs and README.md. Start with node server.mjs, honor HOST (default 127.0.0.1), PORT and DATA_DIR. GET /health returns 200 {ok:true}. POST /items with JSON {sku:string,quantity:nonnegative integer} creates an item and returns 201; duplicate SKU returns 409 without overwriting. POST /reserve with {sku,quantity:positive integer} atomically decreases stock and returns 200 {sku,quantity:remaining}; insufficient stock returns 409 without changing stock. GET /items/:sku returns 200 {sku,quantity} or 404. Persist all stock under DATA_DIR across process restart. Actually verify successful reservation, rejected over-reservation, duplicate SKU and restart persistence through managed HTTP checks. Include clear startup instructions. Do not build a UI or add external dependencies.';
if(args.includes('--worker')){
 const r=await runNext({prompt:opt('resume')?'':prompt,resumeId:opt('resume')||undefined,dataDir:data,maxSeconds:1800,additionalSeconds:opt('resume')?1800:undefined,roleSeconds:{controller:300,executor:600,verifier:Number(opt('verifier-seconds','300'))}});
 console.log(JSON.stringify({status:r.status,id:r.id,error:r.error}));process.exitCode=r.status==='SUCCESS'?0:3;
}else{
 await fs.mkdir(output,{recursive:false});
 const report:any={scope:'Real Codex task with deliberately injected process failures; not an unassisted success-rate estimate',startedAt:Date.now(),prompt,status:'RUNNING'};
 const persist=()=>fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await persist();
 const children:{child:ReturnType<typeof spawn>;closed:boolean;finish:()=>Promise<void>}[]=[];
 const launch=async(label:string,resume?:string)=>{
  const log=await fs.open(path.join(output,label+'.log'),'wx');
  const child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--run-native','--worker','--output',output,'--data',data,'--verifier-seconds',opt('verifier-seconds','300'),...resume?['--resume',resume]:[]],{stdio:['ignore',log.fd,log.fd]});
  let closed=false;const done=new Promise<void>(resolve=>child.once('close',()=>{closed=true;resolve();}));
  const result={child,get closed(){return closed;},async finish(){await done;await log.close();}};children.push(result);return result;
 };
 const read=async()=>{try{const ids=await fs.readdir(path.join(data,'runs'));if(ids.length!==1)return;return JSON.parse(await fs.readFile(path.join(data,'runs',ids[0],'run.json'),'utf8'));}catch{return;}};
 try{
  let final:any;
  if(opt('verify-run')){
   report.scope='Independent startup and HTTP verification of an existing final delivery; no model invocation';
   final=JSON.parse(await fs.readFile(path.join(data,'runs',opt('verify-run'),'run.json'),'utf8'));assert.equal(final.status,'SUCCESS');
   report.final={status:final.status,id:final.id,root:final.root,delivery:final.delivery,calls:final.calls.length,crashRecoveries:final.crashRecoveries,productVersions:final.productVersions,limitChanges:final.limitChanges,budgetExtensions:final.budgetExtensions};
  }else{
  const first=await launch('initial');let interrupted=false,killed=false;
  const until=Date.now()+1800000;
  while(!first.closed&&Date.now()<until){
   const state=await read();
   if(state&&!killed){
    const intent=await fs.readFile(path.join(state.root,'calls','1-controller','intent.json'),'utf8').then(JSON.parse).catch(()=>null);
    const events=await fs.readFile(path.join(state.root,'calls','1-controller','stdout.jsonl'),'utf8').catch(()=>'');
    if(intent?.pid&&events.includes('thread.started')){process.kill(-intent.pid,'SIGTERM');killed=true;report.controllerFault={at:Date.now(),pid:intent.pid,method:'SIGTERM to actual owned native process group'};await persist();}
   }
   if(state?.candidateId&&state.activity?.phase==='verifier'&&!state.stopConfirmed&&state.calls.some((c:any)=>c.role==='executor'&&c.status==='GENERATED')){
    first.child.kill(hardCrash?'SIGKILL':'SIGTERM');interrupted=true;report.taskInterrupt={at:Date.now(),pid:first.child.pid,method:(hardCrash?'SIGKILL':'SIGTERM')+' to task owner during independent verification'};break;
   }
   await new Promise(r=>setTimeout(r,250));
  }
  if(!first.closed&&!interrupted)first.child.kill('SIGTERM');await first.finish();
  const stopped=await read();report.stopped={status:stopped?.status,id:stopped?.id,root:stopped?.root,recoveries:stopped?.recoveries,candidateId:stopped?.candidateId,checkpoint:stopped?.durableCheckpoint,calls:stopped?.calls.length};await persist();
  assert.equal(killed,true);assert.equal(interrupted,true);assert.equal(stopped.status,hardCrash?'RUNNING':'CANCELLED');assert.equal(stopped.stopConfirmed,!hardCrash);assert.ok(stopped.recoveries?.some((r:any)=>r.role==='controller'));assert.ok(stopped.durableCheckpoint);
  if(hardCrash){
   const until=Date.now()+20000;let proof:any;
   do{proof=await fs.readFile(path.join(stopped.processSession,'session.json'),'utf8').then(JSON.parse);if(proof.status==='STOPPED')break;await new Promise(r=>setTimeout(r,50));}while(Date.now()<until);
   assert.equal(proof.status,'STOPPED');report.crashCleanup=proof;await persist();
  }
  await fs.rename(stopped.work,stopped.work+'-preserved-after-interruption');
  report.workspaceLoss={old:stopped.work,preserved:stopped.work+'-preserved-after-interruption'};await persist();
  const resumed=await launch('resumed',stopped.id);await resumed.finish();final=await read();
  report.final={status:final?.status,id:final?.id,root:final?.root,delivery:final?.delivery,error:final?.error,calls:final?.calls.length,budgetExtensions:final?.budgetExtensions,workspaceRestorations:final?.workspaceRestorations,crashRecoveries:final?.crashRecoveries,productVersions:final?.productVersions};await persist();
  assert.equal(final.status,'SUCCESS');assert.equal(final.id,stopped.id);assert.deepEqual(final.calls.slice(0,stopped.calls.length),stopped.calls);assert.ok(final.workspaceRestorations?.length);assert.equal(final.budgetExtensions.length,1);
  if(hardCrash){assert.equal(final.crashRecoveries.length,1);assert.ok(final.calls.some((c:any)=>c.status==='INTERRUPTED'));}
  }
  const independent=path.join(output,'independent');await fs.mkdir(independent);await fs.cp(path.join(final.delivery,'source'),path.join(independent,'project'),{recursive:true});
  const step=(action:string,selector='',value='',expected='')=>({action,selector,value,expected});
  const context={work:independent,deadline:()=>deadline,signal:new AbortController().signal,onStop:(v:boolean)=>{confirmed=v;}};let confirmed=true;const deadline=Date.now()+180000;
  const service={argv:[process.execPath,'server.mjs'],readyPath:'/health',readyStatus:200,timeoutMs:90000};
  report.independent=await webCheck(context,path.join(independent,'project'),{method:'http',service,timeoutMs:90000,steps:[
   step('POST','/items','{"sku":"independent-A","quantity":7}','{"status":201}'),
   step('POST','/reserve','{"sku":"independent-A","quantity":3}','{"status":200,"json":{"sku":"independent-A","quantity":4}}'),
   step('POST','/reserve','{"sku":"independent-A","quantity":5}','{"status":409}'),
   step('POST','/items','{"sku":"independent-A","quantity":99}','{"status":409}'),
   step('restart'),step('GET','/items/independent-A','','{"status":200,"json":{"sku":"independent-A","quantity":4}}'),step('GET','/items/missing','','{"status":404}')
  ]},path.join(output,'http-evidence'));await persist();assert.equal(report.independent.status,'PASS');assert.equal(confirmed,true);assert.ok(report.independent.services.every((s:any)=>s.closed));
  report.status='PASS';
 }catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
 finally{for(const c of children)if(!c.closed){c.child.kill('SIGTERM');await c.finish();}report.endedAt=Date.now();await persist();console.log(JSON.stringify({output,status:report.status,error:report.error}));}
}
