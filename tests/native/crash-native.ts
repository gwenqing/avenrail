/** Real SIGKILL/OS-lock/browser tests. The fixture writes counters, not annotation data. */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {acquireLease} from '../../src/workspace/workspace.js';
import {inProcessScope,spawnSupervised} from '../../src/runtime/process-scope.js';
import {monitorOwned} from '../../src/runtime/process.js';
import {webCheck} from '../../src/verification/verification-tools.js';
const script=fileURLToPath(import.meta.url),output=path.resolve(process.argv[2]),mode=process.argv[3];
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const read=(file:string)=>fs.readFile(file,'utf8').then(JSON.parse);
const wait=async<T>(read:()=>Promise<T>,accept:(x:T)=>boolean,seconds=20)=>{const end=Date.now()+seconds*1000;let last:T;do{try{last=await read();if(accept(last))return last;}catch{}await delay(30);}while(Date.now()<end);throw Error('Timed out waiting for actual process state');};
if(mode==='writer'||mode==='browser'){
 const lease=await acquireLease(output,'fixture');
 await fs.writeFile(path.join(output,'owner.json'),JSON.stringify({pid:process.pid,scope:lease.scope}));
 try{await inProcessScope(lease.scope,async()=>{
  if(mode==='writer'){
   const childCode="const fs=require('node:fs');setInterval(()=>fs.appendFileSync(process.argv[1],'child'+String.fromCharCode(10)),30)";
   const code=`const fs=require('node:fs'),{spawn}=require('node:child_process');const root=process.argv[1];const c=spawn(process.execPath,['-e',${JSON.stringify(childCode)},root+'/child-ticks'],{detached:true,stdio:'ignore'});fs.writeFileSync(root+'/child-pid',String(c.pid));setInterval(()=>fs.appendFileSync(root+'/parent-ticks','parent\\n'),30);`;
   const child=spawnSupervised(process.execPath,['-e',code,output],{cwd:output,stdio:['ignore','ignore','pipe']});child.stderr!.pipe(process.stderr);const owned=monitorOwned(child);await owned.close;await owned.stop();
  }else{
   const work=path.join(output,'work');await fs.mkdir(work);await fs.writeFile(path.join(work,'server.mjs'),`import http from 'node:http';import fs from 'node:fs';const root=${JSON.stringify(work)};http.createServer((q,r)=>{if(q.url==='/tick'){fs.appendFileSync(root+'/browser-ticks','tick\\n');r.end('ok')}else{r.setHeader('Content-Type','text/html');r.end('<p>live</p><script>setInterval(()=>fetch("/tick"),50)</script>')}}).listen(Number(process.env.PORT),process.env.HOST);`);
   await webCheck({work,deadline:()=>Date.now()+60000,signal:new AbortController().signal,onStop:()=>{}},work,{method:'browser',timeoutMs:45000,service:{argv:[process.execPath,'server.mjs'],readyPath:'/',readyStatus:200,timeoutMs:45000},steps:[{action:'goto',selector:'',value:'/',expected:''},{action:'assertText',selector:'p',value:'',expected:'wait for intentional owner kill'}]},path.join(output,'evidence'));
  }
 });}finally{await lease.release();}
}else{
 await fs.mkdir(output,{recursive:false});const report:any={startedAt:Date.now(),scope:'Actual owned writer/browser crashes, durable OS locks and protection of unrelated processes',status:'RUNNING',cases:[]};
 const sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});const workers:ReturnType<typeof spawn>[]=[];
 try{
  for(const variant of ['owner-kill','owner-and-supervisors-kill','browser-owner-kill']){
   const dir=path.join(output,variant);await fs.mkdir(dir);const log=await fs.open(path.join(dir,'worker.log'),'w');const child=spawn(process.execPath,['--import','tsx',script,dir,variant.startsWith('browser')?'browser':'writer'],{stdio:['ignore',log.fd,log.fd]});const closed=new Promise(r=>child.once('close',r));
   workers.push(child);const owner=await wait(()=>read(path.join(dir,'owner.json')),Boolean);const session=await read(path.join(owner.scope.directory,'session.json'));
   const tick=path.join(dir,variant.startsWith('browser')?'work/browser-ticks':'child-ticks');await wait(()=>fs.stat(tick),s=>s.size>10);
   const records=await Promise.all((await fs.readdir(path.join(owner.scope.directory,'resources'))).filter(n=>n.endsWith('.json')).map(n=>read(path.join(owner.scope.directory,'resources',n))));
   if(variant==='owner-and-supervisors-kill'){
    process.kill(session.supervisor.pid,'SIGKILL');for(const r of records)if(r.guard)process.kill(r.guard.pid,'SIGKILL');
   }
   process.kill(child.pid!,'SIGKILL');await closed;await log.close();
   // Immediate reclaim must finish old resource cleanup before granting a new writer.
   const next=await acquireLease(dir,'recovered');
   try{
    const proof=await read(path.join(owner.scope.directory,'session.json'));assert.equal(proof.status,'STOPPED');assert.ok(proof.resources.every((r:any)=>r.stopConfirmed));
    const size=(await fs.stat(tick)).size;await delay(500);assert.equal((await fs.stat(tick)).size,size,'Old writer continued after takeover');
    await assert.rejects(acquireLease(dir,'competitor'),/EEXIST/);
    process.kill(sentinel.pid!,0);
    report.cases.push({variant,status:'PASS',originalOwner:child.pid,oldSession:owner.scope.directory,stoppedResources:proof.resources,tickBytesAfterStop:size,unrelatedProcessAlive:true,competingWriterRejected:true});
   }finally{await next.release();}
  }
  report.status='PASS';
 }catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
 finally{sentinel.kill('SIGTERM');for(const worker of workers)if(worker.exitCode===null&&worker.signalCode===null)worker.kill('SIGTERM');}
 report.endedAt=Date.now();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({output,status:report.status,error:report.error}));
}
