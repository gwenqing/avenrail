import {isDeepStrictEqual} from 'node:util';
import {citationField,type AcceptanceContract} from './acceptance.js';

export type CoverageAction={
 kind:'read-review-inputs'|'collect-evidence'|'repair-review'|'reconcile-history';
 nextAction:'verify'|'finalize';
 requirementIds:string[];
 reasons:string[];
 conflicts:{verificationId:string;checkId:string}[];
};

export const reviewInputFailure = 'Coverage reviewer did not read the supplied review inputs';

export function reviewInputsRead(review:any, expectedReceipt:string){
 return review?.readReceipt===expectedReceipt&&Array.isArray(review?.unreadInputs)&&review.unreadInputs.length===0;
}

export function coverageAction(contract:AcceptanceContract,review:any,rejects:string[]):CoverageAction|undefined {
 if(!rejects.length)return;
 if(rejects.includes(reviewInputFailure))return {kind:'read-review-inputs',nextAction:'finalize',requirementIds:[],
  reasons:[reviewInputFailure,...(Array.isArray(review?.unreadInputs)?review.unreadInputs:[])],conflicts:[]};
 const rows=Array.isArray(review?.requirements)?review.requirements:[];
 const missing=Array.isArray(review?.unverified)?review.unverified.filter((u:any)=>u.required!==false):[];
 const gaps=contract.requirements.filter(r=>rows.some((row:any)=>row.requirementId===r.id&&['FAIL','INCONCLUSIVE'].includes(row.verdict))||
  missing.some((u:any)=>typeof u.sourceQuote==='string'&&u.sourceQuote===r.sourceQuote));
 const conflicts=rejects.flatMap(reason=>{
  const match=/^Unresolved conflicting observation: ([^/]+)\/(.+)$/.exec(reason);
  return match?[{verificationId:match[1],checkId:match[2]}]:[];
 });
 if(gaps.length||missing.length)return {kind:'collect-evidence',nextAction:'verify',requirementIds:gaps.map(r=>r.id),
  reasons:[...new Set([...missing.map((u:any)=>String(u.text??u)),...rows.filter((row:any)=>row.verdict!=='PASS').map((row:any)=>String(row.limitation||row.text))])],conflicts};
 if(conflicts.length===rejects.length)return {kind:'reconcile-history',nextAction:'finalize',requirementIds:[],reasons:[],conflicts};
 return {kind:'repair-review',nextAction:'finalize',requirementIds:[],reasons:rejects,conflicts};
}

type Binding={candidateId:string;contractDigest:string;planDigest:string;verificationId:string};
export type ConflictReceipt={
 current:Binding; environment:string; oldPlanDigest:string; oldContractDigest?:string; verificationId:string; checkId:string;
 sourceQuote:string; reason:string; failureExcerpt:string; replacementCheckIds:string[]; reviewRef:string;
};
const binding=(r:Binding):Binding=>({candidateId:r.candidateId,contractDigest:r.contractDigest,planDigest:r.planDigest,verificationId:r.verificationId});

function failureText(o:any):string[]{
 return [o.error,o.stdout,o.stderr,...(Array.isArray(o.observations)?o.observations.filter((s:any)=>s.status==='FAIL').map((s:any)=>s.error):[])].filter((s):s is string=>typeof s==='string'&&s.trim().length>0);
}

/** A reviewer can decline to correct any failure. Offer bounded, verbatim evidence choices. */
export function correctionOutputSchema(base:any, reports:any[], contract:AcceptanceContract){
 const variants=[];
 let remaining=8192;
 for(const report of reports){
  for(const old of report.observations??[]){
   if(old.status!=='FAIL'||old.required!==true)continue;
   if(variants.length===16)return base;
   const variant=structuredClone(base.items),fields=variant.properties;
   fields.verificationId={type:'string',enum:[report.verificationId]};
   fields.checkId=citationField([old.check]);
   const quotes=contract.requirements.filter(r=>old.requirementIds?.includes(r.id)).map(r=>r.sourceQuote);
   if(quotes.length)fields.sourceQuote=citationField(quotes);
   const sources=failureText(old);
   if(sources.length&&sources.reduce((n,s)=>n+Buffer.byteLength(s),0)<=remaining){
    const lines=[...new Set(sources.flatMap(s=>s.split(/\r?\n/)).map(s=>s.trim()).filter(Boolean))];
    const bytes=Buffer.byteLength(JSON.stringify(lines));
    if(lines.length<=96&&bytes<=remaining){
     fields.failureExcerpt=citationField(lines);
     remaining-=bytes;
    }
   }
   variants.push(variant);
  }
 }
 return variants.length?{...base,items:{anyOf:variants}}:base;
}

/** Revalidate both ends when a partial adjudication is loaded from a checkpoint. */
export function checkConflictReceipt(c:any, report:any, priorReports:any[],contract:AcceptanceContract,environment:string,reviewRef:string,ancestors?:ReadonlyMap<string,AcceptanceContract>):ConflictReceipt|string {
 const prior=priorReports.find(p=>p.verificationId===c.verificationId&&p.candidateId===report.candidateId);
 const old=prior?.observations.find((o:any)=>o.check===c.checkId&&o.status==='FAIL'&&o.required===true);
 if(!old||!Object.entries(binding(prior)).every(([k,v])=>v&&old[k]===v)||!old.requirementIds?.length)
  return 'verificationId/checkId must identify a bound required failure in this scope.';
 const previous=prior.contractDigest===contract.digest?contract:ancestors?.get(prior.contractDigest);
 if(!previous||!old.requirementIds.every((id:string)=>previous.requirements.some(r=>r.id===id&&r.evidenceKind===old.evidenceKind)))
  return 'The historical check must bind to unchanged requirements in a verified earlier contract.';
 if(typeof c.reason!=='string'||!c.reason.trim())return 'reason must explain why the previous check was invalid.';
 const rawFailure=failureText(old);
 if(typeof c.failureExcerpt!=='string'||!c.failureExcerpt.trim()||!rawFailure.some(s=>typeof s==='string'&&s.includes(c.failureExcerpt)))
  return 'failureExcerpt must be one verbatim substring of the old error, stdout, stderr or failed step error. Put interpretation in reason.';
 if(!contract.requirements.some(r=>old.requirementIds.includes(r.id)&&r.sourceQuote===c.sourceQuote))
  return 'sourceQuote must exactly match a registered requirement affected by the old failure.';
 if(!Array.isArray(c.replacementCheckIds)||!c.replacementCheckIds.length||new Set(c.replacementCheckIds).size!==c.replacementCheckIds.length)
  return 'replacementCheckIds must name distinct checks in the current report.';
 const replacements=c.replacementCheckIds.map((id:string)=>report.observations.find((o:any)=>o.check===id&&o.status==='PASS'&&o.required===true&&
  o.evidenceKind===old.evidenceKind&&Object.entries(binding(report)).every(([k,v])=>v&&o[k]===v)&&o.requirementIds.some((req:string)=>old.requirementIds.includes(req))));
 if(replacements.some((o:any)=>!o)||!old.requirementIds.every((id:string)=>replacements.some((o:any)=>o.requirementIds.includes(id))))
  return 'replacementCheckIds must cover every affected requirement with bound required passes of the original evidence kind.';
 return {current:binding(report),environment,oldPlanDigest:prior.planDigest,...(previous!==contract?{oldContractDigest:previous.digest}:{}),verificationId:prior.verificationId,checkId:old.check,
  sourceQuote:c.sourceQuote,reason:c.reason,failureExcerpt:c.failureExcerpt,replacementCheckIds:c.replacementCheckIds,reviewRef};
}

/** Rewording coverage prose cannot supply a missing executable observation. */
export function requireChangedEvidence(baseline:any,plan:any,requirementIds:string[]){
 for(const id of requirementIds){
  const executable=(p:any)=>p.checks.filter((c:any)=>c.required&&c.requirementIds.includes(id)).map((c:any)=>
   c.method==='semantic'?{method:c.method,scope:c.requirement,assertion:c.assertion,refs:c.sourceRefs}:
   {method:c.method,argv:c.argv,service:c.service,steps:c.steps,expectedExit:c.expectedExit,expectedStdout:c.expectedStdout,
    prerequisites:(c.dependsOn??[]).map((name:string)=>p.checks.find((x:any)=>x.id===name)?.argv)});
  if(isDeepStrictEqual(executable(baseline),executable(plan)))throw Error('Missing new verification evidence for '+id+
   '. The previous coverage review found this requirement unproven. Exercise the missing transition and assert its observed outcome.');
 }
}
