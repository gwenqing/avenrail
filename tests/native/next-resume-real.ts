import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
const root=path.resolve('runtime-data/cold-resume-'+Date.now()),data=path.join(root,'T07');await fs.mkdir(root,{recursive:true});const output=await fs.open(path.join(root,'first.log'),'wx');
function start(args:string[],fd:number){return spawn(process.execPath,[path.resolve('lib/cli/cli.js'),...args],{cwd:process.cwd(),stdio:['ignore',fd,fd]});}
const first=start(['run','--task',path.resolve('tests/fixtures/tasks/next-acceptance/T06.md'),'--data-dir',data,'--max-seconds','1200'],output.fd);const firstClosed=new Promise<void>(resolve=>first.once('close',()=>resolve()));let paused:any,p:string|undefined;
const limit=Date.now()+1200000;
while(Date.now()<limit){try{const ids=await fs.readdir(path.join(data,'runs'));p=path.join(data,'runs',ids[0],'run.json');const s=JSON.parse(await fs.readFile(p,'utf8'));if(s.status!=='RUNNING')break;if(s.history.some((h:any)=>h.decision.kind==='delegate'&&h.result?.candidateId)){first.kill('SIGTERM');break;}}catch{}await new Promise(r=>setTimeout(r,100));}
await firstClosed;await output.close();if(!p)throw Error('No persisted run');paused=JSON.parse(await fs.readFile(p,'utf8'));await fs.writeFile(path.join(root,'paused.json'),JSON.stringify(paused,null,2));
if(!paused.stopConfirmed||paused.status!=='CANCELLED')throw Error('No safely cancelled checkpoint; no second writer started');
const output2=await fs.open(path.join(root,'resume.log'),'wx');const second=start(['resume',paused.id,'--data-dir',data],output2.fd);await new Promise<void>(resolve=>second.once('close',()=>resolve()));await output2.close();const resumed=JSON.parse(await fs.readFile(p,'utf8'));
const invariants={originalPreserved:paused.originalRequest===resumed.originalRequest,deadlinePreserved:paused.deadline===resumed.deadline,workspacePreserved:paused.work===resumed.work,callsNotReset:resumed.calls.length>=paused.calls.length,historyPreserved:JSON.stringify(resumed.history.slice(0,paused.history.length))===JSON.stringify(paused.history),stopped:resumed.stopConfirmed};
const result={root,id:resumed.id,status:resumed.status==='SUCCESS'&&Object.values(invariants).every(Boolean)?'PASS':'FAIL',taskStatus:resumed.status,invariants,remainingAtResumeMs:paused.deadline-paused.endedAt,finalRoot:resumed.root,delivery:resumed.delivery};await fs.writeFile(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=result.status==='PASS'?0:3;
