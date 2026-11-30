import {CheckerReviewBindingError} from '../runtime/errors.js';
import {browserEvidenceId,browserTextInput} from '../verification/browser-evidence.js';
import {validateBrowserSteps} from '../verification/browser-step-preflight.js';
/** Static checks only. Never execute a request or infer product correctness. */
export type PlanIssue = {check:string;step:number;code:string;severity:'error'|'review';message:string;requirementIds?:string[];fixture?:{entry:string;selector:string}};
export function planPreflight(plan:any):PlanIssue[] {
 const issues:PlanIssue[]=[];
 const producers=new Map<string,Set<string>>();
 for(const c of plan.checks??[]){
  if(c.method==='command'&&Array.isArray(c.argv)){
   for(const [index,arg] of c.argv.entries()){
    const id=typeof arg==='string'?browserEvidenceId(arg):undefined;
    if(typeof arg==='string'&&arg.startsWith('{browserText:')){
     const input=browserTextInput(arg);
     if(!input||!producers.get(input.producer)?.has(input.name))
      issues.push({check:c.id,step:0,code:'INVALID_BROWSER_EVIDENCE',severity:'error',message:'Named browser text argument '+arg+
       ' must reference an earlier captureText. Available names: '+JSON.stringify(input?[...(producers.get(input.producer)??[])]:[])});
    }
    if(id!==undefined&&(index===0||!producers.has(id)||!c.dependsOn?.includes(id)))
     issues.push({check:c.id,step:0,code:'INVALID_BROWSER_EVIDENCE',severity:'error',message:'Use {browserEvidence:ID} as a separate argument and depend on an earlier browser check: '+id});
   }
  }
  if(c.method==='browser'){
   producers.set(c.id,new Set((c.steps??[]).filter((s:any)=>s?.action==='captureText').map((s:any)=>s.value)));
   const steps=c.steps??[];
   validateBrowserSteps(steps,(step,message)=>{
    const rejected=steps[step-1];
    const fixture=typeof c.service?.file==='string'&&rejected?.action==='setupFixture'&&typeof rejected.selector==='string'&&
      c.service.file.length<=512&&rejected.selector.length<=128?{entry:c.service.file,selector:rejected.selector}:undefined;
    issues.push({check:c.id,step,code:'INVALID_BROWSER_STEP',severity:'error',message,...fixture?{fixture}:{}});
   },typeof c.service?.file==='string');
   const captures=new Map<string,number>();
   let inputs=0;
   for(const [index,step] of steps.entries()){
    if(step?.action==='restart')captures.clear();
    if(step?.action==='capturePixels')captures.set(step.value,inputs);
    if(['press','keyDown','click','drag','draw','wheel','goto','reload'].includes(step?.action))inputs++;
    const baseline=captures.get(step?.value);
    if(step?.action==='assertPixels'&&baseline!==undefined&&inputs-baseline>1&&/\b(?:min|max)Delta[XY]\b/.test(step.expected))
     issues.push({check:c.id,step:index+1,code:'MULTI_ACTION_PIXEL_DELTA',severity:'review',message:
      'Several inputs separate capture and position delta. Verify whether the claim concerns their combined effect or needs a baseline immediately before one action.'});
   }
  }
  if(c.method!=='http')continue;
  const captures=new Map<string,string>();let session='default';
  for(const [index,s] of (c.steps??[]).entries()){
   const issue=(code:string,message:string,severity:'error'|'review'='error')=>issues.push({check:c.id,step:index+1,code,severity,message});
   if(s.action==='session'){session=s.value||'default';continue;}
   if(s.action==='restart')continue;
   if(!['GET','POST','PUT','PATCH','DELETE'].includes(s.action)){issue('INVALID_ACTION','Unsupported HTTP action');continue;}
   for(const field of ['selector','value','expected']){
    if(typeof s[field]!=='string'){issue('INVALID_STEP','HTTP step fields must be strings');continue;}
    for(const match of s[field].matchAll(/\{\{([^}]+)\}\}/g)){
     if(!captures.has(match[1].split('.')[0]))issue('UNDEFINED_CAPTURE','Capture must be defined by an earlier response in this check: '+match[1]);
    }
   }
   let expected:any;
   try{expected=JSON.parse(s.expected);}catch{issue('INVALID_EXPECTATION','HTTP expected must be a JSON object');continue;}
   if(!expected||typeof expected!=='object'||Array.isArray(expected)||!Number.isInteger(expected.status)||expected.status<100||expected.status>599){issue('INVALID_EXPECTATION','HTTP expected.status must be a valid integer status');continue;}
   if([204,304].includes(expected.status)&&(expected.json!==undefined||expected.capture||expected.includes))issue('BODYLESS_RESPONSE','A bodyless HTTP response cannot satisfy body assertions or JSON capture');
   for(const [name,value] of Object.entries(expected.requestHeaders??{})){
    if(!/csrf|xsrf/i.test(name)||typeof value!=='string'||[401,403].includes(expected.status))continue;
    for(const match of value.matchAll(/\{\{([^}]+)\}\}/g)){
     const owner=captures.get(match[1].split('.')[0]);
     if(owner!==undefined&&owner!==session)issue('CROSS_SESSION_CREDENTIAL','CSRF capture belongs to another session; confirm intended session or explicitly test rejection','review');
    }
   }
   // Error envelopes vary by product: request independent review, never ban custom fields.
   if([401,403].includes(expected.status)&&expected.json&&Object.keys(expected.json).some(k=>!['error','errors','message','code','status','detail','title','type','instance','success','ok'].includes(k)))
    issue('REJECTION_BODY_ASSERTION','Check whether a denied request incorrectly expects protected business data. Preserve legitimate documented error payload assertions.','review');
   if(expected.capture){
    if(typeof expected.capture!=='string'||!expected.capture.trim()||expected.capture.includes('.'))issue('INVALID_CAPTURE','Capture must be a nonempty undotted name');
    else captures.set(expected.capture,session);
   }
  }
 }
 return issues;
}

export function assertPlanPreflight(plan:any){
 const errors=planPreflight(plan).filter(i=>i.severity==='error');
 if(errors.length){
  const bindings=new Map((plan.checks??[]).map((check:any)=>[check.id,check.requirementIds] as const));
  throw Error('CHECKER_PLAN_INVALID: '+JSON.stringify(errors.map(issue=>({...issue,requirementIds:bindings.get(issue.check)}))));
 }
}

export const planReviewSchema={type:'object',additionalProperties:false,required:['issues'],properties:{issues:{type:'array',items:{type:'object',additionalProperties:false,required:['check','step','reason','sourceQuote'],properties:{check:{type:'string'},step:{type:'integer',minimum:1},reason:{type:'string'},sourceQuote:{type:'string'}}}}}};

type BrowserFailureStep={action:string;selector:string;value:string;expected:string;observed:string};
type PriorFailure={browserFailureWindow?:BrowserFailureStep[];error?:string;evidenceRef:string;affectedRequirementIds?:string[]};

/** A matching tail warrants review: upstream preconditions may legitimately have changed. */
export function browserRetryWarnings(plan:any,failures:PriorFailure[]):PlanIssue[] {
 const warnings:PlanIssue[]=[];
 for(const check of plan.checks??[]){
  if(check.method!=='browser')continue;
  for(const failure of failures){
   const trace=failure.browserFailureWindow;
   if(!trace?.length||!failure.affectedRequirementIds?.some(id=>check.requirementIds?.includes(id)))continue;
   const last=trace[trace.length-1];
   if(!last.action.startsWith('assert'))continue;
   for(const [index,step] of check.steps.entries()){
    if(step.action!==last.action||step.selector!==last.selector||step.expected!==last.expected||step.value!==last.value)continue;
    const before=trace.slice(-3,-1);
    if(!before.length||index<before.length)continue;
    const repeated=before.every((old,i)=>{
     const next=check.steps[index-before.length+i];
     return ['action','selector','value','expected'].every(k=>next[k]===old[k as keyof BrowserFailureStep]);
    });
    if(repeated){
     warnings.push({check:check.id,step:index+1,code:'REPEATED_BROWSER_FAILURE',severity:'review',
      message:'Previously failed interaction and assertion recur. Prior observations: '+JSON.stringify(trace)+
       '. Failure: '+String(failure.error??'')+'. Evidence: '+failure.evidenceRef});
     break;
    }
   }
  }
 }
 return warnings;
}

export async function reviewPlanWarnings(plan:any,original:string,review:(prompt:string,schema:object)=>Promise<string>,failures:PriorFailure[]=[]){
 const warnings=[...planPreflight(plan).filter(i=>i.severity==='review'),...browserRetryWarnings(plan,failures)];
 if(!warnings.length)return;
 const prompt=`Review these suspicious generated assertions for internal contradictions against the original request. This is checker review, not product verification. For a repeated browser failure compare the earlier trace and proposed preconditions. Accept a justified retry if new inputs, timing, or observations address the failure. Flag an unchanged failed route without a new discriminating observation. Check that each expected state follows from the original scope, and that a pixel delta uses a baseline which isolates the action claimed. Retain original business assertions. Cross-session CSRF references may intentionally test rejection (including a documented 400), or the product may use a shared token. Reject only when identity/credential mismatch prevents the stated business assertion from executing. An HTTP 401/403 error may legitimately have a custom JSON envelope: do not reject it merely for custom field names. Reject assertions demanding protected business data from a denied request unless the original contract explicitly requires that payload. Preserve every necessary business assertion; report only demonstrable contradictions, with an exact sourceQuote and check/step reference. Return issues=[] if valid. Do not execute checks or modify files. Original:\n${original}\nWarnings:\n${JSON.stringify(warnings)}\nPlan:\n${JSON.stringify(plan)}`;
 let feedback='';
 for(let attempt=0;attempt<2;attempt++){
  const raw=await review(prompt+feedback,planReviewSchema);
  let issues;
  try{issues=JSON.parse(raw)?.issues;}catch{/* Ask the reviewer to repair its own response. */}
  if(Array.isArray(issues)&&issues.every(issue=>issue&&warnings.some(w=>w.check===issue.check&&w.step===issue.step)&&
   typeof issue.reason==='string'&&issue.reason.trim()&&typeof issue.sourceQuote==='string'&&issue.sourceQuote.trim()&&original.includes(issue.sourceQuote))){
   if(issues.length)throw Error('CHECKER_PLAN_INVALID: '+JSON.stringify(issues));
   return;
  }
  feedback='\nUnbound checker consistency review. Correct only your review of this same plan. Select an exact (check, step) from Warnings and a contiguous quote from Original. Last response: '+raw.slice(0,2000);
 }
 throw new CheckerReviewBindingError('Unbound checker consistency review after correction; retain the draft for review.');
}
