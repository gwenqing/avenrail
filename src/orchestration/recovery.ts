export function readOnlyRetry(input:{role:string;status:string;category?:string;stopConfirmed:boolean;attempt:number;remainingMs:number;aborted:boolean}) {
 if(input.aborted||!input.stopConfirmed||input.role==='executor'||input.attempt>=2||input.remainingMs<1000)return false;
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
 if(result?.error)return JSON.stringify({kind,candidateId,status:result.status,error:normalize(result.error)});
 return JSON.stringify({kind,candidateId,result:typeof result==='string'?result:result?.observations?.map((o:any)=>({check:o.check,status:o.status,stdout:o.stdout,stderr:normalize(o.stderr),error:normalize(o.error)}))??result});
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
  if(kind!=='verify' || !candidateId || !contractDigest || !['FAIL','ERROR'].includes(result?.status))return undefined;
  const outcomes:string[]=[];
  for(const o of result.observations??[]){
   if(o.candidateId!==candidateId || o.contractDigest!==contractDigest || !o.required)continue;
   const failedStep=o.observations?.find((step:any)=>step.status==='FAIL'||step.status==='ERROR');
   for(const id of o.requirementIds??[])outcomes.push(JSON.stringify([
     id,o.evidenceKind,o.method,o.status,o.failureKind,failedStep?.action,failedStep?.selector,failedStep?.expected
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
