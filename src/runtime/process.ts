import {readdirSync,readFileSync} from 'node:fs';
import type {ChildProcess} from 'node:child_process';
export function groupActive(pid:number|undefined){if(!pid)return false;if(process.platform==='linux'){
 try{for(const entry of readdirSync('/proc')){if(!/^\d+$/.test(entry))continue;try{const raw=readFileSync('/proc/'+entry+'/stat','utf8'),fields=raw.slice(raw.lastIndexOf(')')+2).split(' ');if(Number(fields[2])===pid&&!['Z','X'].includes(fields[0]))return true;}catch(error){if(!['ENOENT','ESRCH'].includes((error as NodeJS.ErrnoException).code??''))return true;}}return false;}catch{return true;}
 }try{process.kill(-pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}}
export function signalOwnedGroup(pid:number|undefined,signal:NodeJS.Signals){if(!pid)return;try{process.kill(-pid,signal);}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}}
export function monitorOwned(child:ChildProcess){
 let closed=false,exit:{code:number|null;signal:NodeJS.Signals|null}={code:null,signal:null},spawnError:string|undefined;
 const close=new Promise<void>(resolve=>{child.once('error',e=>{spawnError=String(e);});child.once('close',(code,signal)=>{closed=true;exit={code,signal};resolve();});});
 const wait=async(ms:number)=>{let timer:NodeJS.Timeout|undefined;await Promise.race([close,new Promise<void>(r=>{timer=setTimeout(r,ms);})]);if(timer)clearTimeout(timer);};
 let stopPromise:Promise<{confirmed:boolean;closed:boolean;groupActive:boolean;cleanupMs:number;exit:typeof exit;spawnError:string|undefined}>|undefined;
 return {close,get closed(){return closed;},get exit(){return exit;},get spawnError(){return spawnError;},
 stop(){return stopPromise??=(async()=>{const started=Date.now();if(!closed||groupActive(child.pid)){signalOwnedGroup(child.pid,'SIGTERM');const until=Date.now()+3000;while((!closed||groupActive(child.pid))&&Date.now()<until)await new Promise(r=>setTimeout(r,25));if(!closed||groupActive(child.pid)){signalOwnedGroup(child.pid,'SIGKILL');const killUntil=Date.now()+5000;while((!closed||groupActive(child.pid))&&Date.now()<killUntil)await new Promise(r=>setTimeout(r,25));}}const active=groupActive(child.pid);return {confirmed:closed&&!active,closed,groupActive:active,cleanupMs:Date.now()-started,exit,spawnError};})();},
 evidence(){const active=groupActive(child.pid);return {confirmed:closed&&!active,closed,groupActive:active,exit,spawnError};}};
}
