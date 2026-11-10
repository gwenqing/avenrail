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
