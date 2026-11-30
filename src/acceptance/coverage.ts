import type {CoverageRecord} from '../state/run-state.js';
import {checkConflictReceipt,reviewInputFailure,reviewInputsRead,type ConflictReceipt} from './coverage-recovery.js';
import {contractCoverage,validateContract,type AcceptanceContract} from './acceptance.js';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import type {ReusablePlan} from './plan-reuse.js';
import {isDeepStrictEqual} from 'node:util';
import {fromJSONSchema} from 'zod';
import {observedSuccessMarker} from './success-marker.js';
export function coverageIdentity(verification:any) {
 return {candidateId:verification.candidateId,verificationId:verification.verificationId,
  contractDigest:verification.contractDigest,planDigest:verification.planDigest};
}

/** The alternate transport returns the same review object. Enforce the full original schema locally. */
export function validateCoverageReply(schema:Parameters<typeof fromJSONSchema>[0],raw:string){
 const result=fromJSONSchema(schema).safeParse(JSON.parse(raw));
 if(!result.success){
  const issue=result.error.issues[0];
  throw Error('Coverage reply violates the original schema at '+JSON.stringify(issue.path)+': '+issue.message);
 }
}

/** Read archived contracts from the run's own content-addressed registry. */
export async function priorCoverageContracts(root:string,current:AcceptanceContract,reports:any[],original:string){
 const ancestors=new Map<string,AcceptanceContract>();
 const digests=new Set(reports.filter(r=>r.observations?.some((o:any)=>o.status==='FAIL'&&o.required===true)).map(r=>r.contractDigest));
 for(const digest of digests){
  if(digest===current.digest||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))continue;
  let previous;
  try{previous=JSON.parse(await fs.readFile(path.join(root,'acceptance',digest+'.json'),'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
  validateContract(previous,original);
  if(previous.digest===digest&&previous.version<current.version&&previous.requirements.length<current.requirements.length&&
     previous.requirements.every((row,i)=>isDeepStrictEqual(row,current.requirements[i])))ancestors.set(digest,previous);
 }
 return ancestors;
}
/** Coverage feedback is current only for the exact passing verification it reviewed. */
export function currentCoverageReview(state:any):CoverageRecord|null {
 const v=state.verification,review=state.lastCoverageReview;
 if(!v||v.status!=='PASS'||!review||!v.verificationId||!v.planDigest||
    v.verificationId!==state.verificationId||v.candidateId!==state.candidateId||
    v.contractDigest!==state.acceptanceContract?.digest)return null;
 return Object.entries(coverageIdentity(v)).every(([key,value])=>review[key]===value)?review:null;
}
/** Only a review bound to the same candidate, contract and execution environment can rule out a plan. */
export async function rejectedCoveragePlans(root:string,state:{candidateId:string;planEnvironment:string;acceptanceContract:AcceptanceContract;planRecords:ReusablePlan[]}) {
 const rejected=new Map<string,string[]>();
 for(const record of state.planRecords) {
  if(record.candidateId!==state.candidateId || record.contractDigest!==state.acceptanceContract.digest || record.environment!==state.planEnvironment)continue;
  const file=path.join(root,'verifications',record.verificationId,'coverage.json');
  let saved;
  try {saved=JSON.parse(await fs.readFile(file,'utf8'));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
  if(!Object.entries(coverageIdentity(record)).every(([key,value])=>saved[key]===value) || saved.accepted!==false)continue;
  if(saved.recovery && saved.recovery.kind!=='collect-evidence')continue;
  const missing:string[]=(saved.review?.unverified??[]).filter((item:any)=>item.required===true).map((item:any)=>item.text);
  for(const row of saved.review?.requirements??[])if(row.verdict==='FAIL'||row.verdict==='INCONCLUSIVE')missing.push(row.limitation||row.text);
  for(const reason of saved.recovery?.reasons??[])if(typeof reason==='string'&&!missing.includes(reason))missing.push(reason);
  if(missing.length)rejected.set(record.planDigest,missing);
 }
 return rejected;
}
export const evidenceKey=(value:string)=>typeof value==='string'&&value.startsWith('project/')?value.slice(8):value;
export const coverageSchema={type:'object',additionalProperties:false,required:['readReceipt','unreadInputs','complete','requirements','unverified','conflicts','corrections'],properties:{readReceipt:{type:'string'},unreadInputs:{type:'array',items:{type:'string'}},complete:{type:'boolean'},unverified:{type:'array',items:{type:'object',additionalProperties:false,required:['text','sourceQuote','required'],properties:{text:{type:'string'},sourceQuote:{type:'string'},required:{type:'boolean'}}}},conflicts:{type:'array',items:{type:'string'}},requirements:{type:'array',items:{type:'object',additionalProperties:false,required:['requirementId','text','sourceQuote','method','checkIds','evidencePaths','verdict','limitation'],properties:{requirementId:{type:'string'},text:{type:'string'},sourceQuote:{type:'string'},method:{type:'string',enum:['machine','semantic']},checkIds:{type:'array',items:{type:'string'}},evidencePaths:{type:'array',items:{type:'string'}},verdict:{type:'string',enum:['PASS','FAIL','INCONCLUSIVE']},limitation:{type:'string'}}}},corrections:{type:'array',items:{type:'object',additionalProperties:false,required:['verificationId','checkId','reason','sourceQuote','failureExcerpt','replacementCheckIds'],properties:{failureExcerpt:{type:'string'},replacementCheckIds:{type:'array',items:{type:'string'}},verificationId:{type:'string'},checkId:{type:'string'},reason:{type:'string'},sourceQuote:{type:'string'}}}}}};
export function evidenceExists(files:Record<string,string>,reference:string,roots:string[]=[]){if(typeof reference!=='string')return false;let p=reference.replace(/:\d+(?:-\d+)?$/,'');for(const root of roots)if(p.startsWith(root+'/')){p=p.slice(root.length+1);break;}p=evidenceKey(p);return Boolean(files[p]||files['delivery/'+p]);}
export function observedEvidenceExists(files:Record<string,string>,reference:string,observations:any[],roots:string[]=[],knownRawRefs:string[]=[]){if(typeof reference!=='string')return false;const clean=reference.replace(/:\d+(?:-\d+)?$/,'');const actualRefs=[...knownRawRefs,...observations.flatMap(o=>[o.rawRef,o.stdoutFile,o.stderrFile].filter((v:any)=>typeof v==='string'))];return evidenceExists(files,reference,roots)||reference.startsWith('observation:')&&observations.some(o=>o.check===reference.slice(12))||actualRefs.some(ref=>clean===ref||roots.some(root=>path.resolve(root,clean)===ref));}
export function verifiedSuccessMarkerCorrections(plan:any,report:any,priorReports:any[]):{verificationId:string;checkId:string;previousExpected:string;newExpected:string}[] {
 const reuse=report.planReuse;
 if(reuse?.mode!=='success-marker-retry'||!Array.isArray(reuse.markerCorrections))return [];
 const previous=priorReports.find(p=>p.verificationId===reuse.verificationId&&
  p.candidateId===report.candidateId&&p.contractDigest===report.contractDigest&&p.planDigest===reuse.planDigest);
 if(!previous)return [];
 return reuse.markerCorrections.flatMap((change:any)=>{
  const old=previous.observations?.find((o:any)=>o.check===change.checkId);
  const now=report.observations?.find((o:any)=>o.check===change.checkId);
  const check=plan.checks.find((c:any)=>c.id===change.checkId);
  const marker=observedSuccessMarker(old);
  if(!marker||marker!==change.newExpected||old.expected.stdoutIncludes!==change.previousExpected||
     now?.status!=='PASS'||now.method!=='command'||now.expected?.exit!==0||now.exit?.code!==0||
     now.confirmed!==true||now.closed!==true||now.groupActive!==false||now.timedOut!==false||
     now.expected.stdoutIncludes!==marker||!now.stdout?.includes(marker)||
     check?.method!=='command'||check.expectedExit!==0||check.expectedStdout!==marker||
     !isDeepStrictEqual(old.argv,now.argv)||!isDeepStrictEqual(now.argv,check.argv)||
     !isDeepStrictEqual(old.assertion,now.assertion)||!isDeepStrictEqual(old.requirementIds,now.requirementIds)||
     old.required!==now.required||old.evidenceKind!==now.evidenceKind||
     !Object.entries(coverageIdentity(previous)).every(([key,value])=>old[key]===value))return [];
  return [{verificationId:previous.verificationId,checkId:change.checkId,previousExpected:change.previousExpected,newExpected:marker}];
 });
}
function priorReportsInExecutionEnvironment(report:any,priorReports:any[],environment:string,planRecords?:ReusablePlan[]){
 // On resume the reviewer runtime may have changed. Compare the execution environments of the two sealed reports.
 const recordFor=(r:any)=>planRecords?.find(record=>Object.entries(coverageIdentity(r)).every(([key,value])=>record[key as keyof ReusablePlan]===value));
 const executionEnvironment=recordFor(report)?.environment??environment;
 return planRecords?priorReports.filter(prior=>recordFor(prior)?.environment===executionEnvironment):priorReports;
}

/** An independent review cannot reconcile these failures under the current delivery rules. */
export function coverageEnvironmentConflicts(plan:any,report:any,priorReports:any[],environment:string,planRecords:ReusablePlan[]){
 const eligible=new Set(priorReportsInExecutionEnvironment(report,priorReports,environment,planRecords));
 const markers=verifiedSuccessMarkerCorrections(plan,report,priorReports);
 return priorReports.filter(prior=>!eligible.has(prior)).flatMap(prior=>(prior.observations??[])
  .filter((o:any)=>o.status==='FAIL'&&o.required!==false&&
   !markers.some(marker=>marker.verificationId===prior.verificationId&&marker.checkId===o.check))
  .map((o:any)=>({verificationId:prior.verificationId,checkId:o.check})));
}

export function coverageGate(input:{contract:AcceptanceContract;plan:any;review:any;original:string;report:any;files:Record<string,string>;priorReports:any[];ancestors?:ReadonlyMap<string,AcceptanceContract>;evidenceRoots?:string[];knownRawRefs?:string[];environment?:string;reviewRef?:string;priorReceipts?:ConflictReceipt[];planRecords?:ReusablePlan[];expectedReadReceipt?:string}){
 const {review,original,report,files,priorReports}=input;
 if(input.expectedReadReceipt!==undefined ? !reviewInputsRead(review,input.expectedReadReceipt) : review?.unreadInputs?.length)
  return {accepted:false,rejects:[reviewInputFailure],receipts:undefined};
 const rejects=contractCoverage(input);
 if(rejects.length)return {accepted:false,rejects,receipts:undefined};
 if(review?.complete!==true||!Array.isArray(review.requirements)||!review.requirements.length||!Array.isArray(review.unverified)||review.unverified.some((u:any)=>typeof u==='string'||u.required!==false)||!Array.isArray(review.conflicts)||review.conflicts.length)rejects.push('Incomplete original-requirement coverage');
 const observed=new Map<string,any>((report.observations??[]).map((o:any)=>[o.check,o]));
 for(const r of review.requirements??[]){
  if(!r.sourceQuote||!original.includes(r.sourceQuote))rejects.push('Requirement lacks an exact source quote');
  if(r.verdict!=='PASS')rejects.push('Unresolved requirement: '+r.text);
  if(r.method==='machine'&&(!r.checkIds?.length||r.checkIds.some((id:string)=>observed.get(id)?.status!=='PASS'||observed.get(id)?.method==='semantic')))rejects.push('Missing actual passing observation: '+r.text);
  if(r.method==='semantic'&&(!r.evidencePaths?.length||r.evidencePaths.some((p:string)=>!observedEvidenceExists(files,p,report.observations??[],input.evidenceRoots,input.knownRawRefs))))rejects.push('Semantic review lacks candidate evidence: '+r.text+'; cited='+JSON.stringify(r.evidencePaths)+'; use candidate-relative paths such as '+Object.keys(files).slice(0,8).join(', '));
 }
 const verifiedMarkerCorrections=verifiedSuccessMarkerCorrections(input.plan,report,priorReports);
 const correctedMarker=(id:string,check:string)=>verifiedMarkerCorrections.some((c:any)=>c.verificationId===id&&c.checkId===check);
 const corrections=review.corrections??[];if(new Set(corrections.filter((c:any)=>!correctedMarker(c.verificationId,c.checkId)).map((c:any)=>c.verificationId)).size>1)rejects.push('At most one local prior-plan correction is allowed');
 const receipts:ConflictReceipt[]=[];
 const environment=input.environment??'';
 const eligiblePriorReports=priorReportsInExecutionEnvironment(report,priorReports,environment,input.planRecords);
 const retain=(receipt:ConflictReceipt)=>{
  if(!receipts.some(r=>r.verificationId===receipt.verificationId&&r.checkId===receipt.checkId))receipts.push(receipt);
 };
 for(const saved of input.priorReceipts??[]){
  if(!environment||saved.environment!==environment||!isDeepStrictEqual(saved.current,coverageIdentity(report)))continue;
  const bound=checkConflictReceipt(saved,report,eligiblePriorReports,input.contract,environment,saved.reviewRef,input.ancestors);
  if(typeof bound!=='string'&&bound.oldPlanDigest===saved.oldPlanDigest&&bound.oldContractDigest===saved.oldContractDigest)retain(bound);
 }
 const newReceipts:ConflictReceipt[]=[];
 for(const c of corrections){
  if(correctedMarker(c.verificationId,c.checkId))continue;
  const bound=checkConflictReceipt(c,report,priorReports,input.contract,environment,input.reviewRef??'',input.ancestors);
  const target=c.verificationId+'/'+c.checkId;
  if(typeof bound==='string')rejects.push('Invalid correction reference or replacement evidence: '+target+'. '+bound);
  else if(!eligiblePriorReports.some(prior=>prior.verificationId===bound.verificationId&&
      prior.candidateId===report.candidateId&&prior.planDigest===bound.oldPlanDigest))
   rejects.push('Invalid correction reference or replacement evidence: '+target+'. The historical and current executions do not have matching recorded verification environments.');
  else newReceipts.push(bound);
 }
 if(!rejects.length&&report.status==='PASS')newReceipts.forEach(retain);
 for(const previous of priorReports){for(const o of previous.observations??[]){if(o.status==='FAIL'&&o.required!==false&&!correctedMarker(previous.verificationId,o.check)&&!receipts.some(c=>c.verificationId===previous.verificationId&&c.checkId===o.check))rejects.push('Unresolved conflicting observation: '+previous.verificationId+'/'+o.check);}}
 if(report.status!=='PASS')rejects.push('Current verification did not pass');
 return {accepted:rejects.length===0,rejects,receipts,...(verifiedMarkerCorrections.length?{verifiedMarkerCorrections}:{})};
}
export function finalizationBinding(state:any,decision:any,currentFiles:Record<string,string>,storedFiles:Record<string,string>|null){
 const rejects:string[]=[];const v=state.verification;
 try{validateContract(state.acceptanceContract,state.originalRequest);}catch(error){rejects.push(String(error));}
 if(!state.acceptanceContract||v?.contractDigest!==state.acceptanceContract.digest||!v?.planDigest)rejects.push('Verification lacks current acceptance binding; verify again');
 if(!state.stopConfirmed)rejects.push('Writer stop is unconfirmed');
 if(!state.candidateId||decision.candidateId!==state.candidateId)rejects.push('Wrong candidate');
 if(!state.verificationId||decision.verificationId!==state.verificationId||v?.verificationId!==state.verificationId)rejects.push('Missing current verification');
 if(v?.status!=='PASS'||v?.candidateId!==state.candidateId)rejects.push('Passing observations are not bound to current candidate');
 if(!storedFiles||Object.keys(currentFiles).length!==Object.keys(storedFiles).length||Object.keys(currentFiles).some(f=>currentFiles[f]!==storedFiles[f]))rejects.push('Source changed since candidate capture');
 return {accepted:rejects.length===0,rejects};
}

// Repair citation bindings without discarding executed checks or changing the verdict.
export async function repairSemanticReferences(input:{review:any;files:Record<string,string>;observations:any[];roots:string[];knownRawRefs:string[];repair:(feedback:any)=>Promise<{evidencePaths:string[]}>}){
 const valid=(reference:string)=>observedEvidenceExists(input.files,reference,input.observations,input.roots,input.knownRawRefs);
 const original=structuredClone(input.review);const invalid=original.evidencePaths.filter((p:string)=>!valid(p));
 if(!invalid.length)return {review:original,invalidEvidencePaths:[],referenceCorrection:null};
 const proposed=await input.repair({originalReview:original,invalidEvidencePaths:invalid,allowedObservationRefs:input.observations.map(o=>'observation:'+o.check),candidateFiles:Object.keys(input.files),knownRawRefs:input.knownRawRefs});
 const paths=proposed.evidencePaths;
 const accepted=Array.isArray(paths)&&paths.length>0&&paths.every(p=>typeof p==='string'&&valid(p))&&original.evidencePaths.filter(valid).every((p:string)=>paths.includes(p));
 const review=accepted?{...original,evidencePaths:paths}:original;
 return {review,invalidEvidencePaths:review.evidencePaths.filter((p:string)=>!valid(p)),referenceCorrection:{originalReview:original,invalidEvidencePaths:invalid,proposed,accepted}};
}
