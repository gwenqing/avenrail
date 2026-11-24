import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {contentManifest,copySnapshot,digest,fileManifest,sameFiles} from '../workspace/project.js';
import {atomic} from '../orchestration/run.js';

/** Source checkpoints live outside the executor's writable workspace. Publish only complete copies. */
export async function saveCheckpoint(root:string,project:string) {
 const files=await fileManifest(project),id=randomUUID();
 const directory=path.join(root,'checkpoints',id);
 await fs.mkdir(directory,{recursive:true});
 await copySnapshot(project,path.join(directory,'source'));
 if(!sameFiles(files,await fileManifest(path.join(directory,'source'))))throw Error('Checkpoint copy changed');
 for(const file of Object.keys(files)){const handle=await fs.open(path.join(directory,'source',file),'r');try{await handle.sync();}finally{await handle.close();}}
 const directories=new Set([path.join(directory,'source'),...Object.keys(files).map(f=>path.dirname(path.join(directory,'source',f)))]);
 for(const dir of [...directories])for(let parent=path.dirname(dir);parent.startsWith(path.join(directory,'source')+path.sep);parent=path.dirname(parent))directories.add(parent);
 for(const dir of [...directories].sort((a,b)=>b.length-a.length)){const handle=await fs.open(dir,'r');try{await handle.sync();}finally{await handle.close();}}
 await atomic(path.join(directory,'manifest.json'),{files});
 const parent=await fs.open(path.dirname(directory),'r');try{await parent.sync();}finally{await parent.close();}
 return {id,files,sourceManifestVersion:2,createdAt:Date.now()};
}

export async function restoreWorkspace(state:any,work:string) {
 const exists=await fs.stat(work).then(()=>true,()=>false);
 if(exists){if((await fs.lstat(work)).isSymbolicLink()||(await fs.lstat(path.join(work,'project'))).isSymbolicLink())throw Error('Workspace may not be a symbolic link');return;}
 if(!state.stopConfirmed)throw Error('Cannot restore a workspace with an unconfirmed writer');
 const id=state.durableCheckpoint?.id;
 if(id&&path.basename(id)!==id)throw Error('Invalid checkpoint identity');
 const candidate=state.candidateId;
 if(!id&&(!candidate||path.basename(candidate)!==candidate||!state.checkpointManifest))throw Error('No durable checkpoint available for missing workspace');
 const saved=id?path.join(state.root,'checkpoints',id,'source'):path.join(state.root,'candidates',candidate,'source');
 const files=await fileManifest(saved);
 const expected=id?state.durableCheckpoint.files:state.checkpointManifest;
 const version=state.durableCheckpoint?.sourceManifestVersion??state.sourceManifestVersion;
 if(!sameFiles(version===2?files:contentManifest(files),expected))throw Error('Durable checkpoint changed');
 await fs.mkdir(work,{recursive:true});
 await copySnapshot(saved,path.join(work,'project'));
 delete state.executorSession;delete state.executorThread;
 state.workspaceRestorations??=[];
 state.workspaceRestorations.push({at:Date.now(),checkpoint:id??candidate,work,scope:'Source restored; dependencies and runtime configuration must be prepared again'});
}

/** Rebind a stopped byte-only run from its preserved source. Its historical PASS stays in history. */
export async function upgradeCheckpointIdentity(state:any,root:string,work:string){
 if(state.sourceManifestVersion===2)return;
 if(state.sourceManifestVersion!==undefined)throw Error('Unsupported candidate manifest version');
 const files=await fileManifest(path.join(work,'project'));
 const checkpoint=state.durableCheckpoint;
 if(checkpoint&&(typeof checkpoint.id!=='string'||!checkpoint.id||['.','..'].includes(checkpoint.id)||path.basename(checkpoint.id)!==checkpoint.id))
  throw Error('Invalid checkpoint identity');
 if(state.candidateId&&!/^[a-f0-9]{64}$/.test(state.candidateId))throw Error('Invalid candidate identity');
 const expected=state.checkpointManifest;
 if(!expected||!sameFiles(checkpoint?.sourceManifestVersion===2?files:contentManifest(files),expected))
  throw Error('Checkpoint project changed; refusing identity upgrade');
 const saved=checkpoint?path.join(root,'checkpoints',checkpoint.id,'source'):state.candidateId?path.join(root,'candidates',state.candidateId,'source'):null;
 if(saved&&!sameFiles(files,await fileManifest(saved)))throw Error('Checkpoint executable permissions or contents changed');
 const baselineDir=await fs.stat(path.join(root,'baseline-source')).then(()=>path.join(root,'baseline-source'),e=>{
  if(e.code!=='ENOENT')throw e;return path.join(work,'baseline');
 });
 const baseline=await fileManifest(baselineDir);
 if(!sameFiles(contentManifest(baseline),state.baseline))throw Error('Saved baseline content changed');
 const nextCheckpoint=await saveCheckpoint(root,path.join(work,'project'));
 if(state.candidateId){
  const candidateId=digest(JSON.stringify(files));
  if(candidateId!==state.candidateId){
   const dir=path.join(root,'candidates',candidateId);
   await fs.mkdir(dir,{recursive:true});await copySnapshot(path.join(work,'project'),path.join(dir,'source'));
   if(!sameFiles(files,await fileManifest(path.join(dir,'source'))))throw Error('Upgraded candidate source changed');
   await atomic(path.join(dir,'manifest.json'),{candidateId,files});
  }
  const legacyId=digest(JSON.stringify(contentManifest(files)));
  const rejections=state.routing?.rejections??[];
  for(const row of rejections.filter((r:any)=>r.candidateId===legacyId)){
   if(!rejections.some((r:any)=>r.callId===row.callId&&r.candidateId===candidateId))rejections.push({...row,candidateId});
  }
  state.candidateId=candidateId;
 }
 state.baseline=baseline;
 if(state.inputManifest)state.inputManifest={...state.inputManifest,files:baseline};
 state.checkpointManifest=files;state.durableCheckpoint=nextCheckpoint;state.sourceManifestVersion=2;
 state.verification=null;state.verificationId='';state.lastCoverageReview=null;state.candidateReadiness=null;
}

export function extendBudget(state:any,seconds:number|undefined,decisions?:number,work?:number) {
 if(seconds===undefined)return;
 if(!Number.isFinite(seconds)||seconds<=0)throw Error('Additional seconds must be positive');
 if(!state.stopConfirmed||state.status==='RUNNING'||state.status==='SUCCESS')throw Error('Budget extension requires a stopped unfinished task');
 for(const n of [decisions,work])if(n!==undefined&&(!Number.isSafeInteger(n)||n<1))throw Error('Additional call budgets must be positive integers');
 state.budgetExtensions??=[];
 const previousDeadline=state.deadline;
 state.originalDeadline??=previousDeadline;
 state.deadline=Math.max(Date.now(),previousDeadline)+seconds*1000;
 const addedDecisions=decisions??24,addedWork=work??12;
 state.limits.decisions+=addedDecisions;state.limits.work+=addedWork;
 state.budgetExtensions.push({at:Date.now(),seconds,previousDeadline,deadline:state.deadline,addedDecisions,addedWork,reason:'Explicit additional budget; same task and cumulative history'});
}
