import {createHash} from 'node:crypto';
import type {AcceptanceContract} from '../acceptance/acceptance.js';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const deliverableKinds=['implementation','document','data','media','other'];
export type Deliverable={id:string;kind:string;description:string;sourceQuote:string;requirementIds:string[]};
export const deliverableSchema={type:'object',additionalProperties:false,required:['id','kind','description','sourceQuote','requirementIds'],properties:{id:{type:'string'},kind:{enum:deliverableKinds},description:{type:'string'},sourceQuote:{type:'string'},requirementIds:{type:'array',minItems:1,items:{type:'string'}}}};
const text=(s:any):s is string=>typeof s==='string'&&s.trim().length>0;

/** Output types come from original scope, never filenames or the executor's claims. */
export function validateDeliverables(value:any,contract:AcceptanceContract,original:string):Deliverable[]{
 if(!Array.isArray(value)||!value.length)throw Error('Missing original-request deliverables');
 const ids=new Set<string>(),known=new Set(contract.requirements.map(r=>r.id)),covered=new Set<string>();
 const rows=value.map(d=>{
  if(!d||!text(d.id)||ids.has(d.id)||!deliverableKinds.includes(d.kind)||!text(d.description)||!text(d.sourceQuote)||!original.includes(d.sourceQuote)||!Array.isArray(d.requirementIds)||!d.requirementIds.length||new Set(d.requirementIds).size!==d.requirementIds.length||d.requirementIds.some((id:any)=>!known.has(id)))throw Error('Invalid, duplicate or unsourced deliverable');
  ids.add(d.id);for(const id of d.requirementIds)covered.add(id);
  return {id:d.id,kind:d.kind,description:d.description,sourceQuote:d.sourceQuote,requirementIds:[...d.requirementIds]};
 });
 if(contract.requirements.some(r=>!covered.has(r.id)))throw Error('Deliverable handoff omits registered requirements');
 return rows;
}

export function executorHandoff(original:string,deliverables:Deliverable[],objective:string){
 return `IMPLEMENTATION HANDOFF: The platform has already completed the registry scope audit. That audit examined whether requirements were registered, not whether the requested product exists. Your job in this call is to produce or repair the ORIGINAL requested deliverables in project/. Do not rerun the platform scope audit or return an audit/plan/status document as a substitute for implementation. For a document-only request, produce the actual requested document. Source-grounded required deliverables:\n${JSON.stringify(deliverables)}\nOriginal user request (authoritative):\n${original}\nController objective (subordinate to the original deliverables; audit-only wording does not redefine the task):\n${objective}\nReturn what was actually produced and any remaining gaps. Do not claim acceptance or final delivery; independent checks follow.`;
}

export const readinessSchema={type:'object',additionalProperties:false,required:['contractProblems','deliverables'],properties:{contractProblems:{type:'array',items:{type:'string'}},deliverables:{type:'array',items:{type:'object',additionalProperties:false,required:['deliverableId','present','artifactKind','evidencePaths','reason'],properties:{deliverableId:{type:'string'},present:{type:'boolean'},artifactKind:{enum:deliverableKinds},evidencePaths:{type:'array',items:{type:'string'}},reason:{type:'string'}}}}}};

export function validateCandidateReadiness(review:any,input:{candidateId:string;contract:AcceptanceContract;deliverables:Deliverable[];original:string;files:Record<string,string>}){
 const {candidateId,contract,original,files}=input;
 const expected=validateDeliverables(input.deliverables,contract,original);
 if(!review||!Array.isArray(review.contractProblems)||review.contractProblems.some((p:any)=>!text(p))||!Array.isArray(review.deliverables))throw Error('Malformed candidate readiness review');
 const rows=new Map<string,any>();
 for(const row of review.deliverables){
  if(!row||!expected.some(d=>d.id===row.deliverableId)||rows.has(row.deliverableId)||typeof row.present!=='boolean'||!deliverableKinds.includes(row.artifactKind)||!Array.isArray(row.evidencePaths)||row.evidencePaths.some((p:any)=>!text(p))||!text(row.reason))throw Error('Invalid candidate readiness row');
  // Native reviewers inspect project/ from their model workspace. Accept that
  // prefix only when it resolves to an exact captured key; never resolve '..',
  // absolute paths, or prefer a stripped path over a real same-named key.
  const evidencePaths=row.evidencePaths.map((p:string)=>Object.hasOwn(files,p)?p:
   p.startsWith('project/')&&Object.hasOwn(files,p.slice(8))?p.slice(8):p);
  rows.set(row.deliverableId,{...row,evidencePaths});
 }
 const rejects=[...review.contractProblems];
 for(const d of expected){
  const row=rows.get(d.id);
  if(!row)throw Error('Missing deliverable readiness row: '+d.id);
  // References must identify actual captured candidate files. No audit/run logs,
  // absolute paths, directories or self-reported existence can satisfy this gate.
  if(!row.present||row.artifactKind!==d.kind||!row.evidencePaths.length||row.evidencePaths.some((p:string)=>!Object.hasOwn(files,p)))rejects.push('Requested deliverable is not present with bound evidence: '+d.id);
 }
 return {candidateId,contractDigest:contract.digest,deliverablesDigest:digest(expected),filesDigest:digest(files),accepted:rejects.length===0,rejects,review:{...review,deliverables:[...rows.values()]},
  meaning:'Independent structural readiness only; it proves neither behavior nor final acceptance'};
}

export function currentCandidateReadiness(state:any,files:Record<string,string>,deliverables:Deliverable[]){
 const r=state.candidateReadiness;
 if(!r||!state.stopConfirmed||!state.acceptanceContract||r.candidateId!==state.candidateId||r.contractDigest!==state.acceptanceContract.digest||r.filesDigest!==digest(files)||r.deliverablesDigest!==digest(deliverables))return null;
 try{return validateCandidateReadiness(r.review,{candidateId:state.candidateId,contract:state.acceptanceContract,deliverables,original:state.originalRequest,files});}catch{return null;}
}

export async function reviewCandidateReadiness(input:{candidateId:string;contract:AcceptanceContract;deliverables:Deliverable[];original:string;files:Record<string,string>},review:(prompt:string,schema:object)=>Promise<string>){
 const verdict=JSON.parse(await review(`Independently inspect the actual candidate files read-only BEFORE executable acceptance. Determine only whether the requested TYPES OF DELIVERABLES exist. This is not feature completeness, runtime verification, visual approval, or delivery authorization. Derive output expectations from the original request; report contractProblems if supplied deliverable types contradict it. Inspect relevant actual files, not executor messages, audit labels, README claims or filenames alone. An audit, requirements registry, plan or status document cannot substitute for requested implementation, dataset, media or other product. Empty files, declarations and placeholders alone do not establish a usable implementation. Conversely, a pure design/audit/document request must remain document-only; do not demand code or new scope. For each expected deliverable, return one row with actual candidate-relative evidencePaths and the observed artifactKind; present=false when missing. Explain gaps in reason. Do not execute checks or edit files. Original:\n${input.original}\nRequired deliverables:\n${JSON.stringify(input.deliverables)}\nCandidate identity: ${input.candidateId}\nCaptured files (hashes, not proof of correctness):\n${JSON.stringify(input.files)}`,readinessSchema));
 return validateCandidateReadiness(verdict,input);
}
