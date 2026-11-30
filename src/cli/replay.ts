import {usesRepositoryPatch,patchCheckArgv} from '../delivery/repository-patch.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { loadReview } from '../delivery/review-bundle.js';
import { contentManifest, copySnapshot, digest, fileManifest } from '../workspace/project.js';
import { acquireLease, assertControlLocation } from '../workspace/workspace.js';
import { inProcessScope } from '../runtime/process-scope.js';
import { commandRunner } from '../runtime/command-runner.js';
import { prepareDependencies } from '../runtime/dependencies.js';
import { loadTaskEnvironment } from '../runtime/task-environment.js';
import {browserTextCaptures,MissingBrowserText,type TextCapture,writeBrowserEvidence,resolveEvidenceArgs,requestedBrowserEvidence} from '../verification/browser-evidence.js';
import { webCheck } from '../verification/verification-tools.js';
import { commandObservation } from '../verification/check-command.js';
import { atomic } from '../state/atomic.js';

export async function replay(args:string[]) {
  const {positionals,values}=parseArgs({args,allowPositionals:true,options:{
    list:{type:'boolean'},all:{type:'boolean'},check:{type:'string'},out:{type:'string'},
    'env-file':{type:'string'},'install-dependencies':{type:'boolean'}
  }});
  if(positionals.length!==1 || [values.list,values.all,values.check].filter(Boolean).length!==1)
    throw Error('Use replay DELIVERY with --list, --all or --check ID');
  const dir=await fs.realpath(positionals[0]);
  const {manifest,plan}=await loadReview(dir);
  const checks:any[]=plan.checks;
  const identity={candidateId:manifest.candidateId,verificationId:manifest.verificationId,planDigest:manifest.planDigest};
  if(values.list)return {...identity,status:'LISTED',environment:manifest.environment,checks:checks.map(c=>({id:c.id,method:c.method,requirements:c.requirementIds,dependsOn:c.dependsOn??[]}))};
  if(!values.out)throw Error('Replay requires a new --out directory');
  const output=path.join(await fs.realpath(path.dirname(path.resolve(values.out))),path.basename(path.resolve(values.out)));
  if(output===dir || output.startsWith(dir+path.sep))throw Error('Replay output must be outside delivery');
  const byId=new Map(checks.map(c=>[c.id,c]));
  const selected=new Set<string>();
  function select(id:string){
    if(selected.has(id))return;
    const check=byId.get(id);
    if(!check)throw Error('Unknown check: '+id);
    selected.add(id);
    for(const dependency of check.dependsOn??[])select(dependency);
  }
  for(const id of values.all?byId.keys():[values.check!])select(id);
  const env=await loadTaskEnvironment(values['env-file']);
  await fs.mkdir(output,{mode:0o700});
  const results:{check:string;status:string;detail:string}[]=[];
  const replayId=randomUUID();
  const controller=new AbortController(),cancel=()=>controller.abort();
  const deadline=Date.now()+1800000;
  const work=path.join(output,'work'),project=path.join(work,'project');
  let status='BLOCKED',error:string|undefined;
  try {
    await assertControlLocation(output);
    if(env.names.join('\n')!==manifest.environment.requiredNames.join('\n'))throw Error('Supply the recorded environment variable names via --env-file');
    const lease=await acquireLease(output,replayId);
    process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
    let stopped=true;
    const context={work,deadline:()=>deadline,signal:controller.signal,onStop:(value:boolean)=>{stopped=value;},taskEnvironment:env.values};
    try {
      await inProcessScope(lease.scope,async()=>{
        await copySnapshot(path.join(dir,'source'),project);
        const replayFiles=await fileManifest(project);
        if(digest(JSON.stringify(manifest.sourceManifestVersion===2?replayFiles:contentManifest(replayFiles)))!==manifest.candidateId)throw Error('Replay snapshot changed');
        const scheduled=checks.filter(c=>selected.has(c.id));
        if(scheduled.some(c=>c.method!=='semantic')){
          await prepareDependencies({...context,project,logDir:path.join(output,'dependencies'),allowDownloads:!!values['install-dependencies']});
        }
        // Only translate the recorded Node interpreter. All assertion arguments stay sealed.
        function portableArgv(argv:string[]){
          return argv[0]===manifest.environment.nodeExecutable ? [process.execPath,...argv.slice(1)] : argv;
        }
        const requestedEvidence=requestedBrowserEvidence(scheduled);
        const evidenceFiles=new Map<string,string>();
        const textCaptures=new Map<string,TextCapture[]>();
        for(const check of scheduled){
          const index=results.length+1, evidenceDir=path.join(output,'check-'+index);
          await fs.mkdir(evidenceDir);
          let observation;
          const blocked=(check.dependsOn??[]).filter((id:string)=>!results.some(r=>r.check===id && r.status==='PASS'));
          if(blocked.length)observation={status:'BLOCKED',blockedBy:blocked};
          else if(check.method==='semantic')observation={status:'MANUAL_REVIEW',reason:'Review the recorded scope and cited source files.'};
          else if(check.method==='command'){
            const readRoots=(check.dependsOn??[]).flatMap((id:string)=>evidenceFiles.has(id)?[path.dirname(evidenceFiles.get(id)!)]:[]);
            const managedPatch=usesRepositoryPatch(check),patchFile=path.join(dir,'change.patch');
            if(managedPatch){
              if(!manifest.deliveryFiles['change.patch'])throw Error('Missing published baseline patch');
              readRoots.push(patchFile);
            }
            const run=commandRunner({...context,logDir:path.join(output,'logs'),readRoots});
            try{
              const result=await run({argv:managedPatch?patchCheckArgv(patchFile):portableArgv(resolveEvidenceArgs(check,evidenceFiles,textCaptures)),cwd:project,timeoutMs:Math.min(120000,check.timeoutMs),network:env.names.length?'loopback':'none'});
              observation=commandObservation(check,result);
            }catch(error){
              if(!(error instanceof MissingBrowserText))throw error;
              observation={status:'FAIL',error:error.message};
            }
          } else {
            const serviceData=path.join(work,'service-'+index);
            await fs.mkdir(serviceData);
            const effective=check.service?.argv ? {...check,service:{...check.service,argv:portableArgv(check.service.argv)}} : check;
            observation=await webCheck({...context,work:serviceData},project,effective,evidenceDir);
            if(check.method==='browser'&&requestedEvidence.has(check.id)){
              const file=await writeBrowserEvidence(evidenceDir,check.id,{...identity,contractDigest:manifest.contractDigest,replayId},observation);
              if(file){evidenceFiles.set(check.id,file);textCaptures.set(check.id,browserTextCaptures(observation.observations??[]));}
            }
          }
          const detail='check-'+index+'/result.json';
          await atomic(path.join(output,detail),observation);
          results.push({check:check.id,status:observation.status,detail});
          if(!stopped)throw Error('STOP_UNCONFIRMED');
        }
        const after=await fileManifest(project);
        for(const [file,hash] of Object.entries(await fileManifest(path.join(dir,'source')))){
          if(after[file]!==hash)throw Error('Verification modified candidate file: '+file);
        }
      });
    } finally {
      try {await lease.release();} finally {process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
    }
    status=results.some(r=>r.status==='FAIL')?'FAIL':results.some(r=>['ERROR','BLOCKED'].includes(r.status))?'BLOCKED':
      results.some(r=>r.status==='MANUAL_REVIEW')?'MANUAL_REVIEW':'PASS';
  } catch(e){error=String(e);}
  const report={...identity,replayId,status,error,checks:results};
  const file=path.join(output,'result.json');
  await atomic(file,report);
  return {...identity,replayId,status,error,report:file,checks:results.length};
}
