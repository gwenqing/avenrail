import path from 'node:path';
import {promises as fs} from 'node:fs';
import {SupervisorEventTail,SupervisorProgress} from './supervisor-progress.js';
import {armDeadline} from '../runtime/deadline-timer.js';
import {atomic} from '../state/atomic.js';
import type {NativeRequest,NativeResult} from '../backends/types.js';

/** Host-side watchdog for the supervisor's own diagnosis/repair/review calls.
 * Join execution and confirm cleanup before returning; a timeout never permits
 * an overlapping model process or replay of an unconfirmed write.
 */
export async function watchSupervisorCall(request:NativeRequest,
 execute:(request:NativeRequest)=>Promise<NativeResult>,
 options:{stallMs:number;maxMs:number;pollMs?:number}){
 const {stallMs,maxMs}=options;
 if(!Number.isFinite(stallMs)||stallMs<=0||!Number.isFinite(maxMs)||maxMs<stallMs)
  throw Error('Invalid supervisor call watchdog limits');
 request.signal.throwIfAborted();
 await fs.mkdir(request.dir,{recursive:true});
 const abort=new AbortController(),cancel=()=>abort.abort();
 const deadline=Math.min(request.deadline,Date.now()+maxMs);
 let reason:string|null=null,done=false,monitorError:unknown;
 const expire=()=>{reason??=Date.now()>=request.deadline?'task-deadline':'call-deadline';abort.abort();};
 const clear=armDeadline(deadline,expire);
 if(Date.now()>=deadline)expire();
 request.signal.addEventListener('abort',cancel,{once:true});
 if(request.signal.aborted)cancel();
 const progress=new SupervisorProgress(),tail=new SupervisorEventTail();
 const receipt=path.join(request.dir,'watchdog.json');
 let wake:(()=>void)|undefined;
 const completion=new Promise<void>(resolve=>{wake=resolve;});
 async function monitor(){
  while(!done&&!abort.signal.aborted){
   try{
    await tail.poll(path.join(request.dir,'stdout.jsonl'),event=>progress.event(event));
    const snapshot=progress.snapshot(stallMs);
    await atomic(receipt,{...snapshot,deadline,reason,stopConfirmed:false});
    if(snapshot.stalled){reason='execution-stall';abort.abort();break;}
   }catch(error){monitorError=error;reason='monitor-error';abort.abort();break;}
   let timer:NodeJS.Timeout|undefined;
   await Promise.race([completion,new Promise<void>(resolve=>{timer=setTimeout(resolve,options.pollMs??Math.min(1000,Math.max(10,stallMs/4)));})]);
   if(timer)clearTimeout(timer);
  }
 }
 const watching=monitor();
 let result:NativeResult|undefined;
 try{
  result=await execute({...request,signal:abort.signal,deadline});
 }finally{
  done=true;wake?.();await watching;
  clear();request.signal.removeEventListener('abort',cancel);
  await atomic(receipt,{...progress.snapshot(stallMs),deadline,reason,
   stopConfirmed:result?.stopConfirmed===true,status:result?.status??'EXECUTION_ERROR'});
 }
 if(!result.stopConfirmed)throw Error('STOP_UNCONFIRMED: supervisor model; inspect '+receipt);
 request.signal.throwIfAborted();
 if(monitorError)throw Error('Supervisor watchdog failed; inspect '+receipt);
 return {result,reason,receipt};
}
