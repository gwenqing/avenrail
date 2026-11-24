import {registeredRequirementSubset} from './requirement-selection.js';
import {assertPlanPreflight} from './plan-preflight.js';
import {failureDiagnosis} from '../orchestration/failure-diagnosis.js';
import {createHash} from 'node:crypto';

export type EvidenceKind = 'behavior' | 'artifact' | 'semantic';
export type Requirement = {id:string; text:string; sourceQuote:string; evidenceKind:EvidenceKind};
export type AcceptanceContract = {version:number; requestDigest:string; digest:string; requirements:Requirement[]};

// Runtime export for module loading (type-only export gets removed by tsc)
export const AcceptanceContract: any = undefined;

const kinds = ['behavior', 'artifact', 'semantic'];
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const record = (value:any):value is Record<string,any> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value:any):value is string => typeof value === 'string' && value.trim().length > 0;
const ids = (value:any):value is string[] => Array.isArray(value) && value.length > 0 && value.every(text) && new Set(value).size === value.length;
export const acceptanceEntryPoints='Exercise requested behavior through the public entry point used by its user. Documentation can identify that entry point. Exercise a test suite, tool or documented workflow as a deliverable when the original request requires it, including preservation of an existing interface. Candidate-authored development checks and their dependencies are optional investigation aids. Use one when needed to obtain an independent observation of a requested outcome. The CLI retains the sealed plan and evidence for replay.';

export const requirementSchema = {
 type:'object', additionalProperties:false, required:['id','text','sourceQuote','evidenceKind'],
 properties:{id:{type:'string'},text:{type:'string'},sourceQuote:{type:'string'},evidenceKind:{type:'string',enum:kinds}}
};

function requirements(value:unknown, original:string):Requirement[] {
 if (!Array.isArray(value) || !value.length) throw Error('Acceptance requirements must be a nonempty array');
 const seen = new Set<string>();
 return value.map(r => {
  if (record(r) && r.id === 'original') throw Error('Reserved synthetic requirement ID original: omit this placeholder and register specific requirements with new IDs');
  if (record(r) && text(r.sourceQuote) && !original.includes(r.sourceQuote)) {
   throw Error('Unmatched sourceQuote for requirement '+String(r.id)+': '+JSON.stringify(r.sourceQuote)+'. Copy a contiguous exact substring of the original request; do not paraphrase or repeat words omitted from a list.');
  }
  if (!record(r) || !text(r.id) || r.id === 'original' || seen.has(r.id) ||
      !text(r.text) || !text(r.sourceQuote) || !original.includes(r.sourceQuote) || !kinds.includes(r.evidenceKind)) {
   throw Error('Invalid, duplicate or unsourced acceptance requirement');
  }
  seen.add(r.id);
  return {id:r.id, text:r.text, sourceQuote:r.sourceQuote, evidenceKind:r.evidenceKind};
 });
}

export function validateContract(value:unknown, original:string):asserts value is AcceptanceContract {
 if (!record(value) || !Number.isSafeInteger(value.version) || value.version < 1 || value.requestDigest !== digest(original)) {
  throw Error('Missing or stale acceptance contract; register requirements and verify again');
 }
 const normalized = requirements(value.requirements, original);
 if (value.digest !== digest({version:value.version, requestDigest:value.requestDigest, requirements:normalized})) {
  throw Error('Acceptance contract digest mismatch');
 }
}

/** Append-only within a run: omitted IDs remain required; redefining one never erases its failed checks. */
export function mergeContract(previous:AcceptanceContract|undefined, updates:unknown, original:string):AcceptanceContract {
 const proposed = requirements(updates, original);
 if (previous) validateContract(previous, original);
 const merged = new Map((previous?.requirements ?? []).map(r => [r.id, r]));
 for (const r of proposed) {
  const existing = merged.get(r.id);
  if (existing && JSON.stringify(existing) !== JSON.stringify(r)) {
   throw Error('Cannot rewrite or downgrade registered requirement: '+r.id+'; preserve it and add only genuinely missing original scope');
  }
  merged.set(r.id, r);
 }
 if (previous && merged.size === previous.requirements.length) return previous;
 const body = {version:(previous?.version ?? 0)+1, requestDigest:digest(original), requirements:[...merged.values()]};
 return {...body, digest:digest(body)};
}

export function acceptancePlanSchema(base:any) {
 const schema = structuredClone(base);
 schema.required.push('contractDigest');
 schema.properties.contractDigest = {type:'string'};
 const check = schema.properties.checks.items;
 check.properties.sourceRefs={type:'array',minItems:1,uniqueItems:true,items:{type:'string',minLength:1}};
 check.required.push('requirementIds','evidenceKind','assertion');
 Object.assign(check.properties, {
  requirementIds:{type:'array',items:{type:'string'}}, evidenceKind:{type:'string',enum:kinds},
  assertion:{type:'object',additionalProperties:false,required:['subject','exercise','expected'],properties:{subject:{type:'string'},exercise:{type:'string'},expected:{type:'string'}}}
 });
 return schema;
}

/** Constrain known identities during generation; execution still uses validatePlan. */
export function bindPlanSchema(base:any, contract:AcceptanceContract) {
 const schema=structuredClone(base),check=schema.properties.checks.items;
 schema.properties.contractDigest={type:'string',enum:[contract.digest]};
 schema.properties.checks.items={anyOf:kinds.flatMap(kind=>{
  const allowed=contract.requirements.filter(r=>r.evidenceKind===kind).map(r=>r.id);
  if(!allowed.length)return [];
  const variant=structuredClone(check);
  variant.properties.evidenceKind={type:'string',enum:[kind]};
  variant.properties.requirementIds={type:'array',items:{type:'string',enum:allowed}};
  variant.properties.sourceQuote={type:'string',description:'Copy one contiguous exact substring of the original request. Never concatenate nonadjacent clauses. For a grouped check a single relevant registered quote suffices; requirementIds bind all covered requirements. Valid registered examples: '+JSON.stringify(contract.requirements.filter(r=>r.evidenceKind===kind).map(r=>r.sourceQuote))};
  // Describe the same service requirement that validatePlan enforces on submitted plans.
  variant.properties.method={type:'string',enum:[kind==='semantic'?'semantic':'command']};
  if(kind!=='behavior')return [variant];
  const managed=structuredClone(variant);
  managed.properties.method.enum=['http','browser'];
  managed.properties.service=check.properties.service?.anyOf?.find((alternative:any)=>alternative.type==='object') ?? {type:'object'};
  managed.properties.steps={...check.properties.steps,type:'array',minItems:1};
  const fileService=check.properties.service?.anyOf?.find((alternative:any)=>alternative.properties?.file);
  if(!fileService)return [variant,managed];
  const offline=structuredClone(managed);
  offline.properties.method.enum=['browser'];
  offline.properties.service=fileService;
  return [variant,managed,offline];
 })};
 return schema;
}

/** Reviewers choose verdicts and cite evidence, not immutable requirement metadata. */
export function coverageCheckBindings(contract:AcceptanceContract,plan:any):Record<string,string[]> {
 return Object.fromEntries(contract.requirements.map(requirement=>{
  const allowed=plan.checks.filter((check:any)=>check.required===true&&check.evidenceKind===requirement.evidenceKind&&check.requirementIds.includes(requirement.id)).map((check:any)=>check.id);
  if(!allowed.length)throw Error('No sealed required check for coverage requirement: '+requirement.id);
  return [requirement.id,allowed];
 }));
}
const unsupportedLiteral=(value:string)=>/["\u0000-\u001f]/.test(value);
export function citationField(choices:string[]){
 if(choices.some(unsupportedLiteral))
  return {type:'string',description:'Copy an exact quotation from the original evidence. Choices: '+JSON.stringify(choices)};
 return {type:'string',enum:choices};
}

function coverageQuoteRef(requirement:Requirement){
 return 'quote-'+digest([requirement.id,requirement.sourceQuote]);
}

/** Expand only the reference bound to this exact requirement. Historical verbatim receipts still work. */
export function resolveCoverageQuotes(review:any,contract?:AcceptanceContract){
 if(!contract||!Array.isArray(review?.requirements))return review;
 return {...review,requirements:review.requirements.map((row:any)=>{
  const requirement=contract.requirements.find(r=>r.id===row?.requirementId);
  return requirement&&unsupportedLiteral(requirement.sourceQuote)&&row.sourceQuote===coverageQuoteRef(requirement)
   ?{...row,sourceQuote:requirement.sourceQuote}:row;
 })};
}

export function bindCoverageSchema(base:any, contract:AcceptanceContract, plan?:any) {
 const schema=structuredClone(base),row=schema.properties.requirements.items;
 const bindings=plan?coverageCheckBindings(contract,plan):undefined;
 schema.properties.requirements.items={anyOf:contract.requirements.map(requirement=>{
  const variant=structuredClone(row);
  variant.properties.requirementId=citationField([requirement.id]);
  variant.properties.sourceQuote=unsupportedLiteral(requirement.sourceQuote)
   ?{type:'string',enum:[coverageQuoteRef(requirement)],description:'Reference to the exact registered quotation '+JSON.stringify(requirement.sourceQuote)}
   :citationField([requirement.sourceQuote]);
  variant.properties.method={type:'string',enum:[requirement.evidenceKind==='semantic'?'semantic':'machine']};
  if(bindings)variant.properties.checkIds={type:'array',items:citationField(bindings[requirement.id])};
  return variant;
 })};
 return schema;
}

/** Offer quote examples without excluding other valid contiguous original substrings. */
export function bindDecisionSchema(base:any, original:string, previousQuotes:string[]=[]) {
 const schema=structuredClone(base);
 const quotes=[...new Set([original,...previousQuotes,
  ...original.split(/[\n,;。；，]/u).map(part=>part.trim()).filter(Boolean).slice(0,64),
  ...original.match(/[^\s,;。；，]+/gu)??[],
 ].filter(quote=>quote.length>0&&original.includes(quote)))];
 const retained=new Set([original,...previousQuotes.filter(quote=>original.includes(quote))]);
 const anchors=[...new Set([...retained,...quotes.filter(quote=>!retained.has(quote)).slice(0,128)])];
 const taskView=schema.properties.taskView.anyOf.find((branch:any)=>branch.type==='object');
 taskView.properties.requirements.items.properties.sourceQuote={type:'string',description:'Copy any contiguous exact substring of originalRequest verbatim, without paraphrasing or repeating omitted words from a list. The entire originalRequest is always a valid fallback. Preserve already registered quotes. These are examples, not a restriction: '+JSON.stringify(anchors)};
 return schema;
}

/** Resolve an explicit diagnostic scope against the original, immutable contract. */
export function diagnosticScope(contract:AcceptanceContract,original:string,value:unknown):string[]|undefined {
 validateContract(contract,original);
 const ids='Diagnostic scope requires unique registered requirement IDs';
 return registeredRequirementSubset(value,contract.requirements.map(r=>r.id),{
  array:ids,ids,subset:'Diagnostic scope must be a proper subset of registered requirement IDs'
 });
}

/** These labels constrain admissible evidence, not the truth of arbitrary generated test code. */
export function validatePlan(plan:any, contract:AcceptanceContract, original:string,partial=false):string {
 validateContract(contract, original);
 if (!record(plan))throw Error('Verification plan must be an object');
 if (!partial && plan.purpose==='DIAGNOSTIC')throw Error('Diagnostic plan cannot certify the full contract');
 if (plan.contractDigest !== contract.digest)throw Error('Verification plan is bound to another acceptance contract: expected contractDigest '+contract.digest+', received '+JSON.stringify(plan.contractDigest));
 if (!Array.isArray(plan.checks) || !plan.checks.length || plan.checks.length > 256)throw Error('Verification plan must contain between 1 and 256 checks');
 const known = new Map(contract.requirements.map(r => [r.id,r]));
 const covered = new Set<string>(), checks = new Set<string>();
 for (const c of plan.checks) {
  if(record(c)&&text(c.sourceQuote)&&!original.includes(c.sourceQuote))
   throw Error('Unmatched check sourceQuote: '+String(c.id)+'; received '+JSON.stringify(c.sourceQuote)+'. Quote one contiguous exact substring of the original request; do not concatenate fragments across omitted clauses. A grouped check may quote one relevant original clause; requirementIds carry its full coverage.');
  if(!record(c))throw Error('Invalid verification evidence specification: check must be an object');
  const invalid=Object.entries({
   'id (nonempty and unique)':text(c.id)&&!checks.has(c.id),
   'requirementIds (nonempty unique registered IDs)':ids(c.requirementIds),
   'evidenceKind':kinds.includes(c.evidenceKind),'required (boolean)':typeof c.required==='boolean',
   'method':['command','http','browser','semantic'].includes(c.method),
   'sourceRefs (nonempty unique source path strings)':ids(c.sourceRefs),
   'sourceQuote (exact original substring)':text(c.sourceQuote)&&original.includes(c.sourceQuote),
   'timeoutMs (positive finite number)':Number.isFinite(c.timeoutMs)&&c.timeoutMs>0,
   'assertion (nonempty subject/exercise/expected)':record(c.assertion)&&text(c.assertion.subject)&&text(c.assertion.exercise)&&text(c.assertion.expected),
  }).filter(([,valid])=>!valid).map(([field])=>field);
  if(invalid.length)throw Error('Invalid verification evidence specification: '+String(c.id)+'; repair fields: '+invalid.join(', ')+'. Preserve all original business assertions.');
  if (c.phase !== undefined && (c.phase !== 'preparation' || c.method !== 'command'))
   throw Error('Only command checks can declare phase preparation: '+c.id);
  if (c.dependsOn !== undefined && (!Array.isArray(c.dependsOn) ||
      (c.dependsOn.length > 0 && !ids(c.dependsOn)) || c.dependsOn.some((id:string)=>!checks.has(id))))
   throw Error('Check prerequisites must be unique IDs of earlier checks in the same plan group: '+c.id);
  checks.add(c.id);
  if ((c.evidenceKind === 'semantic') !== (c.method === 'semantic')) throw Error('Evidence kind/method mismatch: '+c.id);
  if (c.evidenceKind === 'artifact' && c.method !== 'command') throw Error('Artifact evidence requires an actual command: '+c.id);
  if (c.method === 'command' && (!Array.isArray(c.argv) || !c.argv.length || c.argv.some((a:any)=>typeof a !== 'string') ||
      !Number.isInteger(c.expectedExit) || typeof c.expectedStdout !== 'string')) throw Error('Invalid command assertion: '+c.id);
  if ((c.method === 'http' || c.method === 'browser') && (!record(c.service) || !Array.isArray(c.steps) || !c.steps.length)) {
   throw Error('Web evidence needs actual service interactions: '+c.id+'. '+(!record(c.service)?'Provide service={argv,readyPath,readyStatus,timeoutMs} to launch the managed service. ':'')+(!Array.isArray(c.steps)||!c.steps.length?'Provide nonempty executable steps.':''));
  }
  if(record(c.service)&&Object.hasOwn(c.service,'file')&&(c.method!=='browser'||!text(c.service.file)||Object.keys(c.service).length!==1))
   throw Error('Offline file checks require a browser and a single candidate-relative entry file');
  for (const id of c.requirementIds) {
   const r = known.get(id);
   if (!r || r.evidenceKind !== c.evidenceKind) throw Error('Evidence does not satisfy registered requirement: '+id+'; expected '+(r?.evidenceKind??'a registered ID')+', received '+c.evidenceKind+' in check '+c.id);
   if (c.required) covered.add(id);
  }
 }
 for (const r of contract.requirements) if (!partial && !covered.has(r.id)) throw Error('Required acceptance evidence missing: '+r.id);
 assertPlanPreflight(plan);
 return digest({contractDigest:plan.contractDigest,coverage:plan.coverage,checks:plan.checks});
}

/** A group must cover every assigned ID and may not claim an unassigned one. */
export function validateAssignedPlan(plan:any,contract:AcceptanceContract,original:string,assigned:string[]) {
 const planDigest=validatePlan(plan,contract,original,true);
 const selected=new Set(assigned),covered=new Set<string>();
 for(const check of plan.checks)for(const id of check.requirementIds){
  if(!selected.has(id))throw Error('Check outside current planning group: '+id);
  if(check.required)covered.add(id);
 }
 for(const id of selected)if(!covered.has(id))throw Error('Planning group missing requirement: '+id);
 return planDigest;
}

export type DiagnosticIdentity={purpose:'DIAGNOSTIC';diagnosticId:string};

/** Bind after execution; stdout and model prose cannot populate these runtime-owned fields. */
export function bindObservation(observation:any, check:any, contract:AcceptanceContract, planDigest:string, candidateId:string, identity:string|DiagnosticIdentity) {
 const {verificationId:_formal,diagnosticId:_diagnostic,purpose:_purpose,...raw}=observation;
 return {...raw, diagnosis:failureDiagnosis(observation), check:check.id, required:check.required, method:check.method,
  requirementIds:[...check.requirementIds], evidenceKind:check.evidenceKind, assertion:structuredClone(check.assertion),
  contractDigest:contract.digest, planDigest, candidateId,attemptId:typeof identity==='string'?identity:identity.diagnosticId,...(typeof identity==='string'?{verificationId:identity}:{purpose:identity.purpose,diagnosticId:identity.diagnosticId})};
}

export function contractCoverage(input:{contract:AcceptanceContract;plan:any;original:string;review:any;report:any}):string[] {
 const {contract,plan,original,review,report} = input;
 const rejects:string[] = [];
 let planDigest:string;
 try { planDigest = validatePlan(plan, contract, original); }
 catch (error) { return [String(error)]; }
 if (!record(report) || report.purpose==='DIAGNOSTIC' || !text(report.candidateId) || !text(report.verificationId) || report.contractDigest !== contract.digest || report.planDigest !== planDigest) {
  return ['Verification report is not bound to the current acceptance contract and plan'];
 }
 if (!record(review) || !Array.isArray(review.requirements) || !Array.isArray(report.observations)) return ['Malformed acceptance coverage'];
 const observations = new Map<string,any>();
 // Platform observations have a separate namespace and cannot certify product behavior.
 for (const o of report.observations) {
  if (!record(o)) { rejects.push('Malformed observation'); continue; }
  if (o.method === 'platform') continue;
  if (observations.has(o.check)) rejects.push('Duplicate observation: '+String(o.check));
  observations.set(o.check, o);
 }
 const checks = new Map<string,any>(plan.checks.map((c:any) => [c.id,c]));
 for (const c of plan.checks) {
  const o = observations.get(c.id);
  if (!o || o.candidateId !== report.candidateId || o.verificationId !== report.verificationId ||
      o.contractDigest !== contract.digest || o.planDigest !== planDigest || o.method !== c.method ||
      o.evidenceKind !== c.evidenceKind || o.required !== c.required || JSON.stringify(o.requirementIds) !== JSON.stringify(c.requirementIds) ||
      JSON.stringify(o.assertion) !== JSON.stringify(c.assertion)) rejects.push('Unbound or changed observation: '+c.id);
  if (c.required && o?.status !== 'PASS') rejects.push('Required check did not pass: '+c.id);
 }
 const known = new Map(contract.requirements.map(r=>[r.id,r]));
 const rows = new Map<string,any>();
 for (const row of review.requirements) {
  if (!record(row) || !known.has(row.requirementId) || rows.has(row.requirementId)) { rejects.push('Unknown or duplicate coverage requirement'); continue; }
  rows.set(row.requirementId,row);
 }
 for (const r of contract.requirements) {
  const row = rows.get(r.id);
  if (!row) { rejects.push('Missing registered requirement: '+r.id); continue; }
  if (row.sourceQuote !== r.sourceQuote || row.method !== (r.evidenceKind === 'semantic' ? 'semantic' : 'machine') || row.verdict !== 'PASS') {
   rejects.push('Requirement identity, evidence floor or verdict changed: '+r.id);
  }
  if (!ids(row.checkIds) || row.checkIds.some((id:string)=>{
   const c = checks.get(id), o = observations.get(id);
   return !c || c.required !== true || !c.requirementIds.includes(r.id) || c.evidenceKind !== r.evidenceKind || o?.status !== 'PASS';
  })) rejects.push('Missing actual requirement-bound passing checks: '+r.id);
 }
 return rejects;
}
