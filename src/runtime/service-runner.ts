import net from 'node:net';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {startCommand,type RunnerContext} from './command-runner.js';
import {serviceTunnel} from './service-tunnel.js';
import {fileURLToPath} from 'node:url';
export type ServiceSpec={argv:string[];readyPath:string;readyStatus:number;timeoutMs:number};
async function reservePort(){return new Promise<number>((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=(s.address() as net.AddressInfo).port;s.close(e=>e?reject(e):resolve(port));});});}
export function ownedListener(port:number,groupPid:number|undefined){
 if(!groupPid)return false;const r=spawnSync('lsof',['-nP','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8'});if(r.status!==0)return false;
 return r.stdout.trim().split(/\s+/).some(pid=>{const p=spawnSync('ps',['-p',pid,'-o','pgid='],{encoding:'utf8'});return Number(p.stdout.trim())===groupPid;});
}
export function localURL(base:string,relative:string){const url=new URL(relative,base);if(url.origin!==base||url.hostname!=='127.0.0.1'||url.username||url.password)throw Error('Request escaped owned loopback service');return url.href;}

export function serviceStartupDiagnostic(stdout:string,stderr:string){
 const output=stdout+'\n'+stderr;
 if(/Executable (?:doesn't|does not) exist|browserType\.launch.*executable/i.test(output))return {category:'BROWSER_EXECUTABLE_MISSING',nextAction:'Use runtime-managed browser steps; preserve trusted PLAYWRIGHT_BROWSERS_PATH for child processes. Do not infer an application failure.'};
 if(/bootstrap_check_in|MachPortRendezvous|mach_port_rendezvous/i.test(output))return {category:'NESTED_BROWSER_DENIED',nextAction:'Move browser interactions to runtime-managed browser steps; service argv must only start the application. Do not disable browser sandboxing.'};
 return {category:'SERVICE_STARTUP_FAILED',nextAction:'Inspect both stdout and stderr and correct the observed startup failure before retrying.'};
}
export async function withService<T>(context:RunnerContext,project:string,spec:ServiceSpec,observe:(base:string)=>Promise<T>){
 context.signal.throwIfAborted();
 const remainingMs=context.deadline()-Date.now();
 if(remainingMs<=0)throw Error('Verification deadline reached before service startup');
 const servicePort=await reservePort(),tunnel=process.platform==='linux'&&context.isolation?.id==='codex-native-v1'?await serviceTunnel():undefined;
 const port=tunnel?.port??servicePort,base='http://127.0.0.1:'+port;
 const worker=fileURLToPath(new URL('../../src/runtime/service-bridge-worker.mjs',import.meta.url));
 const argv=spec.argv.map(a=>a.replaceAll('{PORT}',String(servicePort)));
 let proc:ReturnType<typeof startCommand>;
 try{proc=startCommand(tunnel?{...context,readRoots:[...context.readRoots??[],path.dirname(worker)]}:context,{argv:tunnel?[process.execPath,worker,String(servicePort),...argv]:argv,cwd:project,timeoutMs:Math.min(spec.timeoutMs,remainingMs),network:'loopback',env:{PORT:String(servicePort),HOST:'127.0.0.1',DATA_DIR:path.join(context.work,'service-data')}},tunnel?.transport);}catch(error){await tunnel?.close();throw error;}
 let result:T|undefined,error:string|undefined,ready=false,cleanup:any;const started=Date.now();
 try{while(Date.now()-started<Math.min(30000,spec.timeoutMs)&&Date.now()<context.deadline()){
  context.signal.throwIfAborted();if(proc.owned.closed)throw Error('Service exited before readiness: '+JSON.stringify({exit:proc.owned.exit,spawnError:proc.owned.spawnError,diagnostic:serviceStartupDiagnostic(proc.stdout,proc.stderr),stdoutTail:proc.stdout.slice(-12000),stderrTail:proc.stderr.slice(-4000)}));
  // Linux ingress is bound here and connected solely to this owned child's
  // pipes. The service port stays inside its separate network namespace.
  if(tunnel||ownedListener(port,proc.pid)){try{const r=await fetch(localURL(base,spec.readyPath),{signal:AbortSignal.timeout(1000),redirect:'error'});await r.arrayBuffer();if(r.status===spec.readyStatus){ready=true;break;}}catch{}}
  await new Promise(r=>setTimeout(r,100));
 }if(!ready)throw Error('Owned service did not become ready');result=await observe(base);
 }catch(e){error=String(e);}finally{try{await tunnel?.close();}finally{cleanup=await proc.finish();}}
 return {service:{base,port,servicePort,transport:tunnel?'owned-stdio':'owned-process-group',pid:proc.pid,ready,startedAt:started,cleanup,closed:cleanup.confirmed&&!ownedListener(port,proc.pid)},result,error};
}
