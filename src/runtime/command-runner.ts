import {browserCacheRoot} from '../verification/browser.js';
import {createWriteStream,mkdirSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';
import type {Writable} from 'node:stream';
import {currentUser,codexIsolation,type CommandIsolation} from './isolation.js';
import {pythonPath,spawnSupervised} from './process-scope.js';
import {monitorOwned} from './process.js';
export type CommandInput={argv:string[];cwd:string;timeoutMs:number;network?:import('./isolation.js').IsolationInput['network'];env?:Record<string,string>;maxOutputBytes?:number;artifactOutput?:boolean;maxArtifactBytes?:number};
export type RunnerContext={taskEnvironment?:Record<string,string>;work:string;deadline:()=>number;signal:AbortSignal;onStop:(confirmed:boolean)=>void;readRoots?:string[];logDir?:string;writeRoots?:string[];denyRoots?:string[];isolation?:CommandIsolation};
// Node's child stdio uses Unix socketpairs. Linux sandboxed programs need
// ordinary pipes for stdout/stderr (libuv may silently discard socket output).
const relayOutput = `import os, subprocess, sys, threading
def copy(stream, fd):
    while data := os.read(stream.fileno(), 65536):
        while data:
            data = data[os.write(fd, data):]
child = subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
err = threading.Thread(target=copy, args=(child.stderr, 2))
err.start()
copy(child.stdout, 1)
err.join()
code = child.wait()
sys.exit(code if code >= 0 else 128 - code)`;
export function startCommand(input:RunnerContext,request:CommandInput,transport?:{connect:(stream:Writable)=>void;stdout:(bytes:Buffer)=>void}){
 const {argv,cwd,timeoutMs}=request;if(!Array.isArray(argv)||!argv.length||argv.some(a=>typeof a!=='string')||!Number.isFinite(timeoutMs)||timeoutMs<=0)throw Error('Invalid command request');
 input.signal.throwIfAborted();if(Date.now()>=input.deadline())throw Error('Total deadline reached');
 const browserCache=browserCacheRoot();
 const env:NodeJS.ProcessEnv={...input.taskEnvironment,PLAYWRIGHT_BROWSERS_PATH:browserCache,PATH:process.env.PATH,HOME:input.work,TMPDIR:input.work,LANG:'en_US.UTF-8'};
 for(const [key,value] of Object.entries(request.env??{})){if(!['PORT','HOST','DATA_DIR'].includes(key))throw Error('Unauthorized command environment name: '+key);env[key]=value;}
 const isolation=input.isolation??currentUser;
 const launch=isolation.launch({cwd,work:input.work,argv,network:request.network,readRoots:[...input.readRoots??[],browserCache],writeRoots:input.writeRoots,denyRoots:input.denyRoots});
 const sandboxArgv=launch.argv;
 const logDir=input.logDir?path.join(input.logDir,randomUUID()):undefined;if(logDir)mkdirSync(logDir,{recursive:true});const stdoutFile=logDir&&!transport?path.join(logDir,'stdout.log'):undefined,stderrFile=logDir?path.join(logDir,'stderr.log'):undefined;
 const usePipes=process.platform==='linux' && !transport && isolation===codexIsolation;
 const child=spawnSupervised(usePipes?pythonPath:launch.executable,usePipes?['-I','-S','-c',relayOutput,launch.executable,...sandboxArgv]:sandboxArgv,{cwd,env,shell:false,detached:true,stdio:[transport?'pipe':'ignore','pipe','pipe']});const owned=monitorOwned(child);input.onStop(false);
 let stdout='',stderr='',timedOut=false,captureError:unknown,outputBytes=0;const limit=request.maxOutputBytes??1024*1024;const outDecoder=new StringDecoder('utf8'),errDecoder=new StringDecoder('utf8');
 const streams=[stdoutFile?createWriteStream(stdoutFile,{flags:'wx'}):undefined,stderrFile?createWriteStream(stderrFile,{flags:'wx'}):undefined];
 for(const stream of streams)stream?.on('error',error=>{captureError=error;void owned.stop();});if(streams[0])child.stdout!.pipe(streams[0]);if(streams[1])child.stderr!.pipe(streams[1]);
 const capture=(bytes:Buffer,decoder:StringDecoder,which:'stdout'|'stderr')=>{outputBytes+=bytes.length;const decoded=decoder.write(bytes);if(which==='stdout')stdout=(stdout+decoded).slice(-limit);else stderr=(stderr+decoded).slice(-limit);if(outputBytes>(request.artifactOutput?(request.maxArtifactBytes??256*1024*1024):limit)&&!captureError){captureError=Error('Command output limit exceeded; raw capture: '+logDir);void owned.stop();}};
 if(transport)transport.connect(child.stdin!);
 child.stdout!.on('data',b=>{try{if(transport)transport.stdout(b);else capture(b,outDecoder,'stdout');}catch(error){captureError=error;void owned.stop();}});child.stderr!.on('data',b=>capture(b,errDecoder,'stderr'));
 const stop=()=>{void owned.stop().catch(()=>input.onStop(false));};input.signal.addEventListener('abort',stop,{once:true});
 const startedAt=Date.now(),timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(timeoutMs,input.deadline()-Date.now())));
 let finishPromise:Promise<any>|undefined;
 async function finish(){return finishPromise??=(async()=>{try{const e=await owned.stop();input.onStop(e.confirmed);stdout+=outDecoder.end();stderr+=errDecoder.end();await Promise.all(streams.map(stream=>stream?new Promise<void>(resolve=>{if(stream.writableFinished||stream.destroyed)resolve();else{stream.once('finish',resolve);stream.once('error',()=>resolve());}}):Promise.resolve()));if(captureError)throw captureError;if(!e.confirmed)throw Error('STOP_UNCONFIRMED');return {commandAccess:isolation.id,argv,cwd,sandboxArgv,pid:child.pid,startedAt,endedAt:Date.now(),stdout,stderr,stdoutFile,stderrFile,outputBytes,...e,timedOut};}finally{clearTimeout(timer);input.signal.removeEventListener('abort',stop);}})();}
 return {pid:child.pid,owned,get stdout(){return stdout;},get stderr(){return stderr;},finish};
}
export function commandRunner(input:RunnerContext){return async function run(request:CommandInput){const process=startCommand(input,request);await process.owned.close;return process.finish();};}
export type CommandRunner=ReturnType<typeof commandRunner>;
