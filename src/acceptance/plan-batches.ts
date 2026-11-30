import {CheckerReviewBindingError,RoleConfigurationError,SupervisorReplan,SupervisorReviewUnavailable,VerifierDraftTimeout} from '../runtime/errors.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomic} from '../state/atomic.js';
import {browserEvidenceId,browserTextInput} from '../verification/browser-evidence.js';
import {requireChangedEvidence} from './coverage-recovery.js';
import {diagnosticScope,validateAssignedPlan,validatePlan,type AcceptanceContract} from './acceptance.js';

function mapCheckIds(check:any,map:(id:string)=>string){
 const argv=check.method==='command'&&Array.isArray(check.argv)?check.argv.map((arg:string)=>{
  const text=browserTextInput(arg);
  if(text)return '{browserText:'+map(text.producer)+':'+text.name+'}';
  const id=browserEvidenceId(arg);
  return id===undefined?arg:'{browserEvidence:'+map(id)+'}';
 }):check.argv;
 return {...check,id:map(check.id),...(argv?{argv}:{}),
  ...(check.dependsOn?{dependsOn:check.dependsOn.map(map)}:{})};
}

/** Persist independently generated groups. A failed generation never discards earlier valid groups. */
export function applyPlanGroupSize(state:any,override:number|undefined,resuming:boolean) {
 const previous=state.limits?.planGroupSize??16,next=override??previous;
 if(!Number.isInteger(next)||next<1||next>16)throw Error('Invalid --plan-group-size: expected an integer from 1 to 16');
 if(resuming&&next!==previous){state.limitChanges??=[];state.limitChanges.push({at:Date.now(),revision:state.revision,kind:'plan-group-size',previous,next,reason:'Explicit planning group override; requirements, history and total deadline preserved'});}
 state.limits.planGroupSize=next;
}
export async function buildBatchedPlan(input:{stableCheckIds?:string[];passingSeed?:{digest:string;requirementIds:string[];plan:any};root:string;candidateId:string;environment:string;contract:AcceptanceContract;original:string;verificationRequirementIds?:string[];diagnosticIntentDigest?:string;retryDiagnosticId?:string;repairBaseline?:any;repairRequirementIds?:string[];failedCheckIds:string[];rejectedPlanDigests?:string[];groupSize?:number;review?:(plan:any)=>Promise<void>;onGroupReady?:(plan:any,scope:string[],last:boolean)=>Promise<void>;generate:(contract:AcceptanceContract,feedback:string)=>Promise<any>}) {
 const groupSize=input.groupSize??16;
 if(!Number.isInteger(groupSize)||groupSize<1||groupSize>16)throw Error('Invalid planning group size');
 const scope=diagnosticScope(input.contract,input.original,input.verificationRequirementIds);
 const requirements=scope?input.contract.requirements.filter(r=>scope.includes(r.id)):input.contract.requirements;
 // Missing intent on older decisions can start a fresh attempt, never reopen an old purpose's batches.
 const intent=input.diagnosticIntentDigest;
 if(intent!==undefined&&!/^[a-f0-9]{64}$/.test(intent))throw Error('Invalid diagnostic intent digest');
 const seed=!scope&&!input.repairBaseline?input.passingSeed:undefined;
 const stable=new Set(input.stableCheckIds);
 const key=createHash('sha256').update(JSON.stringify([input.candidateId,input.environment,input.contract.digest,groupSize,...(stable.size?[{stable:[...stable].sort()}]:[]),...(seed?[{passingDiagnostic:seed.digest}]:[]),...(input.rejectedPlanDigests??[]),...(scope?[{diagnostic:scope,intent:intent??randomUUID(),retry:input.retryDiagnosticId}]:[])])).digest('hex');
 const base=path.join(input.root,'plan-batches',key);await fs.mkdir(base,{recursive:true});
 type Group={slot:string;prefix:string;requirements:AcceptanceContract['requirements']};
 const groups:Group[]=[];
 const pending=seed?requirements.filter(r=>!seed.requirementIds.includes(r.id)):requirements;
 let nextPrefix='g';
 if(seed){
  groups.push({slot:'passed',prefix:'',requirements:requirements.filter(r=>seed.requirementIds.includes(r.id))});
  while(seed.plan.checks.some((c:any)=>c.id.startsWith(nextPrefix)))nextPrefix+='g';
 }
 for(let offset=0;offset<pending.length;offset+=groupSize){
  const slot=String(groups.length);
  groups.push({slot,prefix:!seed&&requirements.length<=groupSize?'':nextPrefix+slot+'-',requirements:pending.slice(offset,offset+groupSize)});
 }
 const plans:any[]=[];
 planning: for(let i=0;i<groups.length;){
  const {slot,prefix,requirements}=groups[i];
  const file=path.join(base,slot+'.json');
  const splitFile=path.join(base,slot+'.split.json');
  const selectedIds=requirements.map(r=>r.id);
  const split=()=>{
   const mid=Math.ceil(requirements.length/2);
   groups.splice(i,1,...[requirements.slice(0,mid),requirements.slice(mid)].map((part,j)=>{
    const side=j===0?'a':'b';
    return {slot:slot+side,prefix:prefix+side+'-',requirements:part};
   }));
  };
  const savedSplit=await fs.readFile(splitFile,'utf8').then(JSON.parse).catch(error=>{
   if(error.code!=='ENOENT')throw error;
   return null;
  });
  if(savedSplit){
   if(requirements.length<2||JSON.stringify(savedSplit.requirementIds)!==JSON.stringify(selectedIds))throw Error('Invalid verifier split checkpoint: '+splitFile);
   split();continue;
  }
  let plan:any;
  plan=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>undefined);
  if(!plan&&slot==='passed')plan=seed?.plan;
  if(input.repairBaseline){
   const selected=new Set(selectedIds);
   const checks=input.repairBaseline.checks.filter((c:any)=>c.requirementIds.every((id:string)=>selected.has(id)));
   if(checks.length&&checks.every((c:any)=>(stable.has(c.id)||c.id.startsWith(prefix)))&&requirements.every(r=>checks.some((c:any)=>c.required&&c.requirementIds.includes(r.id)))){
    plan={...input.repairBaseline,checks:checks.map((c:any)=>mapCheckIds(c,id=>stable.has(id)?id:id.slice(prefix.length)))};
    await atomic(file,plan);
   }
  }
  let baseline=plan;
  let failed=(slot==='passed'?[]:baseline?.checks??[]).filter((c:any)=>input.failedCheckIds.includes(stable.has(c.id)?c.id:prefix+c.id));
  let repairIds=new Set<string>(failed.map((c:any)=>c.id));
  if(failed.length)plan=undefined;
  const validate=async(p:any)=>{
   validateAssignedPlan(p,input.contract,input.original,selectedIds);
   if(input.repairBaseline&&baseline){
    const repairIds=(input.repairRequirementIds??[]).filter(id=>selectedIds.includes(id));
    requireChangedEvidence(baseline,p,repairIds);
   }
   await input.review?.(p);
  };
  const feedbackFile=path.join(base,slot+'.feedback.json');
  const reviewFile=path.join(base,slot+'.review.json');
  const reviewKey=createHash('sha256').update(JSON.stringify([selectedIds,input.failedCheckIds,input.repairRequirementIds,input.repairBaseline])).digest('hex');
  const pendingReview=await fs.readFile(reviewFile,'utf8').then(JSON.parse).catch(error=>{
   if(error.code!=='ENOENT')throw error;
   return null;
  });
  if(pendingReview?.key===reviewKey)plan=pendingReview.draft;
  const saved=await fs.readFile(feedbackFile,'utf8').then(JSON.parse).catch(error=>{
   if(error.code==='ENOENT')return null;
   throw error;
  });
  // Older checkpoints contain only the validation message.
  const reference='\nRead the rejected draft and its diagnostic for this planning group at '+feedbackFile+'. Correct the draft while preserving the registered requirements.';
  let feedback=typeof saved==='string'?saved:saved?saved.error+reference:'';
  let editingItems=false;
  const retainOtherItems=(draft:any,message:string)=>{
   if(input.repairBaseline||(failed.length&&!editingItems)||!Array.isArray(draft?.checks))return;
   const marker='Error: CHECKER_PLAN_INVALID: ';
   if(!message.startsWith(marker))return;
   let issues;
   try{issues=JSON.parse(message.slice(marker.length));}catch{return;}
   if(!Array.isArray(issues)||!issues.length||!issues.every(i=>i?.severity==='error'&&i.code==='INVALID_BROWSER_STEP'))return;
   const ids=new Set<string>(issues.map(i=>i.check));
   const items=draft.checks.filter((c:any)=>ids.has(c.id));
   if(items.length!==ids.size||items.length===draft.checks.length||items.some((c:any)=>c.dependsOn?.some((id:string)=>!ids.has(id))))return;
   baseline=draft;failed=items;repairIds=ids;editingItems=true;
  };
  if(!plan&&saved?.draft)retainOtherItems(saved.draft,String(saved.error));
  const recordRejection=async(draft:unknown,error:unknown)=>{
   if(error instanceof CheckerReviewBindingError){await atomic(reviewFile,{key:reviewKey,draft});throw error;}
   if(error instanceof RoleConfigurationError||error instanceof SupervisorReplan||error instanceof SupervisorReviewUnavailable)throw error;
   const message=String(error);
   await atomic(feedbackFile,{draft,error:message});
   retainOtherItems(draft,message);
   return message+reference;
  };
  if(plan)try{
   await validate(plan);
   if(pendingReview?.key===reviewKey)await atomic(file,plan);
  }catch(error){feedback=await recordRejection(plan,error);plan=undefined;}
  if(pendingReview)await fs.rm(reviewFile,{force:true});
  if(!plan&&requirements.length>groupSize){
   await atomic(splitFile,{requirementIds:selectedIds,reason:'seed-needs-planning'});split();continue;
  }
  if(!plan) {
   let preflightRejected=false;
   for(let attempt=0;attempt<2;attempt++){
    // Subset is generation context only. The full contract digest remains authoritative.
    const assigned=failed.length?requirements.filter(r=>failed.some((c:any)=>c.requirementIds.includes(r.id))):requirements;
    const repair=editingItems?'Correct only the rejected browser steps in checks '+JSON.stringify([...repairIds])+'. Read the full draft in '+feedbackFile+'. Return the corrected check items with their original IDs and requirement bindings; the host retains all other items.':failed.length?'Repair only these check IDs, returning one replacement per ID with the original requirement bindings. For a state-dependent failure keep a real browser interaction and a separate required command asserting its fresh observations. The repaired ID can be either check; add its required producer or consumer as needed, connected via dependsOn and {browserEvidence:ID}. The runtime retains all other checks, their order and prerequisites. Previous definitions are in '+file+'. Check IDs: '+JSON.stringify([...repairIds]):'';
    let draft;
    try{
     draft=await input.generate({...input.contract,requirements:assigned},[feedback,repair].filter(Boolean).join('\n'));
    }catch(error){
     if(!(error instanceof VerifierDraftTimeout))throw error;
     if(requirements.length===1||failed.length||input.repairBaseline){
      throw new VerifierDraftTimeout(error.evidence,assigned.map(r=>r.id));
     }
     await atomic(splitFile,{requirementIds:selectedIds,reason:'verifier-timeout-without-draft',evidence:error.evidence});
     split();continue planning;
    }
    try{
     plan=draft;
     if(failed.length){
      const replacements=new Map<string,any>();
      const added=new Map<string,any>();
      const originalIds=new Set(baseline.checks.map((c:any)=>c.id));
      for(const check of draft.checks){
       if(originalIds.has(check.id)&&!repairIds.has(check.id))continue;
       const target=repairIds.has(check.id)?replacements:added;
       if(target.has(check.id))throw Error('Duplicate repair check: '+check.id);
       target.set(check.id,check);
      }
      const inserted=new Set<string>();
      const checks=baseline.checks.flatMap((prior:any)=>{
       if(!repairIds.has(prior.id))return [prior];
       const next=replacements.get(prior.id);
       if(!next||next.required!==prior.required||next.evidenceKind!==prior.evidenceKind||
        JSON.stringify([...next.requirementIds].sort())!==JSON.stringify([...prior.requirementIds].sort()))
        throw Error('Replacement must retain check and requirement bindings: '+prior.id);
       const dependsOn=[...new Set<string>([...(prior.dependsOn??[]),...(next.dependsOn??[])])];
       const inputs=next.method==='command'?(next.argv??[]).map(browserEvidenceId):[];
       const prerequisites=[];
       for(const id of dependsOn){
        const capture=added.get(id);
        if(!capture)continue;
        if(!inputs.includes(id)||capture.method!=='browser'||capture.required!==true||
          !capture.requirementIds?.every((r:string)=>next.requirementIds.includes(r)))
         throw Error('Extra repair check must provide a required browser observation for the failed check: '+id);
        if(!inserted.has(id)){prerequisites.push(capture);inserted.add(id);}
       }
       return [...prerequisites,{...next,dependsOn}];
      });
      for(const [id,extra] of added){
       if(inserted.has(id))continue;
       const refs=extra.method==='command'?(extra.argv??[]).map(browserEvidenceId):[];
       const sources=(extra.dependsOn??[]).filter((dep:string)=>refs.includes(dep)&&replacements.get(dep)?.method==='browser');
       const bindings=new Set(sources.flatMap((dep:string)=>replacements.get(dep).requirementIds));
       if(!sources.length||extra.required!==true||!extra.requirementIds?.every((r:string)=>bindings.has(r)))
        throw Error('Extra checks must produce or assert fresh browser evidence for a repaired check: '+id);
       checks.push(extra);
      }
      plan={...draft,coverage:baseline.coverage,reuseGuards:[...new Set([...(baseline.reuseGuards??[]),...(draft.reuseGuards??[])])],checks};
     }
     await validate(plan);break;
    }catch(error){
     feedback=await recordRejection(plan,error);
     const invalidSteps=error instanceof Error&&error.message.startsWith('CHECKER_PLAN_INVALID: [');
     if(attempt&&preflightRejected&&invalidSteps&&!scope&&requirements.length>1&&!input.repairBaseline&&!input.failedCheckIds.length){
      await atomic(splitFile,{requirementIds:selectedIds,reason:'repeated-formal-preflight-rejection'});
      split();continue planning;
     }
     if(attempt)throw error;
     preflightRejected=invalidSteps;
    }
   }
   await atomic(file,plan);
   await fs.rm(feedbackFile,{force:true});
  }
  // Keep public check identities when a short formal plan only adds the missing group.
  const existingIds=new Set<string>(plans.flatMap(p=>p.checks.map((c:any)=>c.id)));
  const retainIds=seed&&groups.length===2&&requirements.length<=groupSize&&
   plan.checks.every((c:any)=>!existingIds.has(c.id));
  const normalized={...plan,checks:plan.checks.map((check:any)=>mapCheckIds(check,id=>retainIds||stable.has(id)?id:prefix+id))};
  await input.onGroupReady?.(normalized,selectedIds,i===groups.length-1);
  plans.push(normalized);i++;
 }
 const combined={contractDigest:input.contract.digest,coverage:plans.map(p=>p.coverage).join('\n'),reuseGuards:[...new Set(plans.flatMap(p=>p.reuseGuards??[]))],checks:plans.flatMap(p=>p.checks)};
 const digest=scope?validateAssignedPlan(combined,input.contract,input.original,scope):validatePlan(combined,input.contract,input.original);
 if(input.rejectedPlanDigests?.includes(digest)){
  // Discard only the generated drafts. Sealed plans and rejection evidence stay in the run.
  await Promise.all(groups.map(({slot})=>fs.rm(path.join(base,slot+'.json'),{force:true})));
  throw Error('Generated checks repeat a plan rejected for missing required evidence');
 }
 return combined;
}
