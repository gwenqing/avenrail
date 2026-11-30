import type {RunDecision} from '../state/run-state.js';
import {planPreflight} from '../acceptance/plan-preflight.js';
import {browserProgress,type BrowserStep} from '../verification/browser-retry.js';
import {readBoundedArtifact} from '../acceptance/plan-artifact.js';
import {validateAssignedPlan} from '../acceptance/acceptance.js';
import {createHash, randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {atomic} from '../state/atomic.js';
import {checkedVerificationScope,registeredVerificationIds} from './verification-scope.js';
import {candidateObservationSpecSchema,validateCandidateObservationSpec,validateObservationRequirementIds,type CandidateObservationSpec} from '../verification/candidate-observation.js';
import {validateBrowserSteps} from '../verification/browser-step-preflight.js';
import {diagnosticFailurePaths,rejectRepeatedPaths,type DiagnosticFailurePath} from '../verification/failed-paths.js';
import {recentFailedSteps} from '../acceptance/review-evidence.js';
import {failureDiagnosis} from './failure-diagnosis.js';
import {SupervisorReplan} from '../runtime/errors.js';

export type LiveIssue = {kind:string; detail:string; evidenceIds:string[]};
type BrowserRetry={diagnosticId:string;sourceCheck?:string;steps:BrowserStep[];entry?:string;requirementId?:string};
export type LiveAdvice = {
    browserRetry?:BrowserRetry;
    action:'continue'|'replan'; owner:'controller'|'executor'|'verifier'; target:string;
    guidance:string; nextAction:string; expectedObservation:string; ifContradicted:string; evidenceRefs:string[]; verificationRequirementIds?:string[]; observation?:CandidateObservationSpec;
};
export type LiveRequest = {
    id:string; runId:string; candidateId:string; contractDigest:string; environment:string;
    verificationId:string; revision:number; stage:string; issue:LiveIssue; proposal:string;
};
export type LiveResult = {request:LiveRequest; advice:LiveAdvice; ref:string};
export type Handoff = (state:any,stage:string,issue:LiveIssue|undefined,signal:AbortSignal,deadline:number,save:()=>Promise<void>)=>Promise<string>;

export function roleRecoveryIssue(state:any,call:any,category:string,proposed:string):LiveIssue{
    return {kind:'role-failure',evidenceIds:[path.basename(call.dir)],detail:JSON.stringify({
        role:call.role,status:call.protocolError?'INVALID_OUTPUT':call.status,category,failureCode:call.failure?.code,proposed,
        candidateAtFailure:state.candidateId,contract:state.acceptanceContract?.digest})};
}

const short=(value:unknown)=>typeof value==='string'?value.slice(0,1400):'';
const scope=(s:any)=>({runId:s.id,candidateId:s.candidateId??'',contractDigest:s.acceptanceContract?.digest??'',environment:s.planEnvironment??''});
export const inLiveScope=(r:LiveRequest,s:any)=>Object.entries(scope(s)).every(([key,value])=>r[key as keyof LiveRequest]===value);
export async function optionalLive<T>(file:string):Promise<T|undefined>{
    try{return JSON.parse(await fs.readFile(file,'utf8'));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
}

// A diagnostic is independently readable only after the worker published its outcome for this candidate.
export async function publishedDiagnosticEvidence(root:string,state:any,includePaths=false){
    const recent=(state.history??[]).map((h:any)=>h.result).filter((r:any)=>
        r?.purpose==='DIAGNOSTIC'&&r.candidateId===state.candidateId&&r.contractDigest===state.acceptanceContract?.digest&&
        (!r.environment||r.environment===state.planEnvironment)&&typeof r.reportRef==='string'&&/^diagnostic-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(r.diagnosticId));
    const paths:DiagnosticFailurePath[]=[];
    const latest=new Map<string,{status:string;reportRef:string;checks:string[]}>();
    if(!recent.length)return {refs:[],steps:[],paths,requirements:Object.fromEntries(latest)};
    // Retain the two most recent outcomes per requirement even when other work intervenes.
    const counts=new Map<string,number>();
    const realRoot=await fs.realpath(root),reports:{file:string;result:any}[]=[];
    for(const entry of recent.reverse()){
        const ids:string[]=entry.requirementIds??[];
        if(reports.length>=5&&ids.every(id=>(counts.get(id)??0)>=2))continue;
        const relative=path.join('diagnostics',entry.diagnosticId,'report.json');
        const file=path.join(realRoot,relative);
        if(entry.reportRef!==file&&entry.reportRef!==path.resolve(root,relative))continue;
        const real=await fs.realpath(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
        if(real!==file)continue;
        const report=await optionalLive<any>(file);
        if(report?.purpose==='DIAGNOSTIC'&&report.diagnosticId===entry.diagnosticId&&report.candidateId===entry.candidateId&&
            report.contractDigest===entry.contractDigest&&report.environment===state.planEnvironment&&
            entry.planDigest===report.planDigest&&entry.status==='DIAGNOSTIC_'+report.status){
            reports.push({file,result:report});
            for(const id of ids){
                if(!report.requirementIds?.includes(id))continue;
                const rows=(report.observations??[]).filter((row:any)=>row.required&&row.requirementIds?.includes(id)&&
                    row.candidateId===entry.candidateId&&row.planDigest===entry.planDigest&&row.diagnosticId===entry.diagnosticId&&row.contractDigest===entry.contractDigest);
                if(!rows.length)continue;
                counts.set(id,(counts.get(id)??0)+1);
                if(!latest.has(id))latest.set(id,{status:rows.every((r:any)=>r.status==='PASS')?'PASS':'UNRESOLVED',
                    reportRef:file,checks:rows.map((r:any)=>r.check)});
            }
        }
    }
    reports.reverse();
    // Older runs keep the remaining steps only in the sealed plan.
    for(const {file,result} of reports){
        const failed=result.observations?.filter((o:any)=>o.method==='browser'&&o.status==='FAIL'&&!o.browserProgress);
        if(!failed?.length)continue;
        const dir=path.dirname(file);
        if(result.planRef!==path.join(dir,'plan.json'))continue;
        try{
            const plan=JSON.parse(await readBoundedArtifact(dir,'plan.json',2*1024*1024));
            if(plan.diagnosticId!==result.diagnosticId||plan.candidateId!==state.candidateId||plan.environment!==state.planEnvironment||
                validateAssignedPlan(plan,state.acceptanceContract,state.originalRequest,result.requirementIds)!==result.planDigest)continue;
            for(const o of failed)o.browserProgress=browserProgress(o,plan.checks.find((c:any)=>c.id===o.check)?.steps);
        }catch{ /* Trace-only summaries remain available for legacy or unavailable plans. */ }
    }
    if(includePaths)for(const {file,result} of reports)paths.push(...await diagnosticFailurePaths(file,result,state.acceptanceContract,state.originalRequest));
    return {paths,requirements:Object.fromEntries(latest),refs:[...new Set(reports.map(row=>row.file))],
        steps:recentFailedSteps(reports,state.candidateId,state.acceptanceContract?.digest,state.planEnvironment)};
}

export function checkDiagnosticRedispatch(d:any,requirements:Record<string,{status:string;reportRef:string}>,state:any){
    const ids:string[]=d.verificationRequirementIds??[];
    if(!ids.length||!ids.every(id=>requirements[id]?.status==='PASS')||pendingSupervisorOrder(state)?.advice.browserRetry)return;
    const refs=[...new Set(ids.map(id=>requirements[id].reportRef))];
    // A later formal execution supplies new evidence for the next diagnostic cycle.
    for(const h of [...(state.history??[])].reverse()){
        const r=h.result;
        if(!r||r.candidateId!==state.candidateId||r.contractDigest!==state.acceptanceContract?.digest)continue;
        if(refs.includes(r.reportRef))break;
        if(r.verificationId&&r.purpose!=='DIAGNOSTIC'&&['PASS','FAIL'].includes(r.status)&&
            r.observations?.some((row:any)=>row.required&&row.requirementIds?.some((id:string)=>ids.includes(id))))return;
    }
    const gap=typeof d.diagnosticGap==='string'?d.diagnosticGap.trim():'';
    if(typeof gap==='string'&&gap.length&&refs.every(ref=>d.evidenceRefs?.includes(ref)))return;
    throw Error('These diagnostic requirements already have passing observations. Reuse '+JSON.stringify(refs)+
        '. For a different assertion or conflicting evidence, cite the passing reports and specify the missing observation in diagnosticGap. Full verification remains available.');
}

export async function publishedDiagnosticReports(root:string,state:any):Promise<string[]>{
    return (await publishedDiagnosticEvidence(root,state)).refs;
}

export function handoffIssue(s:any):LiveIssue|undefined {
    const h=s.history?.findLast((entry:any)=>entry.decision?.kind!=='inspect');
    if(!h)return;
    const r=h.result;
    if(!r||typeof r!=='object'||(r.candidateId??h.decision.candidateId)!==s.candidateId||
        r.contractDigest&&r.contractDigest!==s.acceptanceContract?.digest)return;
    if(h.decision.kind==='verify'&&r.purpose==='DIAGNOSTIC'&&r.status==='DIAGNOSTIC_FAIL'&&
        (!r.environment||r.environment===s.planEnvironment)&&r.contractDigest===s.acceptanceContract?.digest&&typeof r.diagnosticId==='string'&&
        r.observations?.some((o:any)=>o.required&&o.status==='FAIL')){
        return {kind:'failed-diagnostic',detail:'Inspect the failed required observation and its actual inputs.',evidenceIds:[r.diagnosticId]};
    }
    if(h.decision.kind==='verify'&&r.status==='FAIL'&&r.verificationId){
        if(s.verificationId&&r.verificationId!==s.verificationId)return;
        const failures=(r.observations??[]).filter((o:any)=>o.required&&o.status!=='PASS'&&o.verificationId===r.verificationId);
        if(failures.length)return {kind:'failed-check',detail:short(JSON.stringify(failures.slice(0,4).map((o:any)=>({
            check:o.check,method:o.method,requirements:o.requirementIds,diagnosis:failureDiagnosis(o),error:short(o.error),failureKind:o.failureKind
        })))),evidenceIds:[r.verificationId]};
    }
    // An inspection completed after a Supervisor hold supplies evidence for the Controller's next decision.
    // The proposed next write is reviewed separately with that evidence, even when the text stays the same.
    const last=s.history.at(-1);
    if(last.decision?.kind==='inspect'&&last.result?.files&&typeof r.error==='string'&&r.error.startsWith('Error: SUPERVISOR_REPLAN:'))return;
    if(r.rejected?.length||r.status==='ERROR')return {kind:'rejected-'+h.decision.kind,
        detail:short(r.error??JSON.stringify(r.rejected)),evidenceIds:[String(h.revision)]};
    if(h.decision.kind==='delegate'&&r.candidateId&&r.candidateId===h.decision.candidateId)
        return {kind:'unchanged-implementation',detail:'Executor returned the same candidate.',evidenceIds:[String(h.revision)]};
}

/** Pair prior directions with subsequent verification attempts in their original scope. */
export function supervisionHistory(state:any){
    if(!state?.candidateId||!state.acceptanceContract?.digest)return [];
    const registered=registeredVerificationIds(state);
    const reviews=(state.liveReviews??[]).map((entry:any)=>entry.result).filter((r:LiveResult)=>
        r?.request&&r.advice?.action==='replan'&&inLiveScope(r.request,state));
    return reviews.slice(-4).map((review:LiveResult)=>{
        const {request,advice}=review;
        const ids=advice.verificationRequirementIds??(registered.includes(advice.target)?[advice.target]:[]);
        const outcomes=(state.history??[]).filter((entry:any)=>{
            const {decision,result}=entry;
            if(!result||decision?.kind!=='verify'||decision.candidateId!==state.candidateId||
                entry.revision<request.revision||result.contractDigest&&result.contractDigest!==request.contractDigest||
                result.environment&&result.environment!==request.environment)return false;
            if(advice.browserRetry&&result.browserRetryReceipt?.supervisorRef!==review.ref&&decision.authorization?.supervisorRef!==review.ref)return false;
            const scope=result.requirementIds??decision.verificationRequirementIds;
            return !ids.length||!scope?.length||ids.some(id=>scope.includes(id));
        }).slice(-3).map(({revision,result}:any)=>({
            revision,...result.browserRetryReceipt?{browserRetryReceipt:result.browserRetryReceipt}:{},status:result.status,error:short(result.error).slice(0,500),report:result.reportRef??result.verificationId,
            failedChecks:(result.observations??[]).filter((o:any)=>o.required&&o.status!=='PASS'&&
                (!ids.length||o.requirementIds?.some((id:string)=>ids.includes(id)))).slice(0,3).map((o:any)=>({
                    check:o.check,status:o.status,requirementIds:o.requirementIds,error:short(o.error||o.stderr).slice(0,450)}))
        }));
        return {revision:request.revision,issue:short(request.issue.detail).slice(0,500),target:advice.target,
            requirementIds:ids,previousDirection:advice.nextAction,expectedObservation:advice.expectedObservation,outcomes};
    });
}

function preflightErrors(entry:any):{code:string;message:string;requirementIds?:string[]}[]{
    const error=entry?.result?.error;
    const prefix='Error: CHECKER_PLAN_INVALID: ';
    if(typeof error!=='string'||!error.startsWith(prefix))return [];
    try{
        const issues=JSON.parse(error.slice(prefix.length));
        return Array.isArray(issues)?issues.filter(item=>item?.severity==='error'&&typeof item.code==='string'&&typeof item.message==='string'):[];
    }catch{return [];}
}

/** Compare executed decisions, not draft names, generated check IDs or the wording of advice. */
export function repeatedPreflightAfterReplan(state:any){
    const history=state.history??[];
    const latest=history.findLast((entry:any)=>entry.decision?.kind==='verify');
    const errors=preflightErrors(latest);
    const matchesScope=(entry:any)=>entry?.decision?.candidateId===state.candidateId&&
        (!entry.result?.contractDigest||entry.result.contractDigest===state.acceptanceContract?.digest)&&
        (!entry.result?.environment||entry.result.environment===state.planEnvironment);
    if(!errors.length||!matchesScope(latest))return;
    const registered=registeredVerificationIds(state);
    const scopeOf=(e:any):string[]=>e.decision.verificationRequirementIds?.length?e.decision.verificationRequirementIds:registered;
    for(const {result:review} of [...state.liveReviews??[]].reverse()){
        if(!review?.request||!inLiveScope(review.request,state)||review.advice?.action!=='replan'||
            review.request.issue.kind!=='rejected-verify'||review.request.revision>latest.revision)continue;
        const prior=history.find((e:any)=>String(e.revision)===review.request.issue.evidenceIds[0]);
        if(!prior||prior.revision>=latest.revision||prior.decision?.kind!=='verify'||!matchesScope(prior))continue;
        const previousScope=scopeOf(prior);
        const directed=review.advice.verificationRequirementIds;
        const ids=scopeOf(latest).filter(id=>previousScope.includes(id)&&registered.includes(id)&&(!directed?.length||directed.includes(id)));
        if(!ids.length)continue;
        const previous=preflightErrors(prior);
        for(const error of errors){
            for(const old of previous){
                if(old.code!==error.code||old.message!==error.message)continue;
                const affected=ids.filter(id=>(!Array.isArray(error.requirementIds)||error.requirementIds.includes(id))&&
                    (!Array.isArray(old.requirementIds)||old.requirementIds.includes(id)));
                if(affected.length)return {priorRevision:prior.revision,currentRevision:latest.revision,rule:error.message,
                    previousDirection:review.advice.nextAction,requirementIds:affected};
            }
        }
    }
}

export function validateRecoveryChange(repeat:ReturnType<typeof repeatedPreflightAfterReplan>,advice:LiveAdvice,registered:string[]){
    if(!repeat)return;
    if(advice.action!=='replan'||(!advice.browserRetry&&!advice.observation&&advice.nextAction.trim()===repeat.previousDirection.trim()))
        throw Error('The same preflight rule failed after this direction. Choose a different recovery.');
    if(advice.owner==='executor')return;
    if(advice.owner!=='verifier'&&!advice.observation)throw Error('Address verification recovery to the verifier so the planning role receives the direction.');
    if(registered.length>1&&!(advice.verificationRequirementIds?.length===1&&repeat.requirementIds.includes(advice.verificationRequirementIds[0])))
        throw Error('Bind the next diagnostic to one affected registered requirement via structured target.verificationRequirementIds.');
}

export function makeLiveRequest(s:any,stage:string,issue:LiveIssue):LiveRequest {
    return {id:randomUUID(),...scope(s),verificationId:s.verificationId??'',revision:s.revision,stage,issue,proposal:short(s.pendingDecision?.request)};
}

function issueKey(r:LiveRequest){
    return createHash('sha256').update(JSON.stringify([r.runId,r.candidateId,r.contractDigest,r.environment,r.issue])).digest('hex');
}

function delegationKey(request:LiveRequest,proposal:string){
    return issueKey({...request,issue:{...request.issue,detail:request.issue.detail+'\n'+proposal}});
}

export function adviceTargets(request:LiveRequest,state:any):string[]{
    return [...new Set<string>([...(state.acceptanceContract?.requirements??[]).map((r:any)=>r.id),...request.issue.evidenceIds,
        request.stage].filter(id=>typeof id==='string'&&id.trim()))];
}
const instructionFields=['guidance','nextAction','expectedObservation','ifContradicted'] as const;
const owners=['controller','executor','verifier'];
const instruction={type:'string',minLength:1,maxLength:320};
export function liveSchema(targets:string[],registered:string[]=[],canObserve=false,requireRetry=false){
    // Extend a required field with a strict object variant. The original wire format stays valid.
    const target={type:'string',enum:targets};
    const scoped={type:'object',additionalProperties:false,required:['target','verificationRequirementIds'],properties:{
        target,verificationRequirementIds:{type:'array',minItems:1,maxItems:registered.length-1,items:{type:'string',enum:registered}}
    }};
    const variants:object[]=[target];
    if(registered.length>1)variants.push(scoped);
    if(canObserve&&registered.length)variants.push({type:'object',additionalProperties:false,required:['target','verificationRequirementIds','observation'],properties:{
        target,verificationRequirementIds:{type:'array',minItems:1,maxItems:registered.length,items:{type:'string',enum:registered}},observation:candidateObservationSpecSchema
    }});
    const field={type:'string',maxLength:1024};
    const step={type:'object',additionalProperties:false,required:['action','selector','value','expected'],properties:{action:field,selector:field,value:field,expected:field}};
    const timedStep={...step,required:[...step.required,'timeoutMs'],properties:{...step.properties,timeoutMs:{type:'integer',minimum:1}}};
    const retryProbe={
        type:'object',additionalProperties:false,required:['diagnosticId','steps'],
        properties:{diagnosticId:{type:'string'},steps:{type:'array',minItems:1,maxItems:24,items:{anyOf:[step,timedStep]}}}
    };
    const browserRetry={anyOf:[{type:'null'},retryProbe,{...retryProbe,required:[...retryProbe.required,'sourceCheck'],
        properties:{...retryProbe.properties,sourceCheck:field}}]};
    return {type:'object',additionalProperties:false,required:['action','owner','target',...instructionFields,'evidenceRefs',...(requireRetry?['browserRetry']:[])],properties:{
        ...(requireRetry?{browserRetry}:{}),action:{type:'string',enum:['continue','replan']},owner:{type:'string',enum:owners},target:variants.length>1?{anyOf:variants}:target,
        guidance:instruction,nextAction:instruction,expectedObservation:instruction,ifContradicted:instruction,
        evidenceRefs:{type:'array',minItems:1,maxItems:12,items:{type:'string'}}
    }};
}
/** At a write handoff the Controller has already selected the executor. The reviewer
 * supplies objections to that exact proposal. Scheduling later checks is a separate decision. */
export function delegationReviewSchema(targets:string[]){
    const {target,guidance,nextAction,expectedObservation,ifContradicted,evidenceRefs}=liveSchema(targets).properties;
    return {type:'object',additionalProperties:false,
        required:['blockingDiscrepancy','target',...instructionFields,'evidenceRefs'],
        properties:{blockingDiscrepancy:{anyOf:[{type:'null'},instruction]},target,guidance,nextAction,expectedObservation,ifContradicted,evidenceRefs}};
}

export function delegationAdvice(raw:any,targets:string[]):LiveAdvice{
    if(!raw||!Object.hasOwn(raw,'blockingDiscrepancy')||typeof raw.target!=='string'||
        ['owner','action','verificationRequirementIds','observation'].some(key=>Object.hasOwn(raw,key)))
        throw Error('Review the pending delegation itself and identify any blocking discrepancy.');
    const {blockingDiscrepancy,...fields}=raw;
    if(blockingDiscrepancy===null)return checkLiveAdvice({...fields,action:'continue',owner:'executor'},targets);
    if(typeof blockingDiscrepancy!=='string'||!blockingDiscrepancy.trim()||blockingDiscrepancy.length>instruction.maxLength)
        throw Error('Identify the concrete discrepancy that prevents this delegation from proceeding.');
    return checkLiveAdvice({...fields,guidance:blockingDiscrepancy,action:'replan',owner:'controller'},targets);
}

export function checkLiveAdvice(raw:any,targets:string[],registered:string[]=[],canObserve=false):LiveAdvice{
    const structured=raw?.target&&typeof raw.target==='object';
    if(structured&&(!Array.isArray(raw.target.verificationRequirementIds)||!raw.target.verificationRequirementIds.length||
        Object.keys(raw.target).some(key=>!['target','verificationRequirementIds','observation'].includes(key))||raw.verificationRequirementIds!==undefined||raw.observation!==undefined))
        throw Error('Invalid structured live verification target');
    const target=structured?raw.target.target:raw?.target;
    const proposal=structured?raw.target:raw;
    if(proposal?.observation!==undefined&&!canObserve)throw Error('A live observation requires a bound candidate and contract');
    const observation=proposal?.observation===undefined?undefined:validateCandidateObservationSpec(proposal.observation);
    const ids=observation?validateObservationRequirementIds(proposal.verificationRequirementIds,registered):
        checkedVerificationScope(proposal?.verificationRequirementIds,registered);
    if(ids&&(raw.action!=='replan'||raw.owner==='executor'))throw Error('A scoped verification directive requires replanning by Controller or Verifier');
    if(!raw||!['continue','replan'].includes(raw.action)||!owners.includes(raw.owner)||!targets.includes(target))
        throw Error('Live advice needs a decision, an authorized owner and a target from this handoff');
    const phrases=new Set<string>();
    for(const field of instructionFields){
        const value=raw[field];
        if(typeof value!=='string'||!value.trim()||value.length>instruction.maxLength)
            throw Error('Live advice needs a concise, nonempty '+field);
        if(/\[[^\]]*\]\(/.test(value))throw Error('Put citations in evidenceRefs only: '+field);
        const phrase=value.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'');
        if(!phrase||phrases.has(phrase))throw Error('Live advice must distinguish the finding, action, observation and alternative: '+field);
        phrases.add(phrase);
    }
    if(!Array.isArray(raw.evidenceRefs)||!raw.evidenceRefs.length||raw.evidenceRefs.length>12||
        raw.evidenceRefs.some((ref:unknown)=>typeof ref!=='string'||!ref.trim()||ref.length>2048))throw Error('Live advice needs original evidence file references');
    const probe=raw.browserRetry;
    if(probe!=null&&(raw.action!=='replan'||raw.owner!=='verifier'||observation||typeof probe.diagnosticId!=='string'||
        !Array.isArray(probe.steps)||!probe.steps.length||probe.steps.length>24||JSON.stringify(probe).length>12000))
        throw Error('Invalid verifier recovery example');
    return {action:raw.action,owner:raw.owner,target,...(probe?{browserRetry:probe}:{}),...(ids?{verificationRequirementIds:ids}:{}),...(observation?{observation}:{}),guidance:raw.guidance.trim(),nextAction:raw.nextAction.trim(),
        expectedObservation:raw.expectedObservation.trim(),ifContradicted:raw.ifContradicted.trim(),evidenceRefs:[...new Set<string>(raw.evidenceRefs)]};
}

export function stalledBrowserRoutes(paths:DiagnosticFailurePath[],repeat:ReturnType<typeof repeatedPreflightAfterReplan>){
    return paths.filter(f=>repeat?.requirementIds.some(id=>f.requirementIds.includes(id))||paths.some(other=>
        other.verificationId!==f.verificationId&&other.digest===f.digest&&other.requirementIds.some(id=>f.requirementIds.includes(id))));
}

export function validateBrowserRecovery(paths:DiagnosticFailurePath[],advice:LiveAdvice){
    if(!paths.length)return;
    if(advice.action!=='replan')throw Error('Choose a concrete recovery for the repeated browser failure.');
    if(advice.observation||advice.owner==='executor')return;
    const probe=advice.browserRetry;
    const ids=advice.verificationRequirementIds??[advice.target];
    const matches=paths.filter(f=>f.verificationId===probe?.diagnosticId&&f.requirementIds.some(id=>ids.includes(id))&&
        (!probe?.sourceCheck||f.checkId===probe.sourceCheck));
    if(new Set(matches.map(f=>f.entry)).size>1)throw Error('Select the failed offline entry by its listed sourceCheck.');
    const prior=matches[0];
    if(!prior||!probe)throw Error('Another verifier retry needs concrete corrected browser steps bound to the failed diagnostic.');
    const errors:string[]=[];
    validateBrowserSteps(probe.steps,(step,message)=>errors.push('browserRetry.steps['+(step-1)+']: '+message),true);
    if(errors.length)throw Error('Invalid recovery step: '+errors.join('\n'));
    const last=probe.steps.at(-1)!;
    if(!last.action.startsWith('assert')&&!['captureText','capturePixels'].includes(last.action))
        throw Error('Show the new observable result of the recovery steps.');
    for(const failure of paths.filter(f=>f.entry===prior.entry)){
        const steps=probe.steps.map((s,i)=>({...s,timeoutMs:s.timeoutMs??failure.stepTimeouts[i]}));
        const check={method:'browser',id:'retry',requirementIds:ids,service:{file:prior.entry},timeoutMs:prior.timeoutMs,steps};
        rejectRepeatedPaths({checks:[check]},[{...failure,digest:failure.probeDigest}]);
    }
    return {entry:prior.entry,requirementId:ids.find(id=>prior.requirementIds.includes(id))!};
}

export function describeLiveAdvice(a:LiveAdvice){
    return [`${a.owner} → ${a.target}`,...(a.browserRetry?['Reviewed browser steps: '+JSON.stringify(a.browserRetry)]:[]),...(a.observation?['observe='+JSON.stringify(a.observation)]:[]),...(a.verificationRequirementIds?.length?['verificationRequirementIds='+JSON.stringify(a.verificationRequirementIds)]:[]),`依据：${a.guidance}`,`下一步：${a.nextAction}`,
        `预期观察：${a.expectedObservation}`,`若不符：${a.ifContradicted}`].join(' · ');
}

/** Only expose the immutable submission belonging to the call under observation. */
export async function pollSubmission(request:LiveRequest,state:any){
    if(request.stage!=='poll'||!inLiveScope(request,state)||state.pendingDecision?.kind!=='verify')return;
    const role=request.issue.evidenceIds.find(id=>/^\d+-(verifier|checker-review)$/.test(id));
    if(!role)return;
    const number=Number(role.split('-')[0]);
    const calls=state.calls??[];
    const call=role.endsWith('-verifier')
        ?calls.find((c:any)=>c.dir===path.join(state.root,'calls',role))
        :calls.findLast((c:any)=>c.role==='verifier'&&typeof c.dir==='string'&&parseInt(path.basename(c.dir),10)<number);
    const receipt=call?.submittedPlan;
    if(call?.role!=='verifier'||!receipt||receipt.candidateId!==state.candidateId||receipt.contractDigest!==request.contractDigest||
        receipt.environment!==request.environment||receipt.ref!==path.join(call.dir,'plan-artifact.json'))return;
    const name=path.basename(call.dir);
    if(!/^\d+-verifier$/.test(name)||path.resolve(call.dir)!==path.join(path.resolve(state.root),'calls',name)||
        await fs.realpath(call.dir)!==path.join(await fs.realpath(state.root),'calls',name))return;
    const bytes=await readBoundedArtifact(call.dir,'plan-artifact.json',2*1024*1024);
    if(createHash('sha256').update(bytes).digest('hex')!==receipt.sha256)throw Error('Submitted verifier draft changed');
    const plan=JSON.parse(bytes);
    if(role.endsWith('-checker-review')){
        const review=calls.find((c:any)=>c.dir===path.join(state.root,'calls',role));
        const active=state.activity;
        const reviewing=active?.phase==='checker-review'&&active.call===number;
        if(!review&&!reviewing)return;
        const reviewedDigest=review?.reviewPlanDigest??(reviewing?active.reviewPlanDigest:undefined);
        if(reviewedDigest&&createHash('sha256').update(JSON.stringify(plan)).digest('hex')!==reviewedDigest)return;
    }
    try{return {ref:receipt.ref,requirementIds:plan.checks.flatMap((c:any)=>c.requirementIds),issues:planPreflight(plan)};}
    catch{return;} // A malformed submission still goes through normal worker-side rejection.
}

/** A timer can diagnose an earlier rejection while the worker is reviewing its replacement. */
export async function supersededDraftHold(result:LiveResult,state:any){
    const {request,advice}=result;
    if(advice.action!=='replan'||request.stage!=='poll')return false;
    const issues=preflightErrors(state.history?.findLast((h:any)=>h.decision?.kind==='verify'&&h.revision<request.revision&&
        h.decision.candidateId===state.candidateId)??{});
    if(!issues.length)return false;
    const submission=await pollSubmission(request,state);
    if(!submission||!issues.some(i=>!i.requirementIds?.length||i.requirementIds.some(id=>submission.requirementIds.includes(id))))return false;
    if(advice.evidenceRefs.some(ref=>ref===submission.ref||ref.startsWith(submission.ref+':')))return false;
    const current=submission.issues.filter(i=>i.severity==='error');
    const category=(message:string)=>message.split(': setupFixture.value')[0];
    return !issues.some(old=>current.some(i=>i.code===old.code&&category(i.message)===category(old.message)));

}

function currentReview(result:LiveResult|undefined,state:any,stage:string):result is LiveResult {
    if(!result?.advice.nextAction||!inLiveScope(result.request,state))return false;
    const r=result.request;
    if(r.stage==='poll'&&state.calls?.some((c:any)=>c.recoveryDecision&&typeof c.dir==='string'&&
        r.issue.evidenceIds.includes(path.basename(c.dir))))return false;
    if(r.revision!==state.revision&&r.revision+1!==state.revision)return false;
    const latest=state.history?.at(-1);
    if(result.advice.observation&&latest?.decision?.kind==='observe'&&latest.revision>=r.revision)return false;
    if(result.advice.action==='replan'&&latest?.decision?.kind==='inspect'&&latest.result?.files&&latest.revision>=r.revision)return false;
    if(r.verificationId===(state.verificationId??''))return true;
    // verify clears the published report before it asks for a plan. Only carry advice for its actual baseline.
    return stage==='verifier'&&state.pendingDecision?.kind==='verify'&&!state.verificationId&&
        state.history?.findLast((h:any)=>h.result?.verificationId)?.result.verificationId===r.verificationId;
}

// Only an actual hold can carry a structured direction into the next revision. Do
// not infer a scope from prose or treat an old successful diagnostic as a new hold.
function currentReplanReceipt(state:any):LiveResult|undefined{
    const previous=state.history?.at(-1);
    const receipt=state.liveReviews?.findLast(({result:r}:{result:LiveResult})=>{
        if(!currentReview(r,state,'controller'))return false;
        return r.request.revision===state.revision||(previous?.revision===r.request.revision&&
            typeof previous.result?.error==='string'&&previous.result.error.endsWith(' Evidence: '+r.ref));
    })?.result as LiveResult|undefined;
    return receipt?.advice.action==='replan'&&receipt.request.stage!=='action:delegate'?receipt:undefined;
}

/** Keep explicit work orders independent of rotating advisory history. */
export function recordSupervisorOrder(state:any,result:LiveResult){
    if(result.request.stage==='action:delegate'||!result.ref||result.advice.action!=='replan'||
        !state.candidateId||!inLiveScope(result.request,state))return;
    const {owner,observation,verificationRequirementIds}=result.advice;
    if(result.advice.browserRetry||observation||verificationRequirementIds?.length||(result.request.stage.startsWith('controller')&&owner==='executor')){
        const pending=pendingSupervisorOrder(state);
        // A scope-only direction adds no replacement operations for an approved probe.
        if(pending?.advice.browserRetry&&!observation&&owner!=='executor'&&!result.advice.browserRetry&&
            verificationRequirementIds?.includes(pending.advice.browserRetry.requirementId??pending.advice.target))return;
        if(observation&&pending?.advice.browserRetry)state.browserRetryAfterObservation=pending;
        else if(!observation)delete state.browserRetryAfterObservation;
        state.supervisorOrder=result;
    }
}

export function pendingSupervisorOrder(state:any):LiveResult|undefined{
    const order=outstandingOrder(state,state.supervisorOrder);
    if(order)return order;
    if(state.supervisorOrder?.advice.observation)return outstandingOrder(state,state.browserRetryAfterObservation);
}

function outstandingOrder(state:any,order:LiveResult|undefined):LiveResult|undefined{
    if(!order||order.request.stage==='action:delegate'||!inLiveScope(order.request,state)||order.request.revision>state.revision)return;
    const ids=order.advice.verificationRequirementIds??[];
    for(const entry of state.history??[]){
        if(entry.revision<order.request.revision)continue;
        if(entry.result?.candidateId&&entry.result.candidateId!==order.request.candidateId)return;
        if(order.advice.observation&&entry.decision?.authorization?.supervisorRef===order.ref&&
            entry.result?.purpose==='OBSERVATION'&&['OBSERVED','UNAVAILABLE'].includes(entry.result.state))return;
        if(order.advice.browserRetry?.entry){
            if(entry.result?.browserRetryReceipt?.supervisorRef===order.ref)return;
            continue;
        }
        if(order.advice.browserRetry&&!ids.length&&entry.decision?.authorization?.supervisorRef===order.ref&&entry.result?.verificationId)return;
        if(order.advice.observation||!ids.length)continue;
        const report=entry.result;
        if(report?.purpose==='DIAGNOSTIC'&&['DIAGNOSTIC_PASS','DIAGNOSTIC_FAIL'].includes(report.status)&&
            report.candidateId===order.request.candidateId&&report.contractDigest===order.request.contractDigest&&
            (!report.environment||report.environment===order.request.environment)&&
            ids.every(id=>report.requirementIds?.includes(id)&&report.observations?.some((o:any)=>o.required&&
                o.requirementIds?.includes(id)&&['PASS','FAIL'].includes(o.status))))return;
    }
    return order;
}

export function supervisorVerificationDecision(state:any):RunDecision|undefined {
    const order=pendingSupervisorOrder(state);
    if(!order||order.advice.observation||order.advice.owner==='executor'||!state.stopConfirmed||state.status!=='RUNNING'||
        state.history?.some((entry:any)=>entry.decision?.authorization?.supervisorRef===order.ref))return;
    const ids=checkedVerificationScope(order.advice.verificationRequirementIds,registeredVerificationIds(state));
    if(!ids&&!(registeredVerificationIds(state).length===1&&order.advice.browserRetry))return;
    return {kind:'verify',origin:'supervisor-authorized-verification',basedOnRevision:state.revision,
        diagnosticGap:order.advice.expectedObservation,reason:order.advice.guidance,request:order.advice.nextAction+(order.advice.browserRetry?' Reviewed recovery steps: '+JSON.stringify(order.advice.browserRetry):''),evidenceRefs:order.advice.evidenceRefs,
        expectedObservation:order.advice.expectedObservation,candidateId:state.candidateId,verificationId:'',
        session:'fresh',taskView:null,onSuccess:'return',reuseVerificationId:'',verificationRequirementIds:ids,
        authorization:{supervisorRef:order.ref,supervisorRevision:order.request.revision,contractDigest:order.request.contractDigest,environment:order.request.environment}};
}

export function supervisorRequiresImplementation(state:any){
    const order=pendingSupervisorOrder(state);
    if(order)return order.advice.owner==='executor';
    const receipt=currentReplanReceipt(state);
    return receipt?.advice.owner==='executor'&&receipt.request.issue.kind==='rejected-verify'&&
        receipt.request.stage.startsWith('controller')&&Boolean(repeatedPreflightAfterReplan(state));
}

export function currentVerificationDirective(state:any):string[]|undefined{
    const advice=(pendingSupervisorOrder(state)??currentReplanReceipt(state))?.advice;
    if(!advice?.observation)return checkedVerificationScope(advice?.verificationRequirementIds,registeredVerificationIds(state));
}

/** The worker can perform this exact read without another model choosing an equivalent action. */
export function supervisorObservationDecision(state:any):Extract<RunDecision,{kind:'observe'}>|undefined {
    const receipt=pendingSupervisorOrder(state)??currentReplanReceipt(state);
    if(!receipt?.advice.observation||!receipt.ref||!state.stopConfirmed||state.status!=='RUNNING'||
        !state.candidateId||!state.acceptanceContract?.digest)return;
    const advice=receipt.advice;
    if(advice.owner==='executor'||state.history?.some((h:any)=>h.decision?.authorization?.supervisorRef===receipt.ref))return;
    return {kind:'observe',basedOnRevision:state.revision,origin:'supervisor-authorized-observation',
        reason:advice.guidance,request:advice.nextAction,evidenceRefs:[...advice.evidenceRefs],expectedObservation:advice.expectedObservation,
        candidateId:state.candidateId,verificationId:'',session:'fresh',taskView:null,onSuccess:'return',reuseVerificationId:'',
        observation:validateCandidateObservationSpec(advice.observation),
        verificationRequirementIds:validateObservationRequirementIds(advice.verificationRequirementIds,registeredVerificationIds(state)),
        authorization:{supervisorRef:receipt.ref,supervisorRevision:receipt.request.revision,
            contractDigest:receipt.request.contractDigest,environment:receipt.request.environment}};
}

// Only the owning worker reads advice into run state. The attempt directory is outside all task workspaces.
export function liveHandoff(directory:string,heartbeatMs=900000):Handoff {
    return async(state,stage,explicit,signal,deadline,save)=>{
        if(!state.stopConfirmed)throw Error('STOP_UNCONFIRMED before supervised handoff');
        // The owning Supervisor already selected this read. A second consultation can reissue the same hold.
        const directedRead=stage==='action:observe'&&state.pendingDecision?.origin==='supervisor-authorized-observation';
        const directedCheck=stage==='action:verify'&&state.pendingDecision?.origin==='supervisor-authorized-verification';
        if(directedRead||directedCheck){
            const authorized=directedRead?supervisorObservationDecision(state):supervisorVerificationDecision(state);
            if(!authorized||JSON.stringify(authorized)!==JSON.stringify(state.pendingDecision))
                throw Error('Stale Supervisor work authorization');
            return '';
        }
        // These roles collect or judge evidence for an already authorized operation.
        // Deliver navigation references without letting an earlier hold preempt the independent observation.
        if(['coverage','semantic','semantic-references','candidate-readiness','checker-review','scope-audit'].includes(stage)){
            const notice=await optionalLive<LiveResult>(path.join(directory,'live-notice.json'));
            const results:LiveResult[]=(state.liveReviews??[]).map((entry:any)=>entry.result);
            if(notice)results.push(notice);
            const current=results.filter(r=>currentReview(r,state,stage));
            if(!current.length)return '';
            const root=await fs.realpath(state.root);
            const roots=[path.join(root,'candidates',state.candidateId??'','source'),path.join(root,'verifications')];
            const diagnostics=['coverage','semantic','semantic-references'].includes(stage)?await publishedDiagnosticReports(state.root,state):[];
            const refs=current.flatMap(r=>r.advice.evidenceRefs).filter(ref=>diagnostics.includes(ref)||roots.some(dir=>path.resolve(ref).startsWith(dir+path.sep)));
            return refs.length?'Independently inspect the authorized original evidence for your role. Supervisor navigation references: '+JSON.stringify([...new Set(refs)]):'';
        }
        const prior=handoffIssue(state);
        const auditedStart=!state.repo&&!state.candidateId&&state.scopeAudit?.accepted&&
            state.scopeAudit.contractDigest===state.acceptanceContract?.digest&&state.durableCheckpoint?.files&&
            !Object.keys(state.durableCheckpoint.files).length&&!state.history?.length;
        const issue=explicit??prior??(stage==='action:delegate'&&!auditedStart?{kind:'proposed-write',detail:'Check the proposed change against the original scope before the executor starts.',evidenceIds:[]}:undefined);
        let result:LiveResult|undefined;
        // Carry the reason for the hold through replanning. A new write or flagged plan still gets its own review.
        const lastError=state.history?.at(-1)?.result?.error;
        if(stage!=='action:delegate'&&!explicit&&typeof lastError==='string'&&lastError.startsWith('Error: SUPERVISOR_REPLAN:')){
            result=state.liveReviews?.findLast(({result:r}:any)=>currentReview(r,state,stage)&&r.advice.action==='replan'&&
                lastError.endsWith(' Evidence: '+r.ref))?.result;
        }
        if(stage==='executor'&&!explicit&&state.pendingDecision?.kind==='delegate'){
            result=state.liveReviews?.findLast(({key,result:r}:any)=>r.request.stage==='action:delegate'&&r.advice.action==='continue'&&
                r.request.revision===state.revision&&key===delegationKey(r.request,state.pendingDecision.request)&&currentReview(r,state,stage))?.result;
        }
        if(issue&&!result){
            const request=makeLiveRequest(state,stage,issue);
            // A concrete proposed write after a failure merits its own check, even if the Controller saw the diagnosis.
            const key=stage==='action:delegate'?delegationKey(request,state.pendingDecision?.request??''):issueKey(request);
            result=state.liveReviews?.findLast((entry:any)=>entry.key===key&&currentReview(entry.result,state,stage)&&
                (stage!=='role-recovery'||entry.result.request.revision===state.revision))?.result;
            if(!result){
                await save();
                await atomic(path.join(directory,'live-request.json'),request);
                const reply=path.join(directory,'live-answer-'+request.id+'.json');
                let nextHeartbeat=Date.now()+heartbeatMs;
                for(;;){
                    signal.throwIfAborted();
                    if(Date.now()>=deadline)throw Error('Deadline waiting for live supervisor');
                    const response=await optionalLive<{result?:LiveResult;error?:string}>(reply);
                    if(response){
                        if(response.error)throw Error('Live supervisor review failed: '+response.error);
                        result=response.result;
                        if(!result||result.request.id!==request.id||!inLiveScope(result.request,state)||
                            result.request.revision!==state.revision||result.request.stage!==stage||result.request.verificationId!==request.verificationId||
                            issueKey(result.request)!==issueKey(request))throw Error('Stale live supervisor reply');
                        result.advice=checkLiveAdvice(result.advice,adviceTargets(request,state),registeredVerificationIds(state),Boolean(request.candidateId&&request.contractDigest));break;
                    }
                    if(Date.now()>=nextHeartbeat){
                        const heartbeat=await fs.stat(path.join(directory,'progress.json'));
                        if(Date.now()-heartbeat.mtimeMs>=heartbeatMs)throw Error('Live supervisor heartbeat expired before handoff');
                        nextHeartbeat=Date.now()+heartbeatMs;
                    }
                    await delay(100,undefined,{signal});
                }
                recordSupervisorOrder(state,result);
                state.liveReviews=[...(state.liveReviews??[]).slice(-15),{key,result}];await save();
            }
        }
        // The common recovery boundary consumes the persisted, scoped decision itself.
        if(stage==='role-recovery')return '';
        const notice=await optionalLive<LiveResult>(path.join(directory,'live-notice.json'));
        let recent=currentReview(notice,state,stage)?notice:undefined;
        if(recent&&await supersededDraftHold(recent,state)){
            if(state.lastLiveNotice!==recent.ref){state.lastLiveNotice=recent.ref;await save();}
            recent=undefined;
        }
        // A replan holds this proposed operation. A Controller seeing the finding can formulate a new decision.
        if(result?.advice.action==='replan'&&result.request.stage===stage&&!stage.startsWith('controller')&&
            (result.request.revision===state.revision||stage==='action:delegate'||explicit))
            throw new SupervisorReplan('SUPERVISOR_REPLAN: '+describeLiveAdvice(result.advice)+' Evidence: '+result.ref);
        const atAction=stage.startsWith('action:')||stage==='executor'||stage==='verifier';
        if(recent&&state.lastLiveNotice!==recent.ref&&(stage.startsWith('controller')||atAction)){
            state.lastLiveNotice=recent.ref;
            if(recent.request.revision===state.revision)recordSupervisorOrder(state,recent);
            state.liveReviews=[...(state.liveReviews??[]).slice(-15),{key:'poll:'+recent.request.id,result:recent}];
            await save();
            if(recent.advice.action==='replan'&&atAction)
                throw new SupervisorReplan('SUPERVISOR_REPLAN: '+describeLiveAdvice(recent.advice)+' Evidence: '+recent.ref);
        }
        const controller=stage.startsWith('controller');
        const forRole=(r:LiveResult)=>controller||r.advice.owner===stage;
        const last=state.liveReviews?.findLast(({result:r}:any)=>currentReview(r,state,stage)&&forRole(r))?.result as LiveResult|undefined;
        const items:LiveResult[]=result?[result]:[];
        if(recent&&recent.ref!==result?.ref)items.push(recent);
        const applicable=items.filter(forRole);
        if(!applicable.length&&last)applicable.push(last);
        const order=pendingSupervisorOrder(state);
        if(order&&(controller||order.advice.owner===stage)&&!applicable.some(r=>r.ref===order.ref))applicable.push(order);
        if(!applicable.length)return '';
        const instruction=controller?'Address the recommendation in the next decision or cite contrary evidence and explain the alternative.':
            stage==='verifier'?'Turn the discriminating observation into a check in the plan and derive its expectation from the original contract.':
            'Apply this direction within the delegated objective and report what you actually observed.';
        return 'Supervisor handoff. '+instruction+'\n'+
            applicable.map(({advice:a})=>describeLiveAdvice(a)+' Evidence: '+JSON.stringify(a.evidenceRefs)).join('\n');
    };
}
