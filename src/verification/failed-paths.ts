import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {ReusablePlan} from '../acceptance/plan-reuse.js';

function digest(value:unknown){
 return createHash('sha256').update(JSON.stringify(value,(_key,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
}

function execution(check:any){
 if(check.method==='command')return [check.method,check.argv,check.expectedExit,check.expectedStdout,check.timeoutMs];
 return [check.method,check.service,check.timeoutMs];
}
type FailedPath={length:number;digest:string;verificationId:string; numeric?:{prefix:string;expected:string}; browserWitness?:string};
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

function signature(check:any,setup:unknown[],length:number){
 return digest([setup,execution(check),(check.steps??[]).slice(0,length).map((s:any)=>[s.action,s.selector,s.value,s.expected,s.timeoutMs??null])]);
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
  for(const check of JSON.parse(bytes.toString()).checks){
   const o=report.observations.find((o:any)=>o.check===check.id&&o.verificationId===r.verificationId&&o.candidateId===candidate&&o.contractDigest===contract&&o.planDigest===r.planDigest);
   if(o?.status==='FAIL'&&o.failureKind!=='PREPARATION_FAILED'&&['browser','http','command'].includes(check.method)){
    let length=check.steps?.length??0;
    let browserWitness:string|undefined;
    let numeric=check.method==='command'?numericTarget(check,setup,length):undefined;
    if(check.method==='browser'){
     const observed=(o.observations??[]).filter((s:any)=>s.action&&s.action!=='openFile');
     const index=observed.findIndex((s:any)=>s.status==='FAIL');
     const executed=check.steps.filter((s:any)=>s.action!=='restart');
     if(index>=0&&observed.slice(0,index+1).every((s:any,i:number)=>executed[i]&&['action','selector','value','expected'].every(k=>s[k]===executed[i][k]))){
      length=check.steps.indexOf(executed[index])+1;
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
    failures.push({length,numeric,browserWitness,digest:signature(check,setup,length),verificationId:r.verificationId});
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
   if((check.steps?.length??0)<f.length)continue;
   if(signature(check,setup,f.length)===f.digest)throw Error('CHECKER_PLAN_INVALID: '+check.id+' repeats the failed execution from '+f.verificationId+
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
