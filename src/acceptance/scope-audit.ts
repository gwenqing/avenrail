import {deliveryStageInstructions,deliverableSchema,validateDeliverables} from '../agents/implementation-handoff.js';
import {mergeContract,requirementSchema,validateContract,type AcceptanceContract} from './acceptance.js';

export const scopeAuditPolicy='deliverable-stages-v1';
export const scopeAuditSchema={type:'object',additionalProperties:false,required:['reviewedRequirementIds','missing','limitations','deliverables'],properties:{
 deliverables:{type:'array',minItems:1,items:deliverableSchema},reviewedRequirementIds:{type:'array',items:{type:'string'}},
 missing:{type:'array',items:requirementSchema},limitations:{type:'array',items:{type:'string'}}}};

export function validateScopeAudit(review:any,contract:AcceptanceContract,original:string){
 validateContract(contract,original);
 if(!review||!Array.isArray(review.reviewedRequirementIds)||!Array.isArray(review.missing)||!Array.isArray(review.limitations)||review.limitations.some((x:any)=>typeof x!=='string'))throw Error('Malformed original-scope audit');
 const ids=new Set(review.reviewedRequirementIds);
 if(ids.size!==contract.requirements.length||review.reviewedRequirementIds.length!==ids.size||contract.requirements.some(r=>!ids.has(r.id)))throw Error('Scope audit must review every registered requirement exactly once');
 if(review.missing.length){
  if(review.missing.some((r:any)=>ids.has(r.id)))throw Error('Scope audit may propose new requirements, never redefine registered ones');
  mergeContract(contract,review.missing,original); // validates exact sources, IDs and evidence floors
 }
 const expanded=review.missing.length?mergeContract(contract,review.missing,original):contract;
 const deliverables=validateDeliverables(review.deliverables,expanded,original);
 const complete=review.missing.length===0&&review.limitations.length===0;
 const normalized={...review,deliverables,complete};
 return {policy:scopeAuditPolicy,contractDigest:contract.digest,requestDigest:contract.requestDigest,review:normalized,accepted:complete};
}

export function currentScopeAudit(state:any){
 const a=state.scopeAudit,c=state.acceptanceContract;
 if(!a||!c||a.contractDigest!==c.digest||a.requestDigest!==c.requestDigest)return null;
 try{return validateScopeAudit(a.review,c,state.originalRequest);}catch{return null;}
}

/** Scope is checked before work/verification, and again whenever its immutable digest changes.
 * The model proposes missing scope; only the controller can append it through mergeContract.
 */
export async function auditOriginalScope(contract:AcceptanceContract,original:string,review:(prompt:string,schema:object)=>Promise<string>){
 const result=JSON.parse(await review(`${deliveryStageInstructions}\nIndependently audit the COMPLETE original request against the registered acceptance requirements BEFORE implementation or executable verification. Review every registered ID exactly once. Find necessary user outcomes, constraints and negative cases not represented by the registry. Group related requirements without losing necessary scope. Propose only genuinely missing original requirements using new stable IDs, exact contiguous source quotes and the appropriate evidenceKind. Do not invent enhancements, rewrite existing IDs, execute checks, or claim functionality works. Inspect REGISTRY COVERAGE only. Missing implementation, absent files, unexecuted tests and runtime failures are execution states, never missing registry scope or scope limitations. Do not delegate the audit itself to the implementation executor. Keep missing empty when all scope is represented. limitations contains only unresolved ambiguities in the original scope. The runtime derives completeness from missing/limitations; do not supply a complete flag. Also return a concise deliverables list describing the actual original requested output types (implementation, document, data, media or other), each with a stable id, description, exact sourceQuote and mapped requirementIds. Set stage=project for content that the executor must implement or write, including any application export, test harness, and delivery record. Use stage=cli-delivery exclusively for the formal source snapshot or input-baseline patch that the original request explicitly assigns to Avenrail itself. Split mixed deliverables into separate rows with exact source quotes and preserve every applicable requirement ID. Describe only structural contents in project rows; their linked execution results remain required at independent verification or final coverage. Map every registered and proposed missing requirement to at least one deliverable. A software task needs actual implementation; a document-only task needs the requested document. Do not substitute audit/status output or invent extra deliverables. These are handoff expectations, not acceptance evidence. Original request:\n${original}\nRegistered contract:\n${JSON.stringify(contract)}`,scopeAuditSchema));
 return validateScopeAudit(result,contract,original);
}

export function requirementProgress(contract:AcceptanceContract|undefined,report:any,candidateId:string|undefined){
 if(!contract)return null;
 const current=report?.candidateId===candidateId&&report?.contractDigest===contract.digest&&Boolean(report?.verificationId)&&Boolean(report?.planDigest);
 return {deliveryApproved:false,meaning:'Executed check coverage only; final independent coverage and delivery gates still apply',requirements:contract.requirements.map(r=>{
  const observations=current?(report.observations??[]).filter((o:any)=>o.required===true&&o.requirementIds?.includes(r.id)&&o.evidenceKind===r.evidenceKind&&o.candidateId===candidateId&&o.contractDigest===contract.digest&&o.planDigest===report.planDigest&&o.verificationId===report.verificationId):[];
  return {requirementId:r.id,evidenceKind:r.evidenceKind,status:!observations.length?'UNVERIFIED':observations.every((o:any)=>o.status==='PASS')?'CHECKS_PASSED':observations.some((o:any)=>o.status==='FAIL'||o.status==='ERROR')?'UNRESOLVED':observations.some((o:any)=>o.status==='BLOCKED')?'BLOCKED':'INCONCLUSIVE',checks:observations.map((o:any)=>({id:o.check,status:o.status}))};
 })};
}
