import {isDeepStrictEqual} from 'node:util';

export type BrowserStep={action:string;selector:string;value:string;expected:string;timeoutMs?:number};
export type ApprovedBrowserRetry={diagnosticId:string;steps:BrowserStep[];entry:string;requirementId:string;supervisorRef?:string};

function sameOperation(a:BrowserStep,b:BrowserStep){
 return a.action===b.action&&a.selector===b.selector&&a.value===b.value&&a.expected===b.expected;
}
// The browser parses these fields as JSON. Whitespace and equivalent numeric literals
// do not change the operation, unlike visible text and keyboard values.
function sameApprovedStep(step:BrowserStep,required:BrowserStep){
 if(required.timeoutMs!==undefined&&step.timeoutMs!==required.timeoutMs)return false;
 if(sameOperation(step,required))return true;
 if(step.action!==required.action||step.selector!==required.selector)return false;
 const field=step.action==='setupFixture'?'value':['assertPixels','capturePixels'].includes(step.action)?'expected':undefined;
 if(!field||step[field==='value'?'expected':'value']!==required[field==='value'?'expected':'value'])return false;
 try{return isDeepStrictEqual(JSON.parse(step[field]),JSON.parse(required[field]));}
 catch{return false;}
}
function readOnlyStep(step:BrowserStep){
 return step.action.startsWith('assert')||step.action==='captureText'||step.action==='capturePixels';
}

function reviewedSequence(draft:BrowserStep[],approved:BrowserStep[]){
 for(let start=0;start<draft.length;start++){
  let matched=0;
  for(let i=start;i<draft.length;i++){
   const required=approved[matched],step=draft[i];
   if(sameApprovedStep(step,required)){
    if(++matched===approved.length)return {start,end:i};
   }else if(i===start||!readOnlyStep(step))break;
  }
 }
}

export function reviewedBrowserCheck(plan:any,approval:ApprovedBrowserRetry){
 for(const check of plan.checks){
  if(check.method!=='browser'||!check.required||check.service?.file!==approval.entry||!check.requirementIds?.includes(approval.requirementId))continue;
  const match=reviewedSequence(check.steps,approval.steps);
  if(match)return {check,...match};
 }
 throw Error('CHECKER_PLAN_INVALID: The plan does not exercise the approved browser retry for '+approval.requirementId+
  ' on '+approval.entry+'. Preserve its input order, arguments and observation in one required browser check: '+JSON.stringify(approval.steps));
}

function traceSteps(observation:any){
 return (observation?.observations??[]).filter((s:any)=>typeof s.action==='string'&&s.action!=='openFile');
}
function brief(s:any){
 return {action:s.action,selector:String(s.selector??'').slice(0,150),value:String(s.value??'').slice(0,300),
  expected:String(s.expected??'').slice(0,300),actual:JSON.stringify(s.actual)?.slice(0,350)};
}

/** Only classify a suffix as unexecuted when recorded operations align with the sealed plan. */
export function browserProgress(observation:any,planSteps?:BrowserStep[]){
 const trace=traceSteps(observation);
 const index=trace.findIndex((s:any)=>s.status==='FAIL'||s.status==='ERROR');
 if(index<0)return;
 const assertions=trace.slice(0,index).filter((s:any)=>s.action.startsWith('assert')&&(!s.status||s.status==='PASS'));
 const planned=planSteps?.filter(s=>s.action!=='restart');
 const aligned=planned&&trace.slice(0,index+1).every((s:any,i:number)=>planned[i]&&sameOperation(planned[i],s));
 return {passedAssertionCount:assertions.length,passedAssertions:assertions.slice(-12).map(brief),
  firstFailure:brief(trace[index]),...(aligned?{unreachedCount:planned.length-index-1,
   nextUnreached:planned.slice(index+1,index+5).map(brief)}:{})};
}

export function browserRetryReceipt(plan:any,observations:any[],approval:ApprovedBrowserRetry){
 const {check,start,end}=reviewedBrowserCheck(plan,approval);
 const row=observations.find(o=>o.check===check.id&&o.method==='browser');
 let opened=false;
 const trace=(row?.observations??[]).flatMap((s:any)=>{
  if(s.action!=='openFile')return s.action?[s]:[];
  if(opened)return [{action:'restart'}];
  opened=true;
  return [];
 });
 // The runtime separates restart phases before dispatch; restart itself has no browser action record.
 const prefix:BrowserStep[]=check.steps.slice(0,end+1);
 let completed=0;
 for(const step of prefix){
  const actual=trace[completed];
  if(!actual||!(step.action==='restart'?actual.action==='restart':sameOperation(step,actual))||actual.status==='FAIL'||actual.status==='ERROR')break;
  completed++;
 }
 const stopped=trace[completed];
 const failed=completed<prefix.length&&stopped&&['FAIL','ERROR'].includes(stopped.status)&&sameOperation(prefix[completed],stopped);
 let outcome='incomplete';
 if(completed===prefix.length)outcome='observed';
 else if(failed)outcome=completed<start?'not-reached':'failed';
 return {supervisorRef:approval.supervisorRef,diagnosticId:approval.diagnosticId,outcome,checkId:check.id,requirementId:approval.requirementId,
  plannedThrough:prefix.length,completedThrough:completed,observed:completed===prefix.length};
}
