import {deliveryStageInstructions,deliverableSchema,validateDeliverables,type Deliverable} from '../agents/implementation-handoff.js';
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
 const patchIds=review.repositoryPatchRequirementIds??[];
 const patchQuote=review.repositoryPatchRequestQuote??'';
 if(typeof patchQuote!=='string'||patchQuote&&!original.includes(patchQuote)||patchIds.length&&!patchQuote.trim())throw Error('Delivery patch requires an exact original-request quote');
 if(!Array.isArray(patchIds)||new Set(patchIds).size!==patchIds.length||patchIds.some((id:string)=>
    !contract.requirements.some(r=>r.id===id&&r.evidenceKind==='artifact')))throw Error('Invalid repository patch requirement binding');
 // The audit identifies the meaning of a requirement. The CLI assigns its producer and stage.
 let rows=review.deliverables;
 if(patchIds.length){
  if(!Array.isArray(rows))throw Error('Missing original-request deliverables');
  rows=rows.map(d=>({...d,requirementIds:d.requirementIds.filter((id:string)=>!patchIds.includes(id))})).filter(d=>d.requirementIds.length);
  for(const [index,id] of patchIds.entries()){
   const r=contract.requirements.find(item=>item.id===id)!;
   rows.push({id:'cli-repository-patch-'+index,kind:'other',stage:'cli-delivery',description:'CLI-generated change.patch against the recorded repository baseline',sourceQuote:r.sourceQuote,requirementIds:[id]});
  }
 }
 const deliverables=validateDeliverables(rows,expanded,original);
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
export async function auditOriginalScope(contract:AcceptanceContract,original:string,review:(prompt:string,schema:object)=>Promise<string>,repository=false){
 const ids=contract.requirements.filter(r=>r.evidenceKind==='artifact').map(r=>r.id);
 const schema={...scopeAuditSchema,required:[...scopeAuditSchema.required,'repositoryPatchRequirementIds','repositoryPatchRequestQuote'],properties:{...scopeAuditSchema.properties,repositoryPatchRequestQuote:{type:'string'},
  repositoryPatchRequirementIds:{type:'array',items:ids.length?{type:'string',enum:ids}:{type:'string'},...(ids.length?{}:{maxItems:0})}}};
 const ownership=(repository?'For this existing repository the CLI produces change.patch against the recorded input by default.':'For a new project the CLI can generate change.patch against the empty baseline when requested.')+
  ' Set repositoryPatchRequestQuote to the exact original wording asking for a patch as the delivery format, or the empty string. In repositoryPatchRequirementIds list registered artifact requirements solely about submitting the changes as a patch, even when the requester does not name Avenrail. The CLI creates that deliverable, verifies patch application and owns its check. Leave these IDs out of project deliverables. A product that itself creates patches, a specifically requested file within the project, or a mixed product obligation stays in project deliverables.';
 const result=JSON.parse(await review(`${deliveryStageInstructions}\nIndependently audit the COMPLETE original request against the registered acceptance requirements BEFORE implementation or executable verification. Review every registered ID exactly once. Find necessary user outcomes, constraints and negative cases not represented by the registry. Group related requirements without losing necessary scope. Propose only genuinely missing original requirements using new stable IDs, exact contiguous source quotes and the appropriate evidenceKind. Do not invent enhancements, rewrite existing IDs, execute checks, or claim functionality works. Inspect REGISTRY COVERAGE only. Missing implementation, absent files, unexecuted tests and runtime failures are execution states, never missing registry scope or scope limitations. Do not delegate the audit itself to the implementation executor. Keep missing empty when all scope is represented. limitations contains only unresolved ambiguities in the original scope. The runtime derives completeness from missing/limitations; do not supply a complete flag. A written response, delivery note or report is a document. Reserve other for output types outside implementation, document, data and media. Also return a concise deliverables list describing the actual original requested output types (implementation, document, data, media or other), each with a stable id, description, exact sourceQuote and mapped requirementIds. Set stage=project for content that the executor must implement or write, including any application export, test harness, and delivery record. Use stage=cli-delivery for formal packaging of the requested changes. ${ownership} Split mixed deliverables into separate rows with exact source quotes and preserve every applicable requirement ID. Describe only structural contents in project rows; their linked execution results remain required at independent verification or final coverage. Map every registered and proposed missing requirement to at least one deliverable. A software task needs actual implementation; a document-only task needs the requested document. Do not substitute audit/status output or invent extra deliverables. These are handoff expectations, not acceptance evidence. Original request:\n${original}\nRegistered contract:\n${JSON.stringify(contract)}`,schema));
 return validateScopeAudit(result,contract,original);
}

// A second original-scope audit may specialize an unclassified output. Keep every
// original binding, stage and description. The candidate still requires a fresh review.
export function specializeDeliverableKinds(original:Deliverable[],
 conflicts:{id:string;observedKind:string}[],audit:ReturnType<typeof validateScopeAudit>){
 return original.map(d=>{
  const found=conflicts.find(c=>c.id===d.id);
  if(!audit.accepted||d.kind!=='other'||!found)return d;
  const reviewed=audit.review.deliverables.find((row:typeof d)=>row.id===d.id);
  if(!reviewed||reviewed.kind!==found.observedKind||reviewed.sourceQuote!==d.sourceQuote||
     (reviewed.stage??'project')!==(d.stage??'project')||reviewed.requirementIds.length!==d.requirementIds.length||
     !d.requirementIds.every(id=>reviewed.requirementIds.includes(id)))return d;
  return {...d,kind:reviewed.kind};
 });
}

export function requirementProgress(contract:AcceptanceContract|undefined,report:any,candidateId:string|undefined){
 if(!contract)return null;
 const current=report?.candidateId===candidateId&&report?.contractDigest===contract.digest&&Boolean(report?.verificationId)&&Boolean(report?.planDigest);
 return {deliveryApproved:false,meaning:'Executed check coverage only; final independent coverage and delivery gates still apply',requirements:contract.requirements.map(r=>{
  const observations=current?(report.observations??[]).filter((o:any)=>o.required===true&&o.requirementIds?.includes(r.id)&&o.evidenceKind===r.evidenceKind&&o.candidateId===candidateId&&o.contractDigest===contract.digest&&o.planDigest===report.planDigest&&o.verificationId===report.verificationId):[];
  return {requirementId:r.id,evidenceKind:r.evidenceKind,status:!observations.length?'UNVERIFIED':observations.every((o:any)=>o.status==='PASS')?'CHECKS_PASSED':observations.some((o:any)=>o.status==='FAIL'||o.status==='ERROR')?'UNRESOLVED':observations.some((o:any)=>o.status==='BLOCKED')?'BLOCKED':'INCONCLUSIVE',checks:observations.map((o:any)=>({id:o.check,status:o.status}))};
 })};
}
