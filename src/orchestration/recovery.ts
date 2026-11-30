import type {RunDecision} from '../state/run-state.js';
import type {EvidenceRepair} from '../verification/evidence-repair.js';
export function readOnlyRetry(input:{role:string;status:string;category?:string;stopConfirmed:boolean;attempt:number;remainingMs:number;aborted:boolean}) {
 if(input.aborted||!input.stopConfirmed||input.role==='executor'||input.attempt>=2||input.remainingMs<1000)return false;
 if(input.role==='verifier'&&input.status==='DEADLINE')return false;
 return input.status==='DEADLINE'||['NETWORK','PROTOCOL','PROCESS_EXIT'].includes(input.category??'');
}
export async function retryDelay(attempt:number,signal:AbortSignal,remainingMs:number) {
 signal.throwIfAborted();
 await new Promise<void>((resolve,reject)=>{
  const cancel=()=>{clearTimeout(timer);reject(signal.reason??Error('Cancelled'));};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve();},Math.max(1,Math.min(1000*2**attempt,remainingMs)));
  signal.addEventListener('abort',cancel,{once:true});
 });
}

/** A reworded objective or a fresh log pathname is not evidence of progress. */
export function recoverySignature(kind:string,candidateId:string,result:any) {
 const normalize=(value:unknown)=>String(value??'').replace(/(?:\/[^\s"',;:]+)+/g,'<path>').replace(/\b\d{10,}\b/g,'<time>');
 if(kind==='observe'&&result?.purpose==='OBSERVATION') {
  const facts={...result.facts};delete facts.screenshot;
  return JSON.stringify({kind,candidateId,contractDigest:result.contractDigest,environment:result.environment,
   requirementIds:result.requirementIds,spec:result.spec,state:result.state,facts:result.state==='UNAVAILABLE'?normalize(JSON.stringify(facts)):facts});
 }
 if(result?.error)return JSON.stringify({kind,candidateId,status:result.status,error:normalize(result.error)});
 return JSON.stringify({kind,candidateId,result:typeof result==='string'?result:result?.observations?.map((o:any)=>({check:o.check,status:o.status,stdout:o.stdout,stderr:normalize(o.stderr),error:normalize(o.error)}))??result});
}

// Identify the observed transition independently of the attempted assertion's expected value.
export function failedWaypoint(observation:any){
 const steps=observation.observations;
 if(!Array.isArray(steps))return;
 const index=steps.findIndex((step:any)=>step.status==='FAIL'||step.status==='ERROR');
 if(index<0)return;
 const fail=steps[index];
 const input=steps.slice(0,index).reverse().find((s:any)=>(s.status==='PASS'||(s.status===undefined&&typeof s.url==='string'))&&typeof s.action==='string'&&
  !s.action.startsWith('assert')&&!s.action.startsWith('capture')&&s.action!=='openFile');
 return [fail.action,fail.selector,input?.action,input?.selector,input?.value];
}

/** Track failed verification across controller decisions in one worker invocation.
 * An explicit resume starts a new observation window, retaining all prior evidence. */
export class VerificationRetryProgress {
 private binding='';
 private outcomes=new Set<string>();
 private repeats=0;

 observe(candidateId:string,contractDigest:string|undefined,kind:string,result:any) {
  const binding=JSON.stringify([candidateId,contractDigest]);
  if(binding!==this.binding || (kind==='verify' && result?.status==='PASS')){
   this.binding=binding;
   this.outcomes.clear();
   this.repeats=0;
  }
  if(kind!=='verify' || !candidateId || !contractDigest || !['FAIL','ERROR','DIAGNOSTIC_PASS','DIAGNOSTIC_FAIL'].includes(result?.status))return undefined;
  const outcomes:string[]=[];
  for(const o of result.observations??[]){
   if(o.candidateId!==candidateId || o.contractDigest!==contractDigest || !o.required)continue;
   const waypoint=failedWaypoint(o);
   for(const id of o.requirementIds??[])outcomes.push(JSON.stringify([
     id,o.evidenceKind,o.method,o.status,o.failureKind,waypoint
   ]));
  }
  // An attempt that produced no requirement evidence is one outcome, regardless of error wording.
  if(!outcomes.length)outcomes.push('no requirement evidence');
  const advanced=outcomes.some(key=>!this.outcomes.has(key));
  for(const key of outcomes)this.outcomes.add(key);
  this.repeats=advanced?0:this.repeats+1;
  return this.repeats;
 }
}

/** A scoped diagnostic can trigger fresh formal verification when it covers the
 * outstanding checks or when formal planning failed before producing its first report. */
export function formalVerificationAfterDiagnostic(state:any,diagnostic:any,repairs:EvidenceRepair[]=[]):RunDecision|undefined {
 const verification=state.verification;
 const contractDigest=state.acceptanceContract?.digest;
 if(!state.stopConfirmed||!contractDigest||!state.candidateId||
    diagnostic?.purpose!=='DIAGNOSTIC'||diagnostic.status!=='PASS'||!diagnostic.diagnosticId||!diagnostic.planDigest||
    diagnostic.candidateId!==state.candidateId||diagnostic.contractDigest!==contractDigest||
    diagnostic.environment!==state.planEnvironment||!Array.isArray(diagnostic.requirementIds)||!diagnostic.requirementIds.length)return;
 const passing=(diagnostic.observations??[]).filter((entry:any)=>entry.required===true&&entry.status==='PASS'&&
    entry.diagnosticId===diagnostic.diagnosticId&&entry.candidateId===state.candidateId&&
    entry.contractDigest===contractDigest&&entry.planDigest===diagnostic.planDigest);
 if(!diagnostic.requirementIds.every((id:string)=>passing.some((check:any)=>check.requirementIds?.includes(id))))return;
 for(const repair of repairs){
    const cmd=passing.find((o:any)=>o.method==='command'&&o.check===repair.consumer&&
      repair.consumerRequirements.every(id=>o.requirementIds?.includes(id)));
    if(!cmd||!repair.producers.every(p=>cmd.browserEvidenceInputs?.includes(p.id)&&
        diagnostic.observations.some((o:any)=>o.check===p.id&&o.method==='browser'&&o.status==='PASS'&&
          o.planDigest===diagnostic.planDigest&&o.diagnosticId===diagnostic.diagnosticId&&o.candidateId===state.candidateId&&
          o.contractDigest===contractDigest)))return;
 }
 let reason:string;
 if(verification){
    if(verification.status!=='FAIL'||verification.verificationId!==state.verificationId||
       verification.candidateId!==state.candidateId||verification.contractDigest!==contractDigest)return;
    const record=state.planRecords?.find((item:any)=>item.verificationId===verification.verificationId&&
       item.candidateId===state.candidateId&&item.contractDigest===contractDigest&&item.planDigest===verification.planDigest);
    if(!record||record.environment!==state.planEnvironment)return;
    const failed=(verification.observations??[]).filter((entry:any)=>entry.required===true&&entry.status!=='PASS');
    if(!failed.length||!failed.every((entry:any)=>entry.candidateId===state.candidateId&&
       entry.verificationId===verification.verificationId&&entry.contractDigest===contractDigest&&entry.planDigest===verification.planDigest&&
       entry.requirementIds?.length&&entry.requirementIds.every((id:string)=>diagnostic.requirementIds.includes(id)&&
         passing.some((check:any)=>check.evidenceKind===entry.evidenceKind&&check.requirementIds.includes(id)))))return;
    reason='A bound passing diagnostic exercised every requirement affected by the failed formal verification.';
 }else{
    const requirements=state.acceptanceContract.requirements;
    if(diagnostic.unchanged!==true||!Array.isArray(requirements)||diagnostic.requirementIds.length>=requirements.length||
       !diagnostic.requirementIds.every((id:string)=>requirements.some((r:any)=>r.id===id&&passing.some((o:any)=>
          o.purpose==='DIAGNOSTIC'&&o.evidenceKind===r.evidenceKind&&o.requirementIds.includes(id)))))return;
    if(state.verificationId||state.planRecords?.some((r:any)=>r.candidateId===state.candidateId&&
       r.contractDigest===contractDigest&&r.environment===state.planEnvironment))return;
    const rejected=state.history?.some(({decision,result}:any)=>decision.kind==='verify'&&!decision.verificationRequirementIds?.length&&
       result?.candidateId===state.candidateId&&result.contractDigest===contractDigest&&result.environment===state.planEnvironment&&
       result.status==='ERROR'&&String(result.error).startsWith('Error: CHECKER_PLAN_INVALID:'));
    if(!rejected)return;
    reason='Formal planning was rejected before a report existed. A bound diagnostic now supplies an executable starting point.';
 }
 return {kind:'verify',origin:'runtime-diagnostic-recovery',basedOnRevision:state.revision,reason,
    request:'Run a fresh full verification for all registered requirements. Inspect the passing diagnostic definitions as planning input and execute the checks anew.',
    evidenceRefs:[verification?.planRef,diagnostic.reportRef].filter(Boolean),
    expectedObservation:'A new formal report covering all registered requirements on the same candidate.',
    candidateId:state.candidateId,verificationId:state.verificationId??'',session:'fresh',taskView:null,onSuccess:'return',
    reuseVerificationId:'',authorization:{diagnosticId:diagnostic.diagnosticId,verificationId:state.verificationId??'',contractDigest}};
}
