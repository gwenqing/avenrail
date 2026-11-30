import {checkBuild} from '../workspace/build-identity.js';
import {digest,fileManifest} from '../workspace/project.js';
import {taskResultSummary} from '../state/task-result.js';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {acquireLease} from '../workspace/workspace.js';
import {supervisorFailureSignature} from './supervisor-policy.js';
import type {SupervisedInput,SupervisedProgress} from './supervisor.js';

export type SessionIdentity={id:string;runId:string;deadline:number|null;hostVersion?:string;extensions:number};
export type HostRequest={input:SupervisedInput;options:{runtimeRoot?:string;pollMs?:number;compactResult?:boolean};identity:SessionIdentity;restart:number};
type Notice={progress:SupervisedProgress}|{recorded:string};
type Reply=Notice|{result:any}|{error:string};
const entry=fileURLToPath(import.meta.url);
class SessionExit extends Error {}

/** A private IPC channel carries the invocation. Only the owning CLI forwards cancellation.
 * Losing the CLI connection leaves its detached task host alive to finish the run. */
function invoke(kind:'host'|'session',request:HostRequest,notice:(message:Notice)=>void,signal:AbortSignal){
    const child=fork(entry,[kind],{detached:kind==='host',stdio:['ignore','ignore','ignore','ipc'],
        execArgv:entry.endsWith('.ts')?['--import',fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs',import.meta.url))]:[]});
    return new Promise<any>((resolve,reject)=>{
        let reply:{result:any}|{error:string}|undefined;
        const cancel=()=>{if(child.connected)child.send({cancel:true},()=>{});};
        child.on('message',(message:Reply)=>{
            if('progress' in message||'recorded' in message)notice(message);
            else reply=message;
        });
        child.once('error',reject);
        child.once('close',(code,killed)=>{
            signal.removeEventListener('abort',cancel);
            if(reply&&'result' in reply)resolve(reply.result);
            else if(reply)reject(Error(reply.error));
            else reject(new SessionExit(kind+' exited before returning a result ('+(killed??code)+')'));
        });
        child.send({request},error=>{if(error&&child.connected)reject(error);});
        signal.addEventListener('abort',cancel,{once:true});
        if(signal.aborted)cancel();
    });
}

export async function superviseInHost(req:HostRequest){
    const {onProgress,onRecorded,...input}=req.input;
    const abort=new AbortController(),cancel=()=>abort.abort();
    process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
    try{
        return await keepRunning('host',{...req,input},notice=>{
            if('progress' in notice)onProgress?.(notice.progress);
            else onRecorded?.(notice.recorded);
        },abort.signal);
    }finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
}

async function ownTask(req:HostRequest,notify:(message:Notice)=>void,signal:AbortSignal){
    const {runId,id}=req.identity,data=req.input.dataDir!;
    const lease=await acquireLease(path.join(data,'task-owners',runId),runId);
    try{
        // A closed IPC channel cancels the previous host's session. Let that session
        // release its own OS lock; never signal a process discovered through a PID file.
        for(;;){
            try{return await keepRunning('session',req,notify,signal);}
            catch(error){
                if(!req.restart||!lease.recovered||!String(error).includes('EEXIST')||signal.aborted||
                    req.identity.deadline!==null&&Date.now()>=req.identity.deadline)throw error;
                const previous=lease.recovered.owner;
                const lock=JSON.parse(await fs.readFile(path.join(data,'supervisor-locks','active.lock'),'utf8'));
                if(lock.runId!==id||lock.status!=='RUNNING'||lock.owner?.boot!==previous.boot||
                    lock.owner.ppid!==previous.pid||lock.owner.parentUnique!==previous.unique)throw error;
                await delay(500);
            }
        }
    }finally{await lease.release();}
}

async function keepRunning(kind:'host'|'session',req:HostRequest,notify:(message:Notice)=>void,signal:AbortSignal){
    const {runId,deadline}=req.identity;
    const data=req.input.dataDir!,root=path.join(data,'runs',runId);
    const previousExits=new Map<string,string>();
    let settling=false;
    for(;;){
        try{return await invoke(kind,req,notify,signal);}
        catch(error){
            if(!(error instanceof SessionExit))throw error;
            if(settling)throw Error('STOP_UNCONFIRMED: '+kind+' exited during final cleanup for '+runId);
            settling=signal.aborted||deadline!==null&&Date.now()>=deadline;
            req.restart++;
            const published=await fs.readFile(path.join(root,'supervision.json'),'utf8').then(JSON.parse)
                .catch(e=>{if(e.code==='ENOENT')return null;throw e;});
            if(!settling){
                const state=await fs.readFile(path.join(root,'run.json'),'utf8').then(JSON.parse)
                    .catch(e=>{if(e.code==='ENOENT')return null;throw e;});
                const key=JSON.stringify([error.message,supervisorFailureSignature(state)]);
                const previous=previousExits.get(key);
                const dir=path.join(root,'process-exits');await fs.mkdir(dir,{recursive:true});
                const current=path.join(await fs.mkdtemp(path.join(dir,kind+'-')),'exit.json');
                await fs.writeFile(current,JSON.stringify({kind,runId,reason:error.message,previous,at:Date.now(),
                    ...previous?{status:'STOP_UNCONFIRMED',phase:'no-new-evidence',stopConfirmed:false}:{}}),{flag:'wx',mode:0o600});
                if(previous){
                    const reason='Repeated '+kind+' exit without new task evidence. Process cleanup is unconfirmed.';
                    const stopped={...state,id:runId,runRoot:root,status:'STOP_UNCONFIRMED',phase:'no-new-evidence',
                        stopConfirmed:false,error:reason,evidence:{failure:current},
                        ...published?{supervision:{...published,status:'STOP_UNCONFIRMED',phase:'no-new-evidence',error:reason,noProgress:{previous,current}}}:{}};
                    notify({progress:{runId,status:stopped.status,phase:stopped.phase,attempt:published?.attempts??0,reason,adviceRef:current}});
                    return req.options.compactResult?taskResultSummary(stopped,data):stopped;
                }
                previousExits.set(key,current);
            }
            notify({progress:{runId,status:'RUNNING',phase:'recovering',attempt:published?.attempts??0,
                action:kind==='host'?'task-host-restart':'supervisor-restart',reason:error.message}});
            if(!settling){
                const remaining=deadline===null?Infinity:Math.max(1,deadline-Date.now());
                await delay(Math.min(remaining,30000,250*2**Math.min(7,req.restart-1)),undefined,{signal}).catch(()=>{});
            }
        }
    }
}

if(process.argv[1]&&path.resolve(process.argv[1])===entry&&process.send){
    const abort=new AbortController();
    const cancel=()=>abort.abort();
    process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
    const send=(message:Reply)=>new Promise<void>(resolve=>{
        if(process.connected)process.send!(message,()=>resolve());else resolve();
    });
    if(process.argv[2]==='session')process.once('disconnect',cancel);
    let started=false;
    process.on('message',async (message:{cancel?:boolean;request?:HostRequest})=>{
        if(message.cancel){cancel();return;}
        if(started||!message.request)return;
        started=true;
        const req=message.request;
        try{
            if(req.identity.hostVersion){
                const runtime=path.resolve(path.dirname(entry),'../..');
                const version=digest(JSON.stringify(await fileManifest(path.join(runtime,'src'))));
                if(version!==req.identity.hostVersion)throw Error('Supervisor source changed since CLI invocation');
                if(entry.endsWith('.js'))await checkBuild(runtime,version);
            }
            const notice=(event:Notice)=>{void send(event);};
            const result=process.argv[2]==='host'?await ownTask(req,notice,abort.signal):
                await (await import('./supervisor.js')).runSupervisorSession(req,notice,abort.signal);
            await send({result:process.argv[2]==='session'&&req.options.compactResult?taskResultSummary(result,req.input.dataDir!):result});
        }catch(error){await send({error:String(error)});}
        finally{if(process.connected)process.disconnect?.();process.off('SIGTERM',cancel);process.off('SIGINT',cancel);}
    });
}
