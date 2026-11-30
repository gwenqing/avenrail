import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {browserEvidenceId} from './browser-evidence.js';
import {readBoundedArtifact} from '../acceptance/plan-artifact.js';
import {validatePlan,validateAssignedPlan,type AcceptanceContract} from '../acceptance/acceptance.js';
import type {ReusablePlan} from '../acceptance/plan-reuse.js';

function digest(value:unknown){
 return createHash('sha256').update(JSON.stringify(value,(_key,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
}

function execution(check:any){
 if(check.method==='command')return [check.method,check.argv,check.expectedExit,check.expectedStdout,check.timeoutMs];
 return [check.method,check.service,check.timeoutMs];
}
type FailedPath={length:number;digest:string;verificationId:string; requirementIds?:string[]; numeric?:{prefix:string;expected:string}; browserWitness?:string};
/** Browser assertions on a fixed file replay in their own fresh browser. Other checks and
 * plan labels do not initialize it. Keep actual setup commands because they can change fixtures. */
function countWitness(check:any,setup:unknown[],length:number){
 const steps=check.steps?.slice(0,length),target=steps?.at(-1);
 if(check.method!=='browser'||!check.service?.file||target?.action!=='assertCount')return;
 const path=steps.slice(0,-1).map((s:any)=>{
  if(s.action==='captureText'||s.action==='capturePixels')return [s.action,s.selector,s.expected];
  return [s.action,s.selector,s.value,s.expected];
 });
 // A different wait on the failing assertion can establish a delayed transition.
 const window=Math.min(check.timeoutMs,target.timeoutMs??10000);
 return digest([setup,check.service,path,target.selector,window]);
}

function numericTarget(check:any,setup:unknown[],length:number){
 const step=check.steps?.[length-1];
 let context:unknown[],expected:string,value:unknown;
 if(check.method==='command'){
  context=[setup,check.method,check.argv,check.timeoutMs];
  expected=JSON.stringify([check.expectedExit,check.expectedStdout]);
  const stdout=check.expectedStdout;
  value=[check.expectedExit,typeof stdout==='string'&&/^-?\d+(?:\.\d+)?$/.test(stdout)?Number(stdout):stdout];
 }else{
  if(!step||typeof step.expected!=='string'||(check.method!=='http'&&!step.action.startsWith('assert')))return;
  try{value=JSON.parse(step.expected);}catch{return;}
  expected=step.expected;
  context=[signature(check,setup,length-1),step.action,step.selector,step.value,step.timeoutMs];
 }
 let numeric=false;
 const shape=JSON.stringify(value,(_key,item)=>{
  if(typeof item!=='number')return item;
  numeric=true;return '<numeric>';
 });
 if(numeric)return {prefix:digest([context,shape]),expected};
}

function signature(check:any,setup:unknown[],length:number,checks:any[]=[]){
 const sources=check.method==='command'?(check.argv??[]).map(browserEvidenceId).filter(Boolean).map((id:string)=>{
  const producer=checks.find(c=>c.method==='browser'&&c.id===id);
  return producer?[execution(producer),producer.steps]:id;
 }):[];
 return digest([setup,...(sources.length?[sources]:[]),execution(check),(check.steps??[]).slice(0,length).map((s:any)=>[s.action,s.selector,s.value,s.expected,s.timeoutMs??null])]);
}

function failedBrowserPrefix(check:any,observation:any){
 const observed=(observation.observations??[]).filter((s:any)=>s.action&&s.action!=='openFile');
 const index=observed.findIndex((s:any)=>s.status==='FAIL');
 const executed=check.steps.filter((s:any)=>s.action!=='restart');
 if(index>=0&&observed.slice(0,index+1).every((s:any,i:number)=>executed[i]&&['action','selector','value','expected'].every(k=>s[k]===executed[i][k])))
  return check.steps.indexOf(executed[index])+1;
}

type UnchangedOutcome={action:string;selector:string;expected:string;baseline:string;inputs:string[]};
const userInputs=new Set(['press','keyDown','keyUp','click','fill','select','check','uncheck','drag','draw','wheel','upload']);

function unchangedOutcome(trace:any[],failure:any):UnchangedOutcome|undefined{
 if(!failure||!['assertText','assertValue','assertCount'].includes(failure.action)||failure.actual==null)return;
 const before=trace.slice(0,trace.indexOf(failure));
 const baseline=before.slice().reverse().find((s:any)=>s.action===failure.action&&s.selector===failure.selector&&
  typeof s.expected==='string'&&s.expected!==failure.expected&&s.actual===failure.actual);
 if(!baseline)return;
 const between=before.slice(before.indexOf(baseline)+1);
 const inputs=between.filter(s=>userInputs.has(s.action));
 if(!inputs.length||between.some(s=>s.action?.startsWith('assert')||s.action==='captureText'||s.action==='capturePixels'||s.action==='setupFixture'))return;
 return {action:failure.action,selector:failure.selector,expected:failure.expected,baseline:baseline.expected,
  inputs:inputs.slice(0,8).map(s=>[s.action,s.selector,s.value].filter(Boolean).join(' '))};
}

export function repeatedUnobservedTransitions(current:DiagnosticFailurePath[],history:DiagnosticFailurePath[]){
 return current.filter(route=>route.outcome&&history.some(old=>old.verificationId!==route.verificationId&&old.entry===route.entry&&
  old.requirementIds.some(id=>route.requirementIds.includes(id))&&old.outcome?.action===route.outcome!.action&&
  old.outcome.selector===route.outcome!.selector&&old.outcome.expected===route.outcome!.expected&&old.outcome.baseline===route.outcome!.baseline));
}

export function requireIntermediateObservation(steps:{action:string;selector:string;expected:string}[],outcome:UnchangedOutcome){
 let input=false,observed=false;
 const priorAssertions=new Set<string>();
 for(const step of steps){
  if(['setupFixture','reload','goto','restart'].includes(step.action)){
   input=false;observed=false;priorAssertions.clear();
  }
  if(input&&step.action===outcome.action&&step.selector===outcome.selector&&step.expected===outcome.expected&&!observed)
   throw Error('CHECKER_PLAN_INVALID: Before repeating '+outcome.action+' '+outcome.selector+', assert an intermediate effect of the input, or end the probe at that earlier observation.');
  if(step.action.startsWith('assert')){
   const key=JSON.stringify([step.action,step.selector,step.expected]);
   if(!input)priorAssertions.add(key);
   else if(!priorAssertions.has(key)&&(step.selector!==outcome.selector||step.action!==outcome.action||step.expected!==outcome.baseline))observed=true;
  }
  if(userInputs.has(step.action))input=true;
 }
}

export type DiagnosticFailurePath=FailedPath & {outcome?:UnchangedOutcome;missingNamespace?:string;checkId?:string;timeoutMs:number;stepTimeouts:(number|undefined)[];probeDigest:string;entry:string;requirementIds:string[];reportRef:string};

/** The caller supplies a published, candidate/contract/environment-bound diagnostic receipt.
 * Only an aligned, actually failed input prefix from its sealed plan can constrain a retry. */
export async function diagnosticFailurePaths(file:string,report:any,contract:AcceptanceContract,original:string){
 const paths:DiagnosticFailurePath[]=[];
 const dir=path.dirname(file);
 if(report.status!=='FAIL'||report.unchanged!==true||report.reportRef!==file||report.planRef!==path.join(dir,'plan.json'))return paths;
 let plan;
 try{
  plan=JSON.parse(await readBoundedArtifact(dir,'plan.json',2*1024*1024));
  if(plan.purpose!=='DIAGNOSTIC'||plan.diagnosticId!==report.diagnosticId||plan.candidateId!==report.candidateId||
     plan.environment!==report.environment||plan.planDigest!==report.planDigest||plan.contractDigest!==contract.digest||
     validateAssignedPlan(plan,contract,original,report.requirementIds)!==report.planDigest)return paths;
 }catch{return paths;}
 return browserFailurePaths(file,plan,report,report.diagnosticId,'diagnosticId');
}

/** Use the published formal verification and its immutable plan in the current environment. */
export async function formalBrowserFailurePaths(root:string,state:any,id:string){
 if(!/^\d+-\d+$/.test(id)||id!==state.verificationId)return [];
 const record=state.planRecords?.find((r:ReusablePlan)=>r.verificationId===id&&r.environment===state.planEnvironment&&
  r.contractDigest===state.acceptanceContract?.digest&&r.candidateId===state.candidateId);
 if(!record)return [];
 const dir=path.join(await fs.realpath(root),'verifications',id);
 if(await fs.realpath(dir)!==dir)throw Error('Escaped formal verification directory');
 const file=path.join(dir,'report.json');
 const bytes=await readBoundedArtifact(dir,'plan.json',2*1024*1024);
 if(createHash('sha256').update(bytes).digest('hex')!==record.fileDigest)throw Error('Recorded plan changed after sealing: '+id);
 if(await fs.realpath(file)!==file)throw Error('Escaped formal verification report');
 const plan=JSON.parse(bytes),report=state.history?.findLast((h:any)=>h.result?.verificationId===id)?.result;
 if(!report)return [];
 if(report.verificationId!==id||report.purpose==='DIAGNOSTIC'||report.status!=='FAIL'||report.unchanged!==true||
  report.candidateId!==record.candidateId||report.contractDigest!==record.contractDigest||report.planDigest!==record.planDigest||
  plan.candidateId!==record.candidateId||plan.planDigest!==record.planDigest||
  validatePlan(plan,state.acceptanceContract,state.originalRequest)!==record.planDigest)return [];
 return browserFailurePaths(file,plan,report,id,'verificationId');
}

function browserFailurePaths(file:string,plan:any,report:any,id:string,idField:'verificationId'|'diagnosticId'){
 const paths:DiagnosticFailurePath[]=[];
 const setup:unknown[]=[];
 for(const check of plan.checks){
  if(check.method==='command')setup.push(execution(check));
  if(check.method!=='browser'||!check.required||typeof check.service?.file!=='string')continue;
  const o=report.observations.find((row:any)=>row.check===check.id&&row.method==='browser'&&row.status==='FAIL'&&
   (idField!=='diagnosticId'||row.purpose==='DIAGNOSTIC')&&row[idField]===id&&row.candidateId===report.candidateId&&
   row.contractDigest===report.contractDigest&&row.planDigest===report.planDigest&&row.failureKind==='ASSERTION_FAILED');
  const length=o&&failedBrowserPrefix(check,o);
  const failure=length&&o.observations.find((step:any)=>step.status==='FAIL');
  const missingNamespace=failure?.action==='setupFixture'&&/^Error: page\.evaluate: Error: Missing application fixture namespace(?:\n|$)/.test(failure.error)
   ? /^(?:window\.)?(__[a-zA-Z][a-zA-Z0-9_]*)\./.exec(failure.selector)?.[1]:undefined;
  if(length)paths.push({outcome:unchangedOutcome(o.observations,failure),missingNamespace,checkId:check.id,length,digest:signature(check,setup,length),verificationId:id,
   timeoutMs:check.timeoutMs,stepTimeouts:check.steps.slice(0,length).map((s:any)=>s.timeoutMs),probeDigest:signature(check,[],length),
   entry:check.service.file,requirementIds:check.requirementIds,reportRef:file});
 }
 return paths;
}

export async function readFailedPaths(root:string,records:ReusablePlan[],candidate:string,contract:string,environment:string){
 const failures:FailedPath[]=[];
 for(const r of records){
  if(r.candidateId!==candidate||r.contractDigest!==contract||r.environment!==environment||!/^\d+-\d+$/.test(r.verificationId))continue;
  const dir=path.join(root,'verifications',r.verificationId);
  let report;
  try{report=JSON.parse(await fs.readFile(path.join(dir,'report.json'),'utf8'));}catch(error){
   if((error as NodeJS.ErrnoException).code==='ENOENT')continue;
   throw error;
  }
  if(report.status!=='FAIL'||report.verificationId!==r.verificationId||report.candidateId!==candidate||report.contractDigest!==contract||report.planDigest!==r.planDigest)continue;
  const bytes=await fs.readFile(path.join(dir,'plan.json'));
  if(createHash('sha256').update(bytes).digest('hex')!==r.fileDigest)throw Error('Recorded plan changed after sealing: '+r.verificationId);
  const setup:unknown[]=[];
  const checks=JSON.parse(bytes.toString()).checks;
  for(const check of checks){
   const o=report.observations.find((o:any)=>o.check===check.id&&o.verificationId===r.verificationId&&o.candidateId===candidate&&o.contractDigest===contract&&o.planDigest===r.planDigest);
   if(o?.status==='FAIL'&&o.failureKind!=='PREPARATION_FAILED'&&['browser','http','command'].includes(check.method)){
    let length=check.steps?.length??0;
    let browserWitness:string|undefined;
    let numeric=check.method==='command'?numericTarget(check,setup,length):undefined;
    if(check.method==='browser'){
     const prefix=failedBrowserPrefix(check,o);
     if(prefix!==undefined){
      length=prefix;
      numeric=numericTarget(check,setup,length);
      browserWitness=countWitness(check,setup,length);
     }
    }
    if(check.method==='http'&&String(o.error).includes('AssertionError')){
     const responses=(o.observations??[]).filter((s:any)=>typeof s.method==='string'&&Number.isInteger(s.status));
     const requests=check.steps.filter((s:any)=>!['session','restart'].includes(s.action));
     if(responses.length&&responses.every((s:any,i:number)=>s.method===requests[i]?.action)){
      length=check.steps.indexOf(requests[responses.length-1])+1;
      numeric=numericTarget(check,setup,length);
     }
    }
    failures.push({length,numeric,browserWitness,digest:signature(check,setup,length,checks),verificationId:r.verificationId});
   }
   if(check.method==='command')setup.push(execution(check));
  }
 }
 return failures;
}

export function rejectRepeatedPaths(plan:any,failures:FailedPath[]){
 const setup:unknown[]=[];
 for(const check of plan.checks){
  for(const f of failures){
   if(f.requirementIds&&!f.requirementIds.some(id=>check.requirementIds?.includes(id)))continue;
   if((check.steps?.length??0)<f.length)continue;
   if(signature(check,setup,f.length,plan.checks)===f.digest)throw Error('CHECKER_PLAN_INVALID: '+check.id+' repeats the failed execution from '+f.verificationId+
    (f.length?' through step '+f.length:'')+'. Diagnose the first unproven transition and change the execution or add a discriminating observation before the failure. Preserve required outcomes.');
   if(f.browserWitness&&countWitness(check,setup,f.length)===f.browserWitness)
    throw Error('CHECKER_PLAN_INVALID: '+check.id+' repeats the failed count assertion from '+f.verificationId+' through step '+f.length+
     '. Capture the relevant state before and after the input, and verify the required transition with a dependent command using {browserEvidence:ID}. A different fixed number supplies no observation.');
  }
  if(check.method==='command')setup.push(execution(check));
 }
}

export function changedAssertionTarget(plan:any,failures:FailedPath[]){
 const setup:unknown[]=[];
 for(const check of plan.checks){
  for(const f of failures){
   if(!f.numeric)continue;
   const target=numericTarget(check,setup,f.length);
   if(target&&target.expected!==f.numeric.expected&&target.prefix===f.numeric.prefix)
    return {kind:'changed-assertion-target',evidenceIds:[f.verificationId],
     detail:JSON.stringify({check:check.id,method:check.method,step:f.length,action:check.steps?.[f.length-1]?.action,
      selector:check.steps?.[f.length-1]?.selector,previous:f.numeric.expected,proposed:target.expected}).slice(0,1400)};
  }
  if(check.method==='command')setup.push(execution(check));
 }
}
