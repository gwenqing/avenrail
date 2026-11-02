import {contractCoverage,validateContract,type AcceptanceContract} from './acceptance.js';
import path from 'node:path';
export const evidenceKey=(value:string)=>typeof value==='string'&&value.startsWith('project/')?value.slice(8):value;
export const coverageSchema={type:'object',additionalProperties:false,required:['complete','requirements','unverified','conflicts','corrections'],properties:{complete:{type:'boolean'},unverified:{type:'array',items:{type:'object',additionalProperties:false,required:['text','sourceQuote','required'],properties:{text:{type:'string'},sourceQuote:{type:'string'},required:{type:'boolean'}}}},conflicts:{type:'array',items:{type:'string'}},requirements:{type:'array',items:{type:'object',additionalProperties:false,required:['requirementId','text','sourceQuote','method','checkIds','evidencePaths','verdict','limitation'],properties:{requirementId:{type:'string'},text:{type:'string'},sourceQuote:{type:'string'},method:{enum:['machine','semantic']},checkIds:{type:'array',items:{type:'string'}},evidencePaths:{type:'array',items:{type:'string'}},verdict:{enum:['PASS','FAIL','INCONCLUSIVE']},limitation:{type:'string'}}}},corrections:{type:'array',items:{type:'object',additionalProperties:false,required:['verificationId','checkId','reason','sourceQuote'],properties:{verificationId:{type:'string'},checkId:{type:'string'},reason:{type:'string'},sourceQuote:{type:'string'}}}}}};
export function evidenceExists(files:Record<string,string>,reference:string,roots:string[]=[]){if(typeof reference!=='string')return false;let p=reference.replace(/:\d+(?:-\d+)?$/,'');for(const root of roots)if(p.startsWith(root+'/')){p=p.slice(root.length+1);break;}p=evidenceKey(p);return Boolean(files[p]||files['delivery/'+p]);}
export function observedEvidenceExists(files:Record<string,string>,reference:string,observations:any[],roots:string[]=[],knownRawRefs:string[]=[]){if(typeof reference!=='string')return false;const clean=reference.replace(/:\d+(?:-\d+)?$/,'');const actualRefs=[...knownRawRefs,...observations.flatMap(o=>[o.rawRef,o.stdoutFile,o.stderrFile].filter((v:any)=>typeof v==='string'))];return evidenceExists(files,reference,roots)||reference.startsWith('observation:')&&observations.some(o=>o.check===reference.slice(12))||actualRefs.some(ref=>clean===ref||roots.some(root=>path.resolve(root,clean)===ref));}
export function coverageGate(input:{contract:AcceptanceContract;plan:any;review:any;original:string;report:any;files:Record<string,string>;priorReports:any[];evidenceRoots?:string[];knownRawRefs?:string[]}){
 const {review,original,report,files,priorReports}=input;const rejects=contractCoverage(input);
 if(rejects.length)return {accepted:false,rejects};
 if(review?.complete!==true||!Array.isArray(review.requirements)||!review.requirements.length||!Array.isArray(review.unverified)||review.unverified.some((u:any)=>typeof u==='string'||u.required!==false)||!Array.isArray(review.conflicts)||review.conflicts.length)rejects.push('Incomplete original-requirement coverage');
 const observed=new Map<string,any>((report.observations??[]).map((o:any)=>[o.check,o]));
 for(const r of review.requirements??[]){
  if(!r.sourceQuote||!original.includes(r.sourceQuote))rejects.push('Requirement lacks an exact source quote');
  if(r.verdict!=='PASS')rejects.push('Unresolved requirement: '+r.text);
  if(r.method==='machine'&&(!r.checkIds?.length||r.checkIds.some((id:string)=>observed.get(id)?.status!=='PASS'||observed.get(id)?.method==='semantic')))rejects.push('Missing actual passing observation: '+r.text);
  if(r.method==='semantic'&&(!r.evidencePaths?.length||r.evidencePaths.some((p:string)=>!observedEvidenceExists(files,p,report.observations??[],input.evidenceRoots,input.knownRawRefs))))rejects.push('Semantic review lacks candidate evidence: '+r.text+'; cited='+JSON.stringify(r.evidencePaths)+'; use candidate-relative paths such as '+Object.keys(files).slice(0,8).join(', '));
 }
 const corrections=review.corrections??[];if(new Set(corrections.map((c:any)=>c.verificationId)).size>1)rejects.push('At most one local prior-plan correction is allowed');
 for(const c of corrections){if(!c.reason||!c.sourceQuote||!original.includes(c.sourceQuote)||!priorReports.some(p=>p.verificationId===c.verificationId&&p.observations.some((o:any)=>o.check===c.checkId&&o.status!=='PASS')))rejects.push('Invalid correction reference');}
 for(const previous of priorReports){for(const o of previous.observations??[]){if(o.status==='FAIL'&&o.required!==false&&!corrections.some((c:any)=>c.verificationId===previous.verificationId&&c.checkId===o.check))rejects.push('Unresolved conflicting observation: '+previous.verificationId+'/'+o.check);}}
 if(report.status!=='PASS')rejects.push('Current verification did not pass');
 return {accepted:rejects.length===0,rejects};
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
