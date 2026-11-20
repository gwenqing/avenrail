import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {supervisorFile,pythonPath,type ProcessScope} from '../runtime/process-scope.js';
export async function acquireLease(data:string,runId:string){
 await fs.mkdir(data,{recursive:true});
 const child=spawn(pythonPath,[supervisorFile,'lease',data,runId,String(process.pid),randomUUID()],{detached:true,stdio:['pipe','pipe','pipe']});
 let output='',errors='',spawnError:unknown;
 child.stdout.on('data',b=>{output+=b.toString();});child.stderr.on('data',b=>{errors=(errors+b).slice(-4000);});child.stdin.on('error',()=>{});
 const closed=new Promise<number|null>(resolve=>{child.once('error',e=>{spawnError=e;});child.once('close',resolve);});
 const ready=await new Promise<any>((resolve,reject)=>{
  const timeout=()=>{child.stdin.end();reject(Error('Process supervisor stopped making progress while acquiring the task lock'));};
  let timer=setTimeout(timeout,20000),consumed=0;
  const inspect=()=>{const end=output.lastIndexOf('\n')+1;const lines=output.slice(consumed,end).split('\n');consumed=end;for(const line of lines){try{const value=JSON.parse(line);if(value.ready){clearTimeout(timer);child.stdout.off('data',inspect);resolve(value);return;}if(Number.isInteger(value.cleanupProgress?.completed)&&Number.isInteger(value.cleanupProgress?.total)){clearTimeout(timer);timer=setTimeout(timeout,20000);}}catch{}}};
  child.stdout.on('data',inspect);void closed.then(()=>{clearTimeout(timer);reject(Error(errors||String(spawnError??'Process supervisor exited before lock acquisition')));});inspect();
 });
 let release:Promise<void>|undefined;
 return {file:ready.file as string,scope:ready.scope as ProcessScope,recovered:ready.recovered,
  release(){return release??=(async()=>{child.stdin.end('release\n');const code=await closed;if(code!==0)throw Error(errors||'Process cleanup not confirmed');const result=output.trim().split('\n').map(line=>JSON.parse(line)).at(-1);if(!result?.stopConfirmed)throw Error('STOP_UNCONFIRMED: process supervisor');})();}};
}

export async function assertControlLocation(data:string){await fs.mkdir(data,{recursive:true});await checkControlLocation(data);}
export async function checkControlLocation(data:string){const {tmpdir}=await import('node:os');const real=await fs.realpath(data);for(const root of ['/private/tmp',tmpdir()]){const resolved=await fs.realpath(root).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!resolved)continue;if(real===resolved||real.startsWith(resolved+path.sep))throw Error('Unsafe control directory in a native task-writable temporary root: '+real+'. Run the product from a directory outside temporary roots; no sandbox override is supported.');}}
