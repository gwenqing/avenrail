import {preflight} from './preflight.js';
import {previewNext} from './preview-next.js';
import {runNext,productRoot} from './next.js';
import {doctor} from './doctor.js';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {runTask} from './run.js';
import {codexPath} from './executors/codex.js';
import {verify,serve,validateDelivery} from './web.js';
const args=process.argv.slice(2),command=args.shift();const data=command==='preflight'?'':path.resolve(option('data-dir',path.join(productRoot,'runtime-data')));
function option(name:string,fallback:string){const i=args.indexOf('--'+name);return i<0?fallback:args[i+1];}
function runRoot(id:string){if(!id||path.basename(id)!==id)throw Error('Invalid run ID');return path.join(data,'runs',id);}
async function candidateDir(id:string,candidateId:string){if(!candidateId)throw Error('Candidate ID required');const base=path.join(runRoot(id),'candidates');for(const name of await fs.readdir(base)){const dir=path.join(base,name);try{const m=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));if(m.candidateId===candidateId)return dir;}catch{}}throw Error('Candidate not found');}
try {
if(command==='preflight'){
 const flags=args.slice(1);let argumentError='';
 if(args.length!==5||flags[0]!=='--data-dir'||flags[2]!=='--repo'||!flags[1]||!flags[3])argumentError='用法: preflight RUN_ID --data-dir /absolute/records --repo /absolute/original（不接收授权或应用标记）';
 const r=await preflight({runId:args[0]??'',dataDir:option('data-dir',''),repo:option('repo',''),argumentError});console.log(JSON.stringify(r,null,2));process.exitCode=r.exitCode;
}
else if(command==='doctor'){const r=await doctor(Number(option('max-seconds','300')));console.log(JSON.stringify(r,null,2));process.exitCode=r.status==='PASS'?0:r.status==='CANCELLED'?130:3;}
else if(command==='run'&&!args.includes('--legacy-profile')){if(args.includes('--profile'))throw Error('Use --legacy-profile explicitly for old examples');const prompt=option('prompt','')||(option('task','')?await fs.readFile(option('task',''),'utf8'):'');const r=await runNext({prompt,dataDir:data,repo:option('repo','')||undefined,maxSeconds:Number(option('max-seconds','1200')),maxDecisions:Number(option('max-decisions','24')),maxWork:Number(option('max-work-segments','12'))});console.log(JSON.stringify(r,null,2));process.exitCode=r.status==='SUCCESS'?0:r.status==='VERIFIED_CANDIDATE'?2:3;}
else if(command==='run'){const r=await runTask({taskFile:option('task','tasks/2048.md'),profile:option('legacy-profile','web-2048'),maxAttempts:Number(option('max-attempts','3')),maxSeconds:Number(option('max-seconds','1200'))});console.log(JSON.stringify(r,null,2));process.exitCode=r.status==='SUCCESS'?0:r.status==='CANCELLED'?130:r.status==='ERROR'?4:r.status==='PARTIAL'||r.status==='DEADLINE'?2:3;}
else if(command==='resume'){const r=await runNext({prompt:'',resumeId:args[0],dataDir:data,maxSeconds:1200});console.log(JSON.stringify(r,null,2));process.exitCode=r.status==='SUCCESS'?0:3;}
else if(command==='inspect'){const r=JSON.parse(await fs.readFile(path.join(runRoot(args[0]),'run.json'),'utf8'));if(r.status==='RUNNING')r.observation='Not finalized; stop state unknown. No automatic resume.';console.log(JSON.stringify(r,null,2));}
else if(command==='verify'){const root=runRoot(args[0]),r=JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8'));if(r.mode==='next')throw Error('Next verification is controller-managed; resume a confirmed stopped checkpoint to continue');if(r.groupActive||r.status==='RUNNING')throw Error('Writer not confirmed stopped');const output=path.join(root,'candidates',new Date().toISOString().replace(/[:.]/g,'-')),selected=option('candidate','');const input=selected?path.join(await candidateDir(args[0],selected),'source'):r.delivery?path.join(r.delivery,'source'):r.candidates?.length?path.join(r.candidates.at(-1).output,'source'):path.join(root,'source');const result=await verify(input,output,r.taskHash,undefined,r.profile);console.log(JSON.stringify({output,...result},null,2));process.exitCode=result.status==='SUCCESS'?0:result.status==='ERROR'?4:2;}
else if(command==='preview'&&!option('dir','')&&JSON.parse(await fs.readFile(path.join(runRoot(args[0]),'run.json'),'utf8')).mode==='next'){const r=await previewNext(runRoot(args[0]),Number(option('max-seconds','1200')));console.log(JSON.stringify({closed:r.service.closed,error:r.error}));}
else if(command==='preview'){const dir=option('dir','')?path.resolve(option('dir','')):await candidateDir(args[0],option('candidate',''));const m=await validateDelivery(dir);const server=await serve(path.join(dir,'dist'));console.log(JSON.stringify({candidateId:m.candidateId,url:server.url}));const stop=()=>{void server.close().then(()=>process.exit(0));};process.once('SIGINT',stop);process.once('SIGTERM',stop);}
else throw Error('Supported: doctor, run, resume, inspect, verify, preview, preflight');

} catch(error){console.error(JSON.stringify({status:'ERROR',reason:String(error)}));process.exitCode=4;}
