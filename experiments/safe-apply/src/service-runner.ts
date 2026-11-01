import net from 'node:net';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {startCommand,type RunnerContext} from './command-runner.js';
export type ServiceSpec={argv:string[];readyPath:string;readyStatus:number;timeoutMs:number};
async function reservePort(){return new Promise<number>((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=(s.address() as net.AddressInfo).port;s.close(e=>e?reject(e):resolve(port));});});}
export function ownedListener(port:number,groupPid:number|undefined){
 if(!groupPid)return false;const r=spawnSync('/usr/sbin/lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8'});if(r.status!==0)return false;
 return r.stdout.trim().split(/\s+/).some(pid=>{const p=spawnSync('/bin/ps',['-p',pid,'-o','pgid='],{encoding:'utf8'});return Number(p.stdout.trim())===groupPid;});
}
export function localURL(base:string,relative:string){const url=new URL(relative,base);if(url.origin!==base||url.hostname!=='127.0.0.1'||url.username||url.password)throw Error('Request escaped owned loopback service');return url.href;}
export async function withService<T>(context:RunnerContext,project:string,spec:ServiceSpec,observe:(base:string)=>Promise<T>){
 const port=await reservePort(),base='http://127.0.0.1:'+port;const proc=startCommand(context,{argv:spec.argv.map(a=>a.replaceAll('{PORT}',String(port))),cwd:project,timeoutMs:Math.min(spec.timeoutMs,context.deadline()-Date.now()),network:'loopback',env:{PORT:String(port),HOST:'127.0.0.1',DATA_DIR:path.join(context.work,'service-data')}});
 let result:T|undefined,error:string|undefined,ready=false,cleanup:any;const started=Date.now();
 try{while(Date.now()-started<Math.min(30000,spec.timeoutMs)&&Date.now()<context.deadline()){
  context.signal.throwIfAborted();if(proc.owned.closed)throw Error('Service exited before readiness: '+proc.stderr);
  if(ownedListener(port,proc.pid)){try{const r=await fetch(localURL(base,spec.readyPath),{signal:AbortSignal.timeout(1000),redirect:'error'});await r.arrayBuffer();if(r.status===spec.readyStatus){ready=true;break;}}catch{}}
  await new Promise(r=>setTimeout(r,100));
 }if(!ready)throw Error('Owned service did not become ready');result=await observe(base);
 }catch(e){error=String(e);}finally{cleanup=await proc.finish();}
 return {service:{base,port,pid:proc.pid,ready,startedAt:started,cleanup,closed:cleanup.confirmed&&!ownedListener(port,proc.pid)},result,error};
}
