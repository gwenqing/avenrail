import path from 'node:path';
import {promises as fs} from 'node:fs';
import {pathToFileURL} from 'node:url';
import type {RunNextInput} from '../orchestration/next.js';
import {loadTaskEnvironment} from '../runtime/task-environment.js';
import {acquireLease,assertControlLocation} from '../workspace/workspace.js';
import {approvedRuntimeEntry,archivedVerificationRuntime,canonicalRuntime as productRoot} from '../orchestration/supervisor-runtime.js';

async function runNext(input:RunNextInput){return (await import('../orchestration/next.js')).runNext(input);}

// Direct resume participates in the same task ownership lock even while a supervised
// worker is parked or its supervisor is restarting between worker attempts.
export async function resumeDirect(input:RunNextInput){
  const id=input.resumeId!;
  if(!id||id==='.'||id==='..'||path.basename(id)!==id)throw Error('Invalid run ID');
  const data=path.resolve(input.dataDir??path.join(productRoot,'runtime-data'));
  const root=path.join(data,'runs',id);
  await assertControlLocation(data);
  const owner=await acquireLease(path.join(data,'task-owners',id),id);
  try{
    const read=async(file:string)=>JSON.parse(await fs.readFile(file,'utf8'));
    const optional=async(file:string)=>read(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    const published=await optional(path.join(root,'supervision.json'));
    if(!published?.id)return await runNext(input);
    if(!/^[a-f0-9-]{36}$/.test(published.id))throw Error('Invalid supervisor identity');
    const control=path.join(data,'supervisors',published.id);
    const record=await optional(path.join(control,'supervisor.json'));
    if(!record&&published.repairs)throw Error('Missing approved supervisor runtime record');
    if(!record)return await runNext(input);
    if(record.id!==published.id||record.runId!==id)throw Error('Supervised task identity changed');
    if(!record.runtime||record.runtime===productRoot)return await runNext(input);
    const runtime=record.runtime;
    let compiled=false,expectedProductVersion:string;
    if(record.recoveryVerificationId){
      const state=await read(path.join(root,'run.json'));
      if(state.root!==root||state.id!==id)throw Error('Archived task identity changed');
      const environment=await loadTaskEnvironment(input.envFile??state.environment?.file);
      const backend=input.executor??state.executorBackend??'codex';
      const model=input.model===undefined?(state.executorBackend??'codex')===backend?state.executorModel??null:null:input.model;
      if(await archivedVerificationRuntime(state,record.recoveryVerificationId,backend,model,environment.digest)!==runtime)
        throw Error('Archived supervisor runtime changed');
      expectedProductVersion=path.basename(runtime);
    }else{
      const approval=record.repairs?.at(-1)?.approval;
      if(!approval){
        if(published.repairs||record.repairs?.length)throw Error('Missing approved supervisor runtime record');
        return await runNext(input); // Legacy records without a selected repair.
      }
      ({compiled,expectedProductVersion}=await approvedRuntimeEntry(control,runtime,approval));
    }
    const entry=pathToFileURL(path.join(runtime,compiled?'lib/orchestration/next.js':'src/orchestration/next.ts')).href;
    const selected=compiled?await import(entry):await (await import('tsx/esm/api')).tsImport(entry,import.meta.url);
    return await selected.runNext({...input,expectedProductVersion});
  }finally{await owner.release();}
}
