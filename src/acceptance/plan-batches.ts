import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {atomic} from '../orchestration/run.js';
import {validatePlan,type AcceptanceContract} from './acceptance.js';

/** Persist independently generated groups. A failed generation never discards earlier valid groups. */
export function applyPlanGroupSize(state:any,override:number|undefined,resuming:boolean) {
 const previous=state.limits?.planGroupSize??16,next=override??previous;
 if(!Number.isInteger(next)||next<1||next>16)throw Error('Invalid --plan-group-size: expected an integer from 1 to 16');
 if(resuming&&next!==previous){state.limitChanges??=[];state.limitChanges.push({at:Date.now(),revision:state.revision,kind:'plan-group-size',previous,next,reason:'Explicit planning group override; requirements, history and total deadline preserved'});}
 state.limits.planGroupSize=next;
}
export async function buildBatchedPlan(input:{root:string;candidateId:string;environment:string;contract:AcceptanceContract;original:string;failedCheckIds:string[];rejectedPlanDigests?:string[];groupSize?:number;review?:(plan:any)=>Promise<void>;generate:(contract:AcceptanceContract,feedback:string)=>Promise<any>}) {
 const groupSize=input.groupSize??16;
 if(!Number.isInteger(groupSize)||groupSize<1||groupSize>16)throw Error('Invalid planning group size');
 const key=createHash('sha256').update(JSON.stringify([input.candidateId,input.environment,input.contract.digest,groupSize,...(input.rejectedPlanDigests??[])])).digest('hex');
 const base=path.join(input.root,'plan-batches',key);await fs.mkdir(base,{recursive:true});
 const groups:AcceptanceContract['requirements'][]=[];
 for(let offset=0;offset<input.contract.requirements.length;offset+=groupSize)groups.push(input.contract.requirements.slice(offset,offset+groupSize));
 const plans:any[]=[];
 for(let i=0;i<groups.length;i++){
  const file=path.join(base,String(i)+'.json');
  let plan:any;
  plan=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>undefined);
  if(plan && plan.checks.some((c:any)=>input.failedCheckIds.includes(groups.length===1?c.id:'g'+i+'-'+c.id)))plan=undefined;
  const validate=async(p:any)=>{
   validatePlan(p,input.contract,input.original,true);
   const selected=new Set(groups[i].map(r=>r.id)),covered=new Set<string>();
   for(const c of p.checks)for(const id of c.requirementIds){if(!selected.has(id))throw Error('Check outside current planning group: '+id);if(c.required)covered.add(id);}
   for(const id of selected)if(!covered.has(id))throw Error('Planning group missing requirement: '+id);
   await input.review?.(p);
  };
  const feedbackFile=path.join(base,String(i)+'.feedback.json');
  const saved=await fs.readFile(feedbackFile,'utf8').then(JSON.parse).catch(error=>{
   if(error.code==='ENOENT')return null;
   throw error;
  });
  // Older checkpoints contain only the validation message.
  const reference='\nRead the rejected draft and its diagnostic for this planning group at '+feedbackFile+'. Correct the draft while preserving the registered requirements.';
  let feedback=typeof saved==='string'?saved:saved?saved.error+reference:'';
  const recordRejection=async(draft:unknown,error:unknown)=>{
   const message=String(error);
   await atomic(feedbackFile,{draft,error:message});
   return message+reference;
  };
  if(plan)try{await validate(plan);}catch(error){feedback=await recordRejection(plan,error);plan=undefined;}
  if(!plan) {
   for(let attempt=0;attempt<2;attempt++){
    // Subset is generation context only. The full contract digest remains authoritative.
    plan=await input.generate({...input.contract,requirements:groups[i]},feedback);
    try{await validate(plan);break;}catch(error){
     feedback=await recordRejection(plan,error);
     if(attempt)throw error;
    }
   }
   await atomic(file,plan);
   await fs.rm(feedbackFile,{force:true});
  }
  plans.push(plan);
 }
 const combined={contractDigest:input.contract.digest,coverage:plans.map(p=>p.coverage).join('\n'),reuseGuards:[...new Set(plans.flatMap(p=>p.reuseGuards??[]))],checks:plans.flatMap((p,i)=>p.checks.map((c:any)=>{
  const prefix=groups.length===1?'':'g'+i+'-';
  return {...c,id:prefix+c.id,...(c.dependsOn===undefined?{}:{dependsOn:c.dependsOn.map((id:string)=>prefix+id)})};
 }))};
 const digest=validatePlan(combined,input.contract,input.original);
 if(input.rejectedPlanDigests?.includes(digest)){
  // Discard only the generated drafts. Sealed plans and rejection evidence stay in the run.
  await Promise.all(groups.map((_,i)=>fs.rm(path.join(base,String(i)+'.json'),{force:true})));
  throw Error('Generated checks repeat a plan rejected for missing required evidence');
 }
 return combined;
}
