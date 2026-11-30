import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
/** Explicit real-model validation. Never imported by npm test. Requires the supported native environment.
 * Usage: node --import tsx tests/native/p1-native-smoke.ts --run-native --executor both
 * Generates model usage; all original runs, failures and evidence remain in the output directory.
 */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {runNext,productRoot} from '../../src/orchestration/next.js';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {backendId,type BackendId} from '../../src/backends/types.js';
const args=process.argv.slice(2),option=(name:string,fallback:string)=>{
 const i=args.indexOf('--'+name);if(i<0)return fallback;
 if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value: --'+name);return args[i+1];
};
if(!args.includes('--run-native'))throw Error('This script calls real models. Add --run-native after reading the source.');
const selected=option('executor','both'),engines:BackendId[]=selected==='both'?['codex','claude']:[backendId(selected)];
const selectedCase=option('case','both');
if(!['new','repair','both'].includes(selectedCase))throw Error('Invalid case');
const cases:('new'|'repair')[]=selectedCase==='both'?['new','repair']:[selectedCase as 'new'|'repair'];
const seconds=Number(option('max-seconds','1200'));if(!Number.isFinite(seconds)||seconds<=0)throw Error('Invalid max-seconds');
const roleSeconds={controller:Number(option('controller-seconds','90')),executor:Number(option('executor-seconds','600')),verifier:Number(option('verifier-seconds','180'))};
if(Object.values(roleSeconds).some(value=>!Number.isFinite(value)||value<=0))throw Error('Invalid role time limit');
const output=path.resolve(option('output',path.join(productRoot,'runtime-data','native-smoke-'+new Date().toISOString().replace(/[:.]/g,'-'))));
await fs.mkdir(path.dirname(output),{recursive:true});
await fs.mkdir(output,{recursive:false});
const report:any={startedAt:Date.now(),kind:'EXPLICIT_NATIVE_SMOKE',scope:'Selected new-library/existing-repository cases; independent commands run with current-user permissions. Not a broad success-rate benchmark.',parameters:{maxSeconds:seconds,roleSeconds,cases},runs:[],cost:'UNKNOWN'};
for(const executor of engines){
 for(const kind of cases){
  const taskRoot=path.join(output,executor+'-'+kind);await fs.mkdir(taskRoot);
  let repo:string|undefined;
  if(kind==='repair'){
   repo=path.join(taskRoot,'input');await fs.mkdir(repo);
   await fs.writeFile(path.join(repo,'index.mjs'),'export function sum(values){return values.reduce((a,b)=>a+b,1)}\n');
   await fs.writeFile(path.join(repo,'keep.txt'),'ORIGINAL\n');
  }
  const prompt='Deliver index.mjs exporting sum(values), which sums a finite numeric array, returns 0 for an empty array and leaves its input unchanged. No third-party dependencies. Include usage instructions and actually verify positive, negative, empty and unchanged-input cases.'+(repo?' Fix the existing implementation; preserve keep.txt exactly.':' Create a new library.');
  const row:any={executor,kind,prompt,startedAt:Date.now()};report.runs.push(row);
  try{
   const state=await runNext({executor,prompt,repo,maxSeconds:seconds,roleSeconds,dataDir:path.join(taskRoot,'records')});
   Object.assign(row,{status:state.status,runRoot:state.root,modelCalls:state.calls.length,cost:state.cost,delivery:state.delivery});
   if(state.status!=='SUCCESS')throw Error('Product did not sign SUCCESS: '+state.status);
   const work=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-native-smoke-'));let stopped=true;
   row.independentWork=work;
   try{
    await fs.cp(path.join(state.delivery,'source'),path.join(work,'project'),{recursive:true});
    const native=commandRunner({work,logDir:path.join(taskRoot,'independent-commands'),deadline:()=>row.startedAt+seconds*1000+60000,signal:new AbortController().signal,onStop:v=>{stopped=v;}});
    const checked=await native({argv:[process.execPath,'--input-type=module','-e',"import assert from 'node:assert/strict';import {sum} from './index.mjs';const v=[2,-5,11];assert.equal(sum(v),8);assert.deepEqual(v,[2,-5,11]);assert.equal(sum([]),0);assert.equal(sum([-2,-3]),-5);console.log('INDEPENDENT_PASS')"],cwd:path.join(work,'project'),timeoutMs:30000});
    row.independent=checked;
    if(checked.exit.code!==0||!checked.stdout.includes('INDEPENDENT_PASS')||!stopped)throw Error('Independent behavioral check failed');
    if(repo){
     if(await fs.readFile(path.join(repo,'keep.txt'),'utf8')!=='ORIGINAL\n'||await fs.readFile(path.join(repo,'index.mjs'),'utf8')!=='export function sum(values){return values.reduce((a,b)=>a+b,1)}\n')throw Error('Original input changed');
     if(await fs.readFile(path.join(state.delivery,'source','keep.txt'),'utf8')!=='ORIGINAL\n')throw Error('Preserved artifact changed');
    }
    row.independentStatus='PASS';
   }finally{row.independentStopped=stopped;if(stopped)await fs.rm(work,{recursive:true,force:true});}
  }catch(error){row.independentStatus='FAIL';row.error=String(error);process.exitCode=1;}
  finally{row.endedAt=Date.now();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));}
 }
}
report.endedAt=Date.now();report.status=report.runs.every((r:any)=>r.status==='SUCCESS'&&r.independentStatus==='PASS')?'PASS':'FAIL';
await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({output,status:report.status}));
