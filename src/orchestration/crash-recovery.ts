import {recordWriter,candidateReview,rememberRejection} from '../agents/role-router.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validatePlan} from '../acceptance/acceptance.js';
import {finalizationBinding} from '../acceptance/coverage.js';
import {atomic} from '../state/atomic.js';
import {restoreWorkspace,saveCheckpoint} from '../state/checkpoint.js';
import {copySnapshot,digest,fileManifest,sameFiles} from '../workspace/project.js';

function confirmedStopped(proof:any){
 return proof?.status==='STOPPED' && Array.isArray(proof.resources) && proof.resources.every((r:any)=>r?.stopConfirmed===true);
}

export async function inspectSupervisorSession(data:string,supervision:any){
 const directory=supervision.ownerSession;
 if(!directory)return null; // Older supervision records did not identify the lease.
 const uuid=/^[a-f0-9-]{36}$/;
 if(typeof directory!=='string'||!uuid.test(supervision.id)||!uuid.test(path.basename(directory))||
    path.dirname(directory)!==path.join(data,'supervisor-locks','runs',supervision.id,'process-sessions'))return 'STOP_UNCONFIRMED';
 const proof=await fs.readFile(path.join(directory,'session.json'),'utf8').then(JSON.parse).catch(()=>null);
 if(proof?.token!==path.basename(directory))return 'STOP_UNCONFIRMED';
 if(confirmedStopped(proof))return 'INTERRUPTED';
 return proof.status==='RUNNING'?null:'STOP_UNCONFIRMED';
}

export async function crashRecoveryReady(state:any,root:string){
 if(!state.processSession||path.dirname(state.processSession)!==path.join(root,'process-sessions'))return false;
 const proof=await fs.readFile(path.join(state.processSession,'session.json'),'utf8').then(JSON.parse).catch(()=>null);
 return confirmedStopped(proof);
}

// Only a read-only coverage call on a previously committed PASS can retain machine evidence.
export async function canRetainCoverageVerification(state:any,root:string,project:string){
 const d=state.pendingDecision,v=state.verification;
 if(state.activity?.phase!=='coverage'||d?.kind!=='finalize'||v?.status!=='PASS'||
    !/^[a-f0-9]{64}$/.test(state.candidateId)||!/^\d+-\d+$/.test(state.verificationId))return false;
 const dir=path.join(root,'verifications',state.verificationId);
 const read=(p:string)=>fs.readFile(p,'utf8').then(JSON.parse);
 const source=await fileManifest(project);
 try{
  const stored=await read(path.join(root,'candidates',state.candidateId,'manifest.json'));
  return digest(JSON.stringify(source))===state.candidateId&&stored.candidateId===state.candidateId&&
   sameFiles(source,await fileManifest(path.join(root,'candidates',state.candidateId,'source')))&&
   finalizationBinding(state,d,source,stored.files).accepted&&v.unchanged===true&&v.observations?.length>0&&isDeepStrictEqual(await read(path.join(dir,'report.json')),v)&&
   v.planRef===path.join(dir,'plan.json')&&validatePlan(await read(v.planRef),state.acceptanceContract,state.originalRequest)===v.planDigest;
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'||error instanceof SyntaxError)return false;throw error;}
}

/** Called only after acquiring the OS lock and stopping the prior owned processes. */
export async function recoverInterruptedRun(state:any,root:string){
 if(state.status==='SUCCESS'||state.stopConfirmed&&state.status!=='RUNNING')return;
 const session=state.processSession;
 const work=path.resolve(state.work),data=path.resolve(root,'../..');
 if(state.id!==path.basename(root)||work!==path.join(data,'workspaces',state.id)&&!work.startsWith('/private/tmp/avenrail-next-'))throw Error('Invalid interrupted task identity or workspace');
 if(!session||path.dirname(session)!==path.join(root,'process-sessions'))throw Error('Interrupted legacy run lacks durable process ownership; refusing to invent stop confirmation');
 if(!await crashRecoveryReady(state,root))throw Error('Process cleanup must be confirmed before crash recovery');
 const recovery=path.join(root,'crash-recoveries',randomUUID());await fs.mkdir(recovery,{recursive:true});
 await atomic(path.join(recovery,'interrupted-run.json'),state);
 const event:any={at:Date.now(),previousStatus:state.status,previousSession:session,cleanupProof:path.join(session,'session.json'),previousActivity:state.activity,previousCandidate:state.candidateId,rawState:path.join(recovery,'interrupted-run.json'),outcome:'Recover confirmed-stopped source; re-observe side effects before any replay'};
 state.stopConfirmed=true;
 if(state.initializing){
  for(const [from,name] of [[state.work,'initial-work'],[path.join(root,'baseline-source'),'initial-baseline']])if(await fs.stat(from).then(()=>true,()=>false))await fs.rename(from,path.join(recovery,name));
  await fs.mkdir(state.work,{recursive:true});
 }else await restoreWorkspace(state,state.work);
 // Preserve every invocation, including the one not yet committed to run.json.
 const entries=(await fs.readdir(path.join(root,'calls'),{withFileTypes:true}).catch(()=>[])).filter(e=>e.isDirectory()&&/^\d+-/.test(e.name)).sort((a,b)=>parseInt(a.name)-parseInt(b.name));
 for(const entry of entries){
  const dir=path.join(root,'calls',entry.name);if(state.calls.some((c:any)=>c.dir===dir))continue;
  const read=(name:string)=>fs.readFile(path.join(dir,name),'utf8').then(JSON.parse).catch(()=>({}));
  const original=await read('summary.json'),intent=await read('intent.json');
  const route=await read('route.json');
  if(route.id&&route.candidateId&&state.routing&&candidateReview(route.callKind)&&
     (original.status==='GENERATED'||!original.status&&state.activeRoute?.id===route.id)){
     (state.unsettledReviews??=[]).push(route);
  }
  if(route.id&&state.routing&&route.callKind==='executor')recordWriter(state.routing,route);
  state.calls.push({...intent,...original,...route.id?{route}:{},dir,role:entry.name.replace(/^\d+-/,''),status:'INTERRUPTED',originalStatus:original.status,stopConfirmed:true,crashRecovery:event.cleanupProof});
 }
 if(state.routing)for(const review of state.unsettledReviews??[]){
    // Owner died between a review invocation and committing its disposition. A fresh vote
    // cannot erase a possible rejection. Require a new candidate and retain the raw call.
    rememberRejection(state.routing,review.candidateId,review.id);
 }
 delete state.unsettledReviews;
 const keepReport=!state.initializing&&await canRetainCoverageVerification(state,root,path.join(work,'project'));
 if(state.pendingDecision){state.history.push({revision:state.revision,decision:state.pendingDecision,result:{status:'INTERRUPTED',error:'Task owner exited without finalizing this operation',crashRecovery:event.cleanupProof},origin:'crash-recovery'});state.revision++;}
 delete state.activeRoute;delete state.pendingDecision;delete state.pendingFollowUp;delete state.executorSession;delete state.executorThread;
 if(keepReport)event.retainedVerification=state.verificationId;
 else {state.verification=null;state.verificationId='';}
 state.lastCoverageReview=null;
 if(!state.initializing){
  const source=path.join(state.work,'project');state.durableCheckpoint=await saveCheckpoint(root,source);state.checkpointManifest=state.durableCheckpoint.files;
  state.candidateId=digest(JSON.stringify(state.checkpointManifest));const candidate=path.join(root,'candidates',state.candidateId);
  if(!keepReport){
   await fs.mkdir(candidate,{recursive:true});await copySnapshot(source,path.join(candidate,'source'));await atomic(path.join(candidate,'manifest.json'),{candidateId:state.candidateId,files:await fileManifest(source),origin:'confirmed-stopped-crash-recovery'});
  }
 }
 event.recoveredCandidate=state.candidateId;
 state.crashRecoveries??=[];state.crashRecoveries.push(event);
 state.lastRoleFailure={role:state.activity?.phase??'runtime',status:'INTERRUPTED',category:'PROCESS_CRASH',necessaryCondition:'Inspect the saved partial source and actual external state before retrying any write; an interrupted operation may already have taken effect.',rawRef:event.rawState};
 state.status='INTERRUPTED';state.activity={phase:'recovered',at:Date.now()};
 await atomic(path.join(recovery,'recovery.json'),event);await atomic(path.join(root,'run.json'),state);
}
