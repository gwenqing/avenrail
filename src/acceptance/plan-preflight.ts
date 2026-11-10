/** Static checks only. Never execute a request or infer product correctness. */
export type PlanIssue = {check:string;step:number;code:string;severity:'error'|'review';message:string};
export function planPreflight(plan:any):PlanIssue[] {
 const issues:PlanIssue[]=[];
 for(const c of plan.checks??[]){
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
 if(errors.length)throw Error('CHECKER_PLAN_INVALID: '+JSON.stringify(errors));
}

export const planReviewSchema={type:'object',additionalProperties:false,required:['issues'],properties:{issues:{type:'array',items:{type:'object',additionalProperties:false,required:['check','step','reason','sourceQuote'],properties:{check:{type:'string'},step:{type:'integer',minimum:1},reason:{type:'string'},sourceQuote:{type:'string'}}}}}};

export async function reviewPlanWarnings(plan:any,original:string,review:(prompt:string,schema:object)=>Promise<string>){
 const warnings=planPreflight(plan).filter(i=>i.severity==='review');
 if(!warnings.length)return;
 const result=JSON.parse(await review(`Review these suspicious generated assertions for internal contradictions against the original request. This is checker review, not product verification. Cross-session CSRF references may intentionally test rejection (including a documented 400), or the product may use a shared token. Reject only when identity/credential mismatch prevents the stated business assertion from executing. An HTTP 401/403 error may legitimately have a custom JSON envelope: do not reject it merely for custom field names. Reject assertions demanding protected business data from a denied request unless the original contract explicitly requires that payload. Preserve every necessary business assertion; report only demonstrable contradictions, with an exact sourceQuote and check/step reference. Return issues=[] if valid. Do not execute checks or modify files. Original:\n${original}\nWarnings:\n${JSON.stringify(warnings)}\nPlan:\n${JSON.stringify(plan)}`,planReviewSchema));
 if(!Array.isArray(result?.issues))throw Error('Malformed checker consistency review');
 for(const issue of result.issues){
  if(!warnings.some(w=>w.check===issue.check&&w.step===issue.step)||typeof issue.reason!=='string'||!issue.reason.trim()||typeof issue.sourceQuote!=='string'||!issue.sourceQuote.trim()||!original.includes(issue.sourceQuote))throw Error('Unbound checker consistency review');
 }
 if(result.issues.length)throw Error('CHECKER_PLAN_INVALID: '+JSON.stringify(result.issues));
}
