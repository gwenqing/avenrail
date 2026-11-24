import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomic} from '../orchestration/run.js';

export function operatorEvidenceDigests(state:any){
 const automatic=state?.root&&path.join(path.resolve(state.root,'../..'),'supervisors')+path.sep;
 const notes=(state?.operatorObservations??[]).filter((note:any)=>note.sha256&&!(automatic&&note.source?.startsWith(automatic)));
 return [...new Set<string>(notes.map((note:any)=>note.sha256))].sort();
}

/** Explicit host-supplied diagnostics are retained as untrusted context, never acceptance or authority. */
export async function recordOperatorObservation(state:any,root:string,file:string,queued=false) {
 const source=path.resolve(file),stat=await fs.stat(source);
 if(!stat.isFile()||stat.size>65536)throw Error('Operator observation must be a file <=64 KiB');
 const bytes=await fs.readFile(source);if(bytes.length>65536)throw Error('Operator observation exceeds 64 KiB');
 const text=bytes.toString('utf8');
 if(queued&&!Buffer.from(text,'utf8').equals(bytes))throw Error('Queued operator observation must be UTF-8 text');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const dir=queued?path.join(root,'operator-observations','inbox'):path.join(root,'operator-observations');await fs.mkdir(dir,{recursive:true,mode:0o700});
 const rawRef=path.join(dir,randomUUID()+'.json');
 const observation={at:Date.now(),revision:state.revision,source,sha256,text,rawRef,trust:'External host-supplied diagnostic only. Not acceptance evidence, authorization, a scope change or a budget extension. Independently reproduce claims through normal checks.'};
 await atomic(rawRef,observation);state.operatorObservations??=[];state.operatorObservations.push(observation);
 return observation;
}

/** Only the task owner incorporates notes into run state, at a decision boundary. */
export async function receiveOperatorObservations(state:any,root:string){
 const dir=path.join(root,'operator-observations','inbox');
 const names=await fs.readdir(dir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
 const received=new Set((state.operatorObservations??[]).map((note:any)=>note.rawRef));
 const fresh=[];
 for(const name of names){
  const file=path.join(dir,name);
  if(!name.endsWith('.json')||received.has(file))continue;
  const note=JSON.parse(await fs.readFile(file,'utf8'));
  if(note.rawRef!==file||typeof note.text!=='string'||Buffer.byteLength(note.text)>65536||
     createHash('sha256').update(note.text).digest('hex')!==note.sha256)throw Error('Invalid queued operator observation');
  fresh.push({...note,revision:state.revision});
 }
 if(fresh.length)(state.operatorObservations??=[]).push(...fresh.sort((a,b)=>a.at-b.at));
 return fresh.length;
}
