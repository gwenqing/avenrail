import {createWriteStream,mkdirSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import {scopedFilesystem} from './permissions.js';
import {spawn} from 'node:child_process';
import {codexPath} from './executors/codex.js';
import {monitorOwned} from './process.js';
export type CommandInput={argv:string[];cwd:string;timeoutMs:number;network?:'none'|'loopback';env?:Record<string,string>;maxOutputBytes?:number};
export type RunnerContext={work:string;deadline:()=>number;signal:AbortSignal;onStop:(confirmed:boolean)=>void;readRoots?:string[];logDir?:string};
export function startCommand(input:RunnerContext,request:CommandInput){
 const {argv,cwd,timeoutMs}=request;if(!Array.isArray(argv)||!argv.length||argv.some(a=>typeof a!=='string')||!Number.isFinite(timeoutMs)||timeoutMs<=0)throw Error('Invalid command request');
 input.signal.throwIfAborted();if(Date.now()>=input.deadline())throw Error('Total deadline reached');
 const env:NodeJS.ProcessEnv={PATH:process.env.PATH,HOME:input.work,TMPDIR:input.work,LANG:'en_US.UTF-8'};
 for(const [key,value] of Object.entries(request.env??{})){if(!['PORT','HOST','DATA_DIR'].includes(key))throw Error('Unauthorized command environment name: '+key);env[key]=value;}
 const filesystem=scopedFilesystem({readRoots:input.readRoots??[],writeRoots:[cwd,input.work],executables:[process.execPath,codexPath]});
 const profile=['-P','avenrail-command','-c','permissions.avenrail-command.filesystem='+filesystem,...(request.network==='loopback'?['--enable','network_proxy','-c','permissions.avenrail-command.network.enabled=true','-c','permissions.avenrail-command.network.allow_local_binding=true','-c','permissions.avenrail-command.network.domains={"localhost"="allow","127.0.0.1"="allow","::1"="allow"}']:['-c','permissions.avenrail-command.network.enabled=false'])];
 const sandboxArgv=['sandbox',...profile,'--include-managed-config','--cd',cwd,'--',...argv];
 const logDir=input.logDir?path.join(input.logDir,randomUUID()):undefined;if(logDir)mkdirSync(logDir,{recursive:true});const stdoutFile=logDir?path.join(logDir,'stdout.log'):undefined,stderrFile=logDir?path.join(logDir,'stderr.log'):undefined;
 const child=spawn(codexPath,sandboxArgv,{cwd,env,shell:false,detached:true,stdio:['ignore','pipe','pipe']});const owned=monitorOwned(child);input.onStop(false);
 let stdout='',stderr='',timedOut=false,captureError:unknown,outputBytes=0;const limit=request.maxOutputBytes??1024*1024;const outDecoder=new StringDecoder('utf8'),errDecoder=new StringDecoder('utf8');
 const streams=[stdoutFile?createWriteStream(stdoutFile,{flags:'wx'}):undefined,stderrFile?createWriteStream(stderrFile,{flags:'wx'}):undefined];
 for(const stream of streams)stream?.on('error',error=>{captureError=error;void owned.stop();});if(streams[0])child.stdout!.pipe(streams[0]);if(streams[1])child.stderr!.pipe(streams[1]);
 const capture=(bytes:Buffer,decoder:StringDecoder,which:'stdout'|'stderr')=>{outputBytes+=bytes.length;const decoded=decoder.write(bytes);if(which==='stdout')stdout=(stdout+decoded).slice(-limit);else stderr=(stderr+decoded).slice(-limit);if(outputBytes>limit&&!captureError){captureError=Error('Command output limit exceeded; raw capture: '+logDir);void owned.stop();}};
 child.stdout!.on('data',b=>capture(b,outDecoder,'stdout'));child.stderr!.on('data',b=>capture(b,errDecoder,'stderr'));
 const stop=()=>{void owned.stop().catch(()=>input.onStop(false));};input.signal.addEventListener('abort',stop,{once:true});
 const startedAt=Date.now(),timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(timeoutMs,input.deadline()-Date.now())));
 let finishPromise:Promise<any>|undefined;
 async function finish(){return finishPromise??=(async()=>{try{const e=await owned.stop();input.onStop(e.confirmed);stdout+=outDecoder.end();stderr+=errDecoder.end();await Promise.all(streams.map(stream=>stream?new Promise<void>(resolve=>{if(stream.writableFinished||stream.destroyed)resolve();else{stream.once('finish',resolve);stream.once('error',()=>resolve());}}):Promise.resolve()));if(captureError)throw captureError;if(!e.confirmed)throw Error('STOP_UNCONFIRMED');return {argv,cwd,sandboxArgv,pid:child.pid,startedAt,endedAt:Date.now(),stdout,stderr,stdoutFile,stderrFile,outputBytes,...e,timedOut};}finally{clearTimeout(timer);input.signal.removeEventListener('abort',stop);}})();}
 return {pid:child.pid,owned,get stdout(){return stdout;},get stderr(){return stderr;},finish};
}
export function commandRunner(input:RunnerContext){return async function run(request:CommandInput){const process=startCommand(input,request);await process.owned.close;return process.finish();};}
export type CommandRunner=ReturnType<typeof commandRunner>;
