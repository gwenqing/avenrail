import {browserCacheRoot} from '../verification/browser.js';
import {createWriteStream,mkdirSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import type {Writable} from 'node:stream';
import {codexIsolation,type CommandIsolation} from './isolation.js';
import {spawnSupervised} from './process-scope.js';
import {monitorOwned} from './process.js';
export type CommandInput={argv:string[];cwd:string;timeoutMs:number;network?:import('./isolation.js').IsolationInput['network'];env?:Record<string,string>;maxOutputBytes?:number;artifactOutput?:boolean;maxArtifactBytes?:number};
export type RunnerContext={taskEnvironment?:Record<string,string>;adapterEnvironment?:Record<string,string>;adapterTempDir?:string;work:string;deadline:()=>number;signal:AbortSignal;onStop:(confirmed:boolean)=>void;readRoots?:string[];logDir?:string;writeRoots?:string[];denyRoots?:string[];isolation?:CommandIsolation};
export function startCommand(input:RunnerContext,request:CommandInput,transport?:{connect:(stream:Writable)=>void;stdout:(bytes:Buffer)=>void}){
 const {argv,cwd,timeoutMs}=request;if(!Array.isArray(argv)||!argv.length||argv.some(a=>typeof a!=='string')||!Number.isFinite(timeoutMs)||timeoutMs<=0)throw Error('Invalid command request');
 input.signal.throwIfAborted();if(Date.now()>=input.deadline())throw Error('Total deadline reached');
 // The trusted ACP adapter needs a dedicated TMPDIR that is not an ancestor of
 // CODEX_HOME: Codex deliberately refuses to create helper aliases below
 // the process temporary root. Keep this directory inside the writable task.
 const root=realpathSync(input.work),temp=input.adapterTempDir?realpathSync(input.adapterTempDir):root;
 if(input.adapterTempDir&&!temp.startsWith(root+path.sep))
  throw Error('ACP adapter temp directory escaped authorized work root');
 const browserCache=browserCacheRoot();
 const env:NodeJS.ProcessEnv={...input.taskEnvironment,PLAYWRIGHT_BROWSERS_PATH:browserCache,PATH:process.env.PATH,HOME:input.work,TMPDIR:temp,LANG:'en_US.UTF-8'};
 for(const [key,value] of Object.entries(request.env??{})){if(!['PORT','HOST','DATA_DIR'].includes(key))throw Error('Unauthorized command environment name: '+key);env[key]=value;}
 // Trusted ACP adapter authentication only. Never propagate arbitrary host env.
 for(const [key,value] of Object.entries(input.adapterEnvironment??{})){
  if(!['CODEX_API_KEY','ANTHROPIC_API_KEY','NO_BROWSER'].includes(key)||typeof value!=='string'||!value||value.includes('\0'))
   throw Error('Unauthorized adapter environment');
  env[key]=value;
 }
 const launch=(input.isolation??codexIsolation).launch({cwd,work:input.work,argv,network:request.network,readRoots:[...input.readRoots??[],browserCache],writeRoots:input.writeRoots,denyRoots:input.denyRoots});
 const sandboxArgv=launch.argv;
 const logDir=input.logDir?path.join(input.logDir,randomUUID()):undefined;if(logDir)mkdirSync(logDir,{recursive:true});const stdoutFile=logDir&&!transport?path.join(logDir,'stdout.log'):undefined,stderrFile=logDir?path.join(logDir,'stderr.log'):undefined;
 const child=spawnSupervised(launch.executable,sandboxArgv,{cwd,env,shell:false,detached:true,stdio:[transport?'pipe':'ignore','pipe','pipe']});const owned=monitorOwned(child);input.onStop(false);
 let stdout='',stderr='',timedOut=false,captureError:unknown,outputBytes=0;const limit=request.maxOutputBytes??1024*1024;const outDecoder=new StringDecoder('utf8'),errDecoder=new StringDecoder('utf8');
 const streams=[stdoutFile?createWriteStream(stdoutFile,{flags:'wx'}):undefined,stderrFile?createWriteStream(stderrFile,{flags:'wx'}):undefined];
 for(const stream of streams)stream?.on('error',error=>{captureError=error;void owned.stop();});if(streams[0])child.stdout!.pipe(streams[0]);if(streams[1])child.stderr!.pipe(streams[1]);
 const capture=(bytes:Buffer,decoder:StringDecoder,which:'stdout'|'stderr')=>{outputBytes+=bytes.length;const decoded=decoder.write(bytes);if(which==='stdout')stdout=(stdout+decoded).slice(-limit);else stderr=(stderr+decoded).slice(-limit);if(outputBytes>(request.artifactOutput?(request.maxArtifactBytes??256*1024*1024):limit)&&!captureError){captureError=Error('Command output limit exceeded; raw capture: '+logDir);void owned.stop();}};
 if(transport)transport.connect(child.stdin!);
 child.stdout!.on('data',b=>{try{if(transport)transport.stdout(b);else capture(b,outDecoder,'stdout');}catch(error){captureError=error;void owned.stop();}});child.stderr!.on('data',b=>capture(b,errDecoder,'stderr'));
 const stop=()=>{void owned.stop().catch(()=>input.onStop(false));};input.signal.addEventListener('abort',stop,{once:true});
 const startedAt=Date.now(),timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(timeoutMs,input.deadline()-Date.now())));
 let finishPromise:Promise<any>|undefined;
 async function finish(){return finishPromise??=(async()=>{try{const e=await owned.stop();input.onStop(e.confirmed);
 // An escaped/unkillable descendant can keep stderr open after bounded stop.
 // Do not await pipe/file completion in that case. Release capture handles, but
 // preserve failed stop evidence and the ownership journal for outer recovery.
 if(!e.confirmed){for(const stream of streams)stream?.destroy();child.stdin?.destroy();child.stdout?.destroy();child.stderr?.destroy();child.unref();throw Error('STOP_UNCONFIRMED');}
 stdout+=outDecoder.end();stderr+=errDecoder.end();await Promise.all(streams.map(stream=>stream?new Promise<void>(resolve=>{if(stream.writableFinished||stream.destroyed)resolve();else{stream.once('finish',resolve);stream.once('error',()=>resolve());}}):Promise.resolve()));if(captureError)throw captureError;if(!e.confirmed)throw Error('STOP_UNCONFIRMED');return {argv,cwd,sandboxArgv,pid:child.pid,startedAt,endedAt:Date.now(),stdout,stderr,stdoutFile,stderrFile,outputBytes,...e,timedOut};}finally{clearTimeout(timer);input.signal.removeEventListener('abort',stop);}})();}
 return {pid:child.pid,owned,get stdout(){return stdout;},get stderr(){return stderr;},finish};
}
export function commandRunner(input:RunnerContext){return async function run(request:CommandInput){const process=startCommand(input,request);await process.owned.close;return process.finish();};}
export type CommandRunner=ReturnType<typeof commandRunner>;
