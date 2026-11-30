import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {failedWaypoint} from './recovery.js';
import {performance} from 'node:perf_hooks';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';

/** Liveness is not progress. Only structured execution milestones extend the watchdog.
 * This is a stall heuristic, not proof of correctness or permission to replay writes.
 * No raw output, credentials, or model prose enter the diagnostic snapshot.
 */
export class SupervisorProgress {
 private lastProgress:number;
 private lastActivity:number;
 private lastOutcome:number;
 private outcomes=new Set<string>();
 private kind='attempt-start';
 private seen=new Set<string>();
 private call='';
 recordedActiveCall:string|null|undefined;
 private tools=new Map<string,unknown>();
 private eventKeys=new Set<string>();
 private observedRevision:number|undefined;
 private roleWindow?:{call:number;since:number;budgetMs:number};
 private readinessFailure='';
 private readinessRepeats=0;
 private repeatedReadiness=false;
 constructor(private now:()=>number=()=>performance.now()){
  this.lastProgress=this.lastActivity=this.lastOutcome=now();
 }
 private outcome(value:unknown){
  const key=hash(value);if(this.outcomes.has(key))return;
  this.outcomes.add(key);this.lastOutcome=this.now();
 }
 activity(){this.lastActivity=this.now();}
 // A cooperative handoff waits for a separately bounded reviewer. This wait earns no progress milestone.
 excludeReviewWait(ms:number){
  const now=this.now();
  this.lastProgress=Math.min(now,this.lastProgress+ms);
  this.lastOutcome=Math.min(now,this.lastOutcome+ms);
 }
 private progress(kind:string,value:unknown){
  const key=kind+':'+hash(value);
  if(this.seen.has(key))return;
  this.seen.add(key);this.lastProgress=this.now();this.kind=kind;
 }
 state(s:any){
  const active=s.activity;
  if(typeof s.stopConfirmed==='boolean'){
   this.recordedActiveCall=!s.stopConfirmed&&Number.isSafeInteger(active?.call)&&active.call>0&&typeof active?.phase==='string'&&/^[\w-]+$/.test(active.phase)
    ?active.call+'-'+active.phase:null;
  }
  if(s.stopConfirmed===false&&Number.isInteger(active?.call)&&Number.isFinite(active.deadline)&&active.deadline>active.startedAt){
   if(this.roleWindow?.call!==active.call)
    this.roleWindow={call:active.call,since:this.now(),budgetMs:active.deadline-active.startedAt};
  }else this.roleWindow=undefined;
  // Only new completed actions in this worker attempt count. Candidate churn
  // cannot hide the same structural blocker; old history cannot kill a resume.
  if(Number.isInteger(s.revision)){
   this.observedRevision??=s.revision-1;
   for(const h of s.history??[]){
    if(!Number.isInteger(h.revision)||h.revision<=this.observedRevision!)continue;
    this.observedRevision=h.revision;
    if(!['delegate','verify','finalize'].includes(h.decision?.kind))continue;
    const error=String(h.result?.error??'');
    if(error.startsWith('Error: IMPLEMENTATION_INCOMPLETE:')){
     const signature=hash([s.acceptanceContract?.digest,error]);
     this.readinessRepeats=signature===this.readinessFailure?this.readinessRepeats+1:1;
     this.readinessFailure=signature;
    }else{this.readinessRepeats=0;this.readinessFailure='';}
   }
  }
  if(s.candidateReadiness?.accepted===true){this.readinessRepeats=0;this.readinessFailure='';}
  this.repeatedReadiness=this.readinessRepeats>=3&&s.stopConfirmed===true;
  // Call IDs, phases and revisions can change forever without producing work.
  // Candidates are content-addressed by the runtime, not by model claims.
  if(s.candidateId)this.outcome(['candidate',s.candidateId]);
  if(s.acceptanceContract?.digest)this.outcome(['contract',s.acceptanceContract.digest]);
  if(s.scopeAudit?.accepted===true)this.outcome(['scope',s.scopeAudit.contractDigest]);
  this.progress('task-milestone',{revision:s.revision,candidateId:s.candidateId,
   verificationId:s.verificationId,contractDigest:s.acceptanceContract?.digest,
   status:s.status,phase:s.activity?.phase,call:s.activity?.call,role:s.activity?.role});
 }
 activeCall(call:string){
  if(this.call===call)return;
  this.call=call;this.tools.clear();this.eventKeys.clear();
  this.progress('call-start',call);
 }
 observations(verification:string,observations:any){
  if(!Array.isArray(observations))return;
  for(const o of observations)if(o&&typeof o.check==='string'&&['PASS','FAIL','ERROR','BLOCKED','INCONCLUSIVE'].includes(o.status)){
   this.progress('check-result',{verification,check:o.check,status:o.status,candidateId:o.candidateId,planDigest:o.planDigest});
   // Renamed checks/plans and new verification IDs are not new outcomes.
   if(Array.isArray(o.requirementIds)&&o.requirementIds.length&&o.candidateId&&o.contractDigest)
    this.outcome(['evidence',o.candidateId,o.contractDigest,[...o.requirementIds].sort(),o.evidenceKind,o.method,o.status,failedWaypoint(o)]);
  }
 }
 summary(call:string,s:any){
  // Failed summaries are diagnostic activity; they cannot keep a retry loop alive.
  if(s?.status==='GENERATED'&&s.stopConfirmed===true)this.progress('call-complete',call);
 }
 private eventProgress(kind:string,payload:unknown){
  const fingerprint=kind+':'+hash(payload);
  if(this.eventKeys.has(fingerprint))return;
  this.eventKeys.add(fingerprint);this.progress(kind,[this.call,fingerprint]);
 }
 event(e:any){
  if(!e||typeof e!=='object')return;
  // Codex JSONL. Started/updated items, reasoning, error text and retry chatter
  // alone are liveness. A tool must actually finish successfully to advance.
  if(e.type==='item.completed'){
   const i=e.item;
   if(i?.status!=='completed')return;
   if(i.type==='command_execution'&&i.exit_code===0)
    this.eventProgress('tool-complete',{command:i.command,output:i.aggregated_output});
   if(i.type==='file_change'&&Array.isArray(i.changes)&&i.changes.length)
    this.eventProgress('file-change',i.changes);
   if(i.type==='mcp_tool_call'&&i.result&&!i.error&&i.result.isError!==true)
    this.eventProgress('tool-complete',{server:i.server,tool:i.tool,arguments:i.arguments,result:i.result});
  }
  if(e.type==='turn.completed')this.eventProgress('turn-complete',true);
  // Claude stream JSON. Tool IDs and timestamps are deliberately not progress.
  if(e.type==='assistant'&&Array.isArray(e.message?.content)){
   for(const b of e.message.content)if(b.type==='tool_use'&&typeof b.id==='string')
    this.tools.set(b.id,{name:b.name,input:b.input});
  }
  if(e.type==='user'&&Array.isArray(e.message?.content)){
   for(const b of e.message.content)if(b.type==='tool_result'&&b.is_error!==true&&this.tools.has(b.tool_use_id)){
    this.eventProgress('tool-complete',{tool:this.tools.get(b.tool_use_id),result:b.content});
    this.tools.delete(b.tool_use_id);
   }
  }
  if(e.type==='result'&&e.subtype==='success'&&e.is_error===false)this.eventProgress('turn-complete',true);
 }
 snapshot(stallMs:number,outcomeStallMs=Infinity){
  const now=this.now(),idleMs=Math.max(0,now-this.lastProgress);
  const outcomeIdleMs=Math.max(0,now-this.lastOutcome);
  const roleOutcomeWarning=Boolean(this.roleWindow&&now-Math.max(this.roleWindow.since,this.lastOutcome)>=this.roleWindow.budgetMs/2);
  return {policy:'structured-execution-progress-v2',blockerPolicy:'repeated-readiness-v1',stalled:this.repeatedReadiness||idleMs>=stallMs||outcomeIdleMs>=outcomeStallMs,idleMs,
   reason:this.repeatedReadiness?'repeated-readiness-failure':idleMs>=stallMs?'execution-stall':outcomeIdleMs>=outcomeStallMs?'outcome-stall':null,
   readinessRepeats:this.readinessRepeats,
   outcomeIdleMs,roleOutcomeWarning,roleBudgetMs:this.roleWindow?.budgetMs,outcomeStallMs:Number.isFinite(outcomeStallMs)?outcomeStallMs:null,
   activityIdleMs:Math.max(0,now-this.lastActivity),stallMs,lastProgressKind:this.kind,activeCall:this.recordedActiveCall===undefined?(this.call||null):this.recordedActiveCall};
 }
}

/** Incremental, bounded JSONL reader. Existing bytes and rotated/truncated logs
 * are baselined rather than replayed as new work. Oversized/malformed lines are
 * ignored, never treated as progress. Partial lines survive poll boundaries.
 */
export class SupervisorEventTail {
 private file='';private identity='';private offset=0;private pending=Buffer.alloc(0);private dropping=false;
 async poll(file:string,consume:(event:any)=>void){
  let handle;
  try{handle=await fs.open(file,'r');}catch(error){if(absent(error))return;throw error;}
  try{
   const stat=await handle.stat(),identity=stat.dev+':'+stat.ino;
   if(this.file!==file||this.identity!==identity||stat.size<this.offset){
    this.file=file;this.identity=identity;this.offset=stat.size;this.pending=Buffer.alloc(0);this.dropping=false;return;
   }
   // A log flood must not create a backlog of stale "progress" that the
   // watchdog credits over subsequent polls. Inspect the newest bounded window.
   if(stat.size-this.offset>256*1024){
    this.offset=stat.size-256*1024;this.pending=Buffer.alloc(0);this.dropping=true;
   }
   const buffer=Buffer.alloc(Math.min(256*1024,Math.max(0,stat.size-this.offset)));
   if(!buffer.length)return;
   const {bytesRead}=await handle.read(buffer,0,buffer.length,this.offset);this.offset+=bytesRead;
   this.pending=Buffer.concat([this.pending,buffer.subarray(0,bytesRead)]);
   let index:number;
   while((index=this.pending.indexOf(10))!==-1){
    const line=this.pending.subarray(0,index);this.pending=this.pending.subarray(index+1);
    if(!this.dropping&&line.length<=1024*1024){try{consume(JSON.parse(line.toString('utf8')));}catch(error){if(!(error instanceof SyntaxError))throw error;}}
    this.dropping=false;
   }
   if(this.pending.length>1024*1024){this.pending=Buffer.alloc(0);this.dropping=true;}
  }finally{await handle.close();}
 }
}

export class SupervisorProgressMonitor {
 private stamps=new Map<string,string>();
 private tail=new SupervisorEventTail();
 readonly progress:SupervisorProgress;
 constructor(now?:()=>number){this.progress=new SupervisorProgress(now);}
 private async changed(file:string){
  let s;try{s=await fs.stat(file);}catch(error){if(absent(error))return false;throw error;}
  const stamp=[s.dev,s.ino,s.size,s.mtimeMs].join(':');
  if(this.stamps.get(file)===stamp)return false;
  this.stamps.set(file,stamp);this.progress.activity();return true;
 }
 private async json(file:string,consume:(value:any)=>void){
  if(!await this.changed(file))return;
  try{consume(JSON.parse(await fs.readFile(file,'utf8')));}catch(error){if(!absent(error)&&!(error instanceof SyntaxError))throw error;}
 }
 async poll(directory:string,runRoot?:string){
  await this.changed(path.join(directory,'worker.log'));
  if(!runRoot)return;
  await this.json(path.join(runRoot,'run.json'),s=>this.progress.state(s));
  await this.changed(path.join(runRoot,'runtime-events.jsonl'));
  let latest=this.progress.recordedActiveCall;
  if(latest===undefined){ // Older records did not persist ownership of the active call.
   const names=await fs.readdir(path.join(runRoot,'calls')).catch(error=>{if(absent(error))return [];throw error;});
   latest=names.filter(n=>/^\d+-[\w-]+$/.test(n)).sort((a,b)=>parseInt(b)-parseInt(a))[0];
  }
  if(latest){
   this.progress.activeCall(latest);
   const call=path.join(runRoot,'calls',latest),stdout=path.join(call,'stdout.jsonl');
   await this.changed(path.join(call,'stderr.log'));await this.changed(stdout);
   await this.tail.poll(stdout,e=>this.progress.event(e));
   await this.json(path.join(call,'summary.json'),s=>this.progress.summary(latest,s));
  }
  const dirs=await fs.readdir(path.join(runRoot,'verifications')).catch(error=>{if(absent(error))return [];throw error;});
  const verification=dirs.filter(n=>/^\d+-\d+$/.test(n)).sort((a,b)=>{
   const [ar,at]=a.split('-').map(Number),[br,bt]=b.split('-').map(Number);return br-ar||bt-at;
  })[0];
  if(verification)await this.json(path.join(runRoot,'verifications',verification,'observations.json'),o=>this.progress.observations(verification,o));
 }
}
