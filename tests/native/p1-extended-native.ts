import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
/** Opt-in real model/browser/process acceptance. Runtime data stays outside source control.
 * node --import tsx tests/native/p1-extended-native.ts --run-native --case web|http|recovery|session --executor codex|claude --output /absolute/new-directory
 */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runNext} from '../../src/orchestration/next.js';
import {webCheck} from '../../src/verification/verification-tools.js';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {getBackend} from '../../src/backends/backend.js';
import {backendId} from '../../src/backends/types.js';
const args=process.argv.slice(2),opt=(key:string,fallback='')=>{const i=args.indexOf('--'+key);return i<0?fallback:args[i+1];};
if(!args.includes('--run-native'))throw Error('Explicit --run-native required: real model usage');
const kind=opt('case'),executor=backendId(opt('executor','codex')),output=path.resolve(opt('output'));
const seconds=Number(opt('max-seconds','1800')),roleSeconds={controller:180,executor:600,verifier:300};
const webPrompt='Create a dependency-free local notes web app. Deliver server.mjs runnable with node server.mjs, listening on process.env.PORT and process.env.HOST (defaults 127.0.0.1). GET / serves the app. UI contract: #note input, #add button, #notes container; each note is an li with a .delete button. Adding a note shows its text; deleting removes only that note; localStorage preserves notes across page reload. Include startup instructions. Actually verify adding two notes, deletion and reload persistence with managed browser interactions, not just file inspection.';
const httpPrompt='Create a dependency-free Node HTTP notes service in server.mjs runnable with node server.mjs. Listen on process.env.PORT and process.env.HOST (default 127.0.0.1). GET /health returns 200 JSON {ok:true}. POST /notes with JSON {text:string} returns 201 JSON {id:string,text:string}; GET /notes returns 200 JSON array of saved notes; DELETE /notes/:id removes it and returns 204. Store data under process.env.DATA_DIR, preserved across server restart. Include startup instructions. Actually verify creation, listing, restart persistence and deletion using managed HTTP checks.';
const repairPrompt='Fix index.mjs exporting sum(values) to sum finite numeric arrays, return 0 for empty arrays and leave input unchanged. Preserve keep.txt exactly. Include README.md usage instructions and actually verify mixed-sign, empty and unchanged-input behavior. Work on the project copy only.';
if(args.includes('--worker')){
 const result=await runNext({prompt:opt('prompt'),executor,repo:opt('repo')||undefined,resumeId:opt('resume')||undefined,dataDir:opt('data'),maxSeconds:seconds,roleSeconds});
 console.log(JSON.stringify({status:result.status,root:result.root}));process.exitCode=result.status==='SUCCESS'?0:3;
}else{
 await fs.mkdir(output,{recursive:false});
 const report:any={kind:'EXTENDED_NATIVE',case:kind,executor,startedAt:Date.now(),parameters:{seconds,roleSeconds},cost:'UNKNOWN',scope:'Small explicit native cases; no general success-rate, default-limit or cost claim'};
 const persist=()=>fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
 const workers:{child:ReturnType<typeof spawn>;closed:boolean;finish:()=>Promise<void>}[]=[];
 try{
 if(kind==='session'){
  const work=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-session-'));await fs.mkdir(path.join(work,'project'));report.work=work;
  const engine=getBackend(executor),signal=new AbortController().signal;
  const first=await engine.execute({work,dir:path.join(output,'first'),prompt:'Create project/note.txt containing exactly FIRST. Do not start services. Return FIRST_WRITTEN.',scoped:true,sandbox:'workspace-write',deadline:Date.now()+300000,signal});report.first=first;await persist();
  assert.equal(first.status,'GENERATED');assert.equal(first.stopConfirmed,true);assert.ok(first.threadId);
  const second=await engine.execute({work,dir:path.join(output,'second'),threadId:first.threadId,prompt:'Continue the same task session. Read project/note.txt, verify it contains exactly FIRST, then change it to exactly SECOND. Return SESSION_RESUME_OK only after actually verifying the new content.',scoped:true,sandbox:'workspace-write',deadline:Date.now()+300000,signal});report.second=second;
  assert.equal(second.status,'GENERATED');assert.equal(second.stopConfirmed,true);assert.equal(second.threadId,first.threadId);assert.ok(second.outputMessage?.includes('SESSION_RESUME_OK'));assert.equal(await fs.readFile(path.join(work,'project/note.txt'),'utf8'),'SECOND');
 }else if(kind==='web'||kind==='http'){
  report.seedRepo=opt('repo')||undefined;
  const state=await runNext({prompt:kind==='web'?webPrompt:httpPrompt,executor,repo:report.seedRepo,resumeId:opt('resume')||undefined,dataDir:opt('data',path.join(output,'records')),maxSeconds:seconds,roleSeconds});
  Object.assign(report,{taskStatus:state.status,runRoot:state.root,delivery:state.delivery,inputRepo:state.repo,modelCalls:state.calls.length});await persist();assert.equal(state.status,'SUCCESS');assert.equal(state.stopConfirmed,true);
  const work=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-web-native-'));report.independentWork=work;await fs.cp(path.join(state.delivery,'source'),path.join(work,'project'),{recursive:true});let stopped=true;
  const independentDeadline=Date.now()+180000;
  const context={work,signal:new AbortController().signal,deadline:()=>independentDeadline,onStop:(v:boolean)=>{stopped=v;}};
  const step=(action:string,selector='',value='',expected='')=>({action,selector,value,expected});
  const steps=kind==='web'?[step('goto','','/'),step('fill','#note','Alpha'),step('click','#add'),step('fill','#note','Beta'),step('click','#add'),step('assertCount','#notes li','','2'),step('assertText','#notes li:nth-child(1)','','Alpha'),step('assertText','#notes li:nth-child(2)','','Beta'),step('reload'),step('assertCount','#notes li','','2'),step('click','#notes li:nth-child(1) .delete'),step('assertCount','#notes li','','1'),step('assertText','#notes','','Beta'),step('reload'),step('assertCount','#notes li','','1'),step('assertText','#notes','','Beta')]:[step('POST','/notes','{"text":"Alpha"}','{"status":201,"json":{"text":"Alpha"},"capture":"created"}'),step('GET','/notes','','{"status":200,"json":[{"id":"{{created.id}}","text":"Alpha"}]}'),step('restart'),step('GET','/notes','','{"status":200,"json":[{"id":"{{created.id}}","text":"Alpha"}]}'),step('DELETE','/notes/{{created.id}}','','{"status":204}'),step('GET','/notes','','{"status":200,"includes":"[]"}')];
  const method=kind==='web'?'browser':'http',service={argv:[process.execPath,'server.mjs'],readyPath:kind==='web'?'/':'/health',readyStatus:200,timeoutMs:90000};
  report.independent=await webCheck(context,path.join(work,'project'),{method,service,steps,timeoutMs:90000},path.join(output,'independent'));assert.equal(report.independent.status,'PASS');assert.equal(stopped,true);assert.ok(report.independent.services.every((s:any)=>s.ready&&s.closed));
  // A deliberately false expectation must fail, and its service/browser must still stop.
  const negative=kind==='web'?[step('goto','','/'),step('assertCount','#notes li','','999')]:[step('GET','/health','','{"status":418}')];
  report.negative=await webCheck(context,path.join(work,'project'),{method,service,steps:negative,timeoutMs:30000},path.join(output,'negative'));assert.equal(report.negative.status,'FAIL');assert.equal(stopped,true);assert.ok(report.negative.services.every((s:any)=>s.closed));
 }else if(kind==='recovery'){
  const data=path.join(output,'records'),repo=path.join(output,'input');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.mjs'),'export function sum(v){return v.reduce((a,b)=>a+b,1)}\n');await fs.writeFile(path.join(repo,'keep.txt'),'ORIGINAL\n');
  const launch=async(label:string,engine:string,resume?:string)=>{
   const log=await fs.open(path.join(output,label+'.log'),'wx');
   const child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--run-native','--worker','--case',kind,'--executor',engine,'--output',output,'--data',data,'--max-seconds',String(seconds),...(resume?['--resume',resume]:['--prompt',repairPrompt,'--repo',repo])],{stdio:['ignore',log.fd,log.fd]});
   let closed=false;const done=new Promise<void>(resolve=>child.once('close',()=>{closed=true;resolve();}));
   let finished=false;
   const worker={child,get closed(){return closed;},async finish(){await done;if(!finished){finished=true;await log.close();}}};workers.push(worker);return worker;
  };
  let runFile='';const read=async()=>{try{const ids=await fs.readdir(path.join(data,'runs'));if(ids.length!==1)return;runFile=path.join(data,'runs',ids[0],'run.json');return JSON.parse(await fs.readFile(runFile,'utf8'));}catch{return;}};
  const waitFor=async(active:Awaited<ReturnType<typeof launch>>,predicate:(s:any)=>Promise<boolean>)=>{
   const until=Date.now()+seconds*1000;while(Date.now()<until&&!active.closed){const s=await read();if(s&&s.status==='RUNNING'&&await predicate(s)){active.child.kill('SIGTERM');await active.finish();return await read();}await new Promise(r=>setTimeout(r,25));}
   if(!active.closed)active.child.kill('SIGTERM');await active.finish();throw Error('Checkpoint trigger not observed; final state '+(await read())?.status);
  };
  const first=await launch('first',executor);
  const paused=await waitFor(first,async s=>s.pendingDecision?.kind==='delegate'&&!s.stopConfirmed&&(await fs.stat(path.join(s.work,'project','README.md')).then(()=>true,()=>false))&&(await fs.stat(path.join(s.work,'project','index.mjs')).then(()=>true,()=>false)));
  report.paused=paused;await persist();assert.equal(paused.status,'CANCELLED');assert.equal(paused.stopConfirmed,true);
  const captured=JSON.parse(await fs.readFile(path.join(paused.root,'candidates',paused.candidateId,'manifest.json'),'utf8'));assert.equal(captured.origin,'confirmed-stopped-interrupted-executor');report.partialCandidate=captured;
  const same=await launch('same-backend-resume',executor,paused.id);
  const verified=await waitFor(same,async s=>s.verification?.status==='PASS'&&Boolean(s.verificationId)&&s.calls.length>paused.calls.length);
  report.beforeSwitch=verified;await persist();assert.equal(verified.status,'CANCELLED');assert.equal(verified.stopConfirmed,true);assert.equal(verified.executorBackend,executor);assert.equal(verified.deadline,paused.deadline);assert.equal(verified.work,paused.work);assert.deepEqual(verified.calls.slice(0,paused.calls.length),paused.calls);assert.equal(verified.originalRequest,paused.originalRequest);
  const other=executor==='codex'?'claude':'codex';const switched=await launch('switched-resume',other,paused.id);
  const switchUntil=Date.now()+30000;let switchObserved=false;
  while(Date.now()<switchUntil&&!switched.closed){const s=await read();if(s?.executorBackend===other&&s.status==='RUNNING'){
   assert.equal(s.verificationId,'');assert.equal(s.verification,null);assert.equal(s.executorSession,undefined);assert.equal(s.executorThread,undefined);assert.equal(s.deadline,paused.deadline);report.switchCheckpoint={verificationId:s.verificationId,backend:s.executorBackend,deadline:s.deadline,planEnvironment:s.planEnvironment};switchObserved=true;break;
  }await new Promise(r=>setTimeout(r,25));}
  await switched.finish();assert.equal(switchObserved,true);const final=await read();
  report.final={status:final.status,root:final.root,delivery:final.delivery,backendChanges:final.backendChanges,verificationId:final.verificationId,deadline:final.deadline,work:final.work,modelCalls:final.calls.length};
  assert.equal(final.status,'SUCCESS');assert.equal(final.stopConfirmed,true);assert.equal(final.executorBackend,other);assert.equal(final.deadline,paused.deadline);assert.equal(final.work,paused.work);assert.equal(final.originalRequest,paused.originalRequest);assert.deepEqual(final.calls.slice(0,verified.calls.length),verified.calls);assert.deepEqual(final.history.slice(0,verified.history.length),verified.history);assert.notEqual(final.verificationId,verified.verificationId);assert.deepEqual(final.backendChanges.map((c:any)=>[c.from,c.to]),[[executor,other]]);assert.ok(final.calls.slice(verified.calls.length).every((c:any)=>c.backend===other));
  assert.equal(await fs.readFile(path.join(repo,'keep.txt'),'utf8'),'ORIGINAL\n');assert.equal(await fs.readFile(path.join(repo,'index.mjs'),'utf8'),'export function sum(v){return v.reduce((a,b)=>a+b,1)}\n');assert.equal(await fs.readFile(path.join(final.delivery,'source/keep.txt'),'utf8'),'ORIGINAL\n');
  const independentWork=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-recovery-check-'));await fs.cp(path.join(final.delivery,'source'),path.join(independentWork,'project'),{recursive:true});let independentStopped=true;
  const independentDeadline=Date.now()+30000;
  const independent=commandRunner({work:independentWork,deadline:()=>independentDeadline,signal:new AbortController().signal,onStop:v=>{independentStopped=v;}});
  report.independent=await independent({argv:[process.execPath,'--input-type=module','-e',"import assert from 'node:assert/strict';import {sum} from './index.mjs';const values=[2,-5,11];assert.equal(sum(values),8);assert.deepEqual(values,[2,-5,11]);assert.equal(sum([]),0);console.log('INDEPENDENT_PASS')"],cwd:path.join(independentWork,'project'),timeoutMs:30000});assert.equal(report.independent.exit.code,0);assert.equal(independentStopped,true);assert.ok(report.independent.stdout.includes('INDEPENDENT_PASS'));
  report.completedResumeRejections=[];
  for(const engine of [other,executor]){await assert.rejects(()=>runNext({prompt:'',resumeId:final.id,dataDir:data,maxSeconds:seconds,executor:backendId(engine)}),/confirmed stopped non-final checkpoint/);report.completedResumeRejections.push(engine);}
  assert.deepEqual(JSON.parse(await fs.readFile(runFile,'utf8')),final);
  report.invariants='Original input/request, deadline/workspace, calls/failure history preserved; new backend re-verifies before SUCCESS';
 }else throw Error('Unknown case');
 report.status='PASS';
 }catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
 finally{for(const worker of workers){if(!worker.closed)worker.child.kill('SIGTERM');await worker.finish();}report.endedAt=Date.now();await persist();console.log(JSON.stringify({output,status:report.status,error:report.error}));}
}
