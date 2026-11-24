import {newRouter,routeBinding,beginRoute,switchRoute,recordRouteEvent,writerDidNotAct,serviceFault} from '../agents/role-router.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {planEnvironment} from '../acceptance/plan-reuse.js';
import type {PlanIssue} from '../acceptance/plan-preflight.js';
import {probeScopedTools} from '../backends/codex.js';
import type {InventoryProbe} from '../agents/native-tools.js';
import {getBackend} from '../backends/backend.js';
import {prepareRoleCall,readRoleOutput} from '../agents/role-runner.js';
import type {BackendId} from '../backends/types.js';
import {spawnSupervised} from '../runtime/process-scope.js';
import {monitorOwned} from '../runtime/process.js';
import {digest,fileIdentity,fileManifest,sameFiles} from '../workspace/project.js';
import {registeredVerificationIds} from './verification-scope.js';
import {pendingSupervisorOrder,repeatedPreflightAfterReplan,validateRecoveryChange,supervisionHistory,adviceTargets,checkLiveAdvice,liveSchema,optionalLive,publishedDiagnosticReports,type LiveRequest} from './supervisor-live.js';
import {runtimeRepairChanges,supervisorDecision,supervisorEvidenceRefs} from './supervisor-policy.js';
import {atomic} from './run.js';
import {currentCandidateObservations,readableObservationReports} from './decision-context.js';
import {runtimeInspection} from './inspection.js';
import {watchSupervisorCall} from './supervisor-watchdog.js';

export const canonicalRuntime=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
/** Select the archived source that actually produced the historical verification. */
export async function archivedVerificationRuntime(state:any,verificationId:string,backend:BackendId,model:string|null,environmentDigest:string){
    if(!/^\d+-\d+$/.test(verificationId))throw Error('Invalid historical verification ID');
    const report=state.history.find((entry:any)=>entry.result?.verificationId===verificationId&&
        entry.result?.candidateId===state.candidateId)?.result;
    const record=state.planRecords?.find((item:any)=>item.verificationId===verificationId&&item.candidateId===report?.candidateId&&
        item.planDigest===report.planDigest&&item.contractDigest===report.contractDigest);
    if(!report?.observations?.some((observation:any)=>observation.required&&observation.status==='FAIL')||!record)
        throw Error('Historical verification has no bound required failure on the current candidate');
    const suffix='-'+environmentDigest+(model?'-'+digest(model):'');
    const version=state.productVersions?.find(({id}: {id:string})=>/^[a-f0-9]{64}$/.test(id)&&
        planEnvironment(id,'codex-native-v1',backend)+suffix===record.environment);
    if(!version)throw Error('No archived CLI matches the recorded verification environment');
    const runtime=path.join(state.root,'product-versions',version.id);
    const source=path.join(runtime,'src');
    if(await fs.realpath(source)!==source||
        !isDeepStrictEqual((await fs.readdir(runtime)).sort(),['manifest.json','src']))
        throw Error('Archived CLI escaped its recorded source directory');
    const files=await fileManifest(source);
    const entries=await fs.readdir(source,{recursive:true,withFileTypes:true});
    if(entries.some(entry=>!entry.isDirectory()&&(!entry.isFile()||
        !Object.hasOwn(files,path.relative(source,path.join(entry.parentPath,entry.name)))))||
        digest(JSON.stringify(files))!==version.id||!Object.hasOwn(files,'orchestration/supervisor-worker.ts'))
        throw Error('Archived CLI differs from its recorded source manifest');
    return runtime;
}
type SupervisorSwitch={id:string;kind:string;from:ReturnType<typeof routeBinding>;to:ReturnType<typeof routeBinding>;category:string;receipt:string};
type RoutingContext={pending:{pendingSupervisorSwitch?:SupervisorSwitch};router:ReturnType<typeof newRouter>;state:any;root:string;save:()=>Promise<void>};
export type SupervisorAgentInput={
    connection?:import('../backends/model-connection.js').ModelConnection;
    directory:string;work:string;readRoots:string[];prompt:string;schema:object;
    model?:string|null;backend:BackendId;deadline:number;signal:AbortSignal;write?:boolean;
    routing?:RoutingContext;callKind?:string;repairWriter?:BackendId;repairProvider?:string;
    stallMs?:number;maxMs?:number;
};
export async function supervisorAgent(input:SupervisorAgentInput) {
    const attempts=[],ctx=input.routing,kind=input.callKind??'supervisor-diagnosis';
    async function settlePendingSwitch(){
        const event=ctx?.pending.pendingSupervisorSwitch;
        if(!ctx||!event)return;
        await recordRouteEvent(ctx.root,ctx.router,'switch',event);
        switchRoute(ctx.router,event.to,true);
        delete ctx.pending.pendingSupervisorSwitch;await ctx.save();
    }
    await settlePendingSwitch();
    let route=ctx?routeBinding(ctx.router,kind,{environment:Boolean(ctx.state.environment?.names?.length),repairWriter:input.repairWriter,repairProvider:input.repairProvider}):undefined;
    // Each configured binding is tried at most once. Legacy read-only calls retain their retry.
    for(let attempt=1;attempt<=2;attempt++){
        input.signal.throwIfAborted();
        const dir=attempt===1?input.directory:path.join(input.directory,'retry-'+attempt);
        const before=ctx&&input.write?await fileManifest(input.work):undefined;
        const backend=getBackend(route?.backend??input.backend);
        const identity=ctx&&route?beginRoute(ctx.router,route,ctx.state):undefined;
        if(ctx&&identity){
            await recordRouteEvent(ctx.root,ctx.router,'call',identity);
            await ctx.save();
        }
        const prepared=await prepareRoleCall({role:'supervisor', directory:dir, work:input.work,
            prompt:input.prompt, connection:route?.connection?ctx?.router.policy.connections?.[route.connection]:input.connection,maxBudgetUsd:route?.maxBudgetUsd, outputSchema:input.schema, model:route?route.model:input.model??undefined,
            deadline:input.deadline, signal:input.signal, readRoots:input.readRoots,
            sandbox:input.write?'workspace-write':'read-only'});
        const {result,reason,receipt}=await watchSupervisorCall(prepared.request,timing=>prepared.execute(backend,timing),
            {stallMs:input.stallMs??900000,maxMs:input.maxMs??2700000});
        const category=(result.failure as {category?:string}|undefined)?.category;
        if(identity&&result.backend!==identity.backend)throw Error('Supervisor backend identity mismatch');
        attempts.push({route:identity,transport:result.transport,acp:result.acp,attempt,directory:dir,status:result.status,reportedCostUsd:result.reportedCostUsd,usage:result.usage,category,reason,receipt,stopConfirmed:result.stopConfirmed});
        await atomic(path.join(input.directory,'attempts.json'),attempts);
        if(!reason&&result.status==='GENERATED')return JSON.parse(await readRoleOutput(prepared,result.outputMessage));
        if(ctx&&route){
            if(reason||!['BLOCKED','ERROR'].includes(result.status)||!serviceFault(category)||!result.stopConfirmed||before&&(!writerDidNotAct(result)||!sameFiles(before,await fileManifest(input.work))))throw Error('Supervisor route stopped: '+(reason??category??result.status));
            const next=routeBinding(ctx.router,kind,{position:route.index+1,environment:Boolean(ctx.state.environment?.names?.length),repairWriter:input.repairWriter,repairProvider:input.repairProvider});
            ctx.pending.pendingSupervisorSwitch={id:identity!.id,kind,from:route,to:next,category:category!,receipt};
            await ctx.save();await settlePendingSwitch();route=next;continue;
        }
        const retryable=reason==='execution-stall'||reason==='call-deadline'||category==='NETWORK';
        if(attempt===1&&!input.write&&retryable&&Date.now()<input.deadline)continue;
        throw Error('Supervisor model '+(reason??category??result.status)+'; inspect '+receipt);
    }
    throw Error('Supervisor retry limit reached');
}

export async function diagnoseStoppedWorker(input:SupervisorAgentInput,directory:string,diagnosticFile:string,stopped:boolean,ask=supervisorAgent){
    let request=input;
    for(const correction of [false,true]){
        input.signal.throwIfAborted();
        let raw:unknown;
        try{
            raw=await ask(request);
            const decision=supervisorDecision(raw);
            await supervisorEvidenceRefs(decision.evidenceRefs,input.work,input.readRoots);
            return {decision,fallback:false};
        }catch(error){
            const invalidOutput=error instanceof SyntaxError||String(error)==='Error: Invalid supervisor decision';
            if(!invalidOutput&&(error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
            // An ENOENT before the model answered is a host/tool error, not a bad citation.
            if(raw===undefined&&!invalidOutput)throw error;
            await atomic(path.join(directory,correction?'rejected-correction.json':'rejected-diagnosis.json'),{decision:raw,error:String(error)});
            if(correction){
                if(!stopped)throw error;
                const evidenceRefs=await supervisorEvidenceRefs([diagnosticFile],input.work,input.readRoots,'file');
                return {fallback:true,decision:supervisorDecision({action:'resume',diagnosis:'两次诊断结果无法校验，已保留原始记录。',
                    nextRequest:'从宿主诊断和原候选核对下一项未完成的需求，保留已有验收证据。',
                    evidenceRefs,retrySealedPlanId:'',repairSuccessMarkers:false})};
            }
            request={...input,directory:path.join(directory,'diagnosis-correction'),prompt:input.prompt+
                '\nThe diagnosis failed validation. Inspect the actual authorized files and return a corrected decision. Error: '+String(error)+
                '\nPrior response (untrusted): '+JSON.stringify(raw)?.slice(0,3200)};
        }
    }
    throw Error('Diagnosis did not produce a decision');
}

function inventory(files:Record<string,string>){
    const names=Object.keys(files);
    return {contentDigest:digest(JSON.stringify(files)),fileCount:names.length,samplePaths:names.slice(0,32)};
}

async function handoffInventory(root:string,request:LiveRequest,state:any){
    const candidate=/^[a-f0-9]{64}$/.test(request.candidateId);
    const checkpoint=state.durableCheckpoint;
    if(!candidate&&(request.candidateId||!checkpoint||!/^[a-f0-9-]{36}$/.test(checkpoint.id)))return;
    const ref=path.join(await fs.realpath(root),...(candidate?['candidates',request.candidateId]:['checkpoints',checkpoint.id]),'manifest.json');
    const real=await fs.realpath(ref).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(!real)return;
    if(real!==ref)throw Error('Workspace inventory escaped its sealed location');
    const manifest=await optionalLive<any>(real);
    // Older candidate manifests stored the path/hash map directly.
    const wrapped=manifest?.files&&typeof manifest.files==='object';
    const files=wrapped?manifest.files:candidate?manifest:undefined;
    if(!files||typeof files!=='object'||Array.isArray(files)||!Object.values(files).every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}(?::x[01]{3})?$/.test(hash)))
        throw Error('Invalid sealed workspace inventory');
    const summary=inventory(files);
    if(candidate?summary.contentDigest!==request.candidateId||(wrapped&&manifest.candidateId&&manifest.candidateId!==request.candidateId):
        !checkpoint.files||!sameFiles(files,checkpoint.files))throw Error('Workspace inventory identity mismatch');
    return {...summary,ref,source:candidate?'sealed-candidate':'sealed-checkpoint',writerStopped:state.stopConfirmed===true};
}

/** Inspect the exact offline entry referenced by a rejected fixture step. */
export async function rejectedFixtureEvidence(root:string,state:any){
    const candidateId=state?.candidateId;
    if(typeof candidateId!=='string'||!/^[a-f0-9]{64}$/.test(candidateId))return;
    const action=state.history?.findLast((item:any)=>item.decision?.kind==='verify');
    if(action?.decision.candidateId!==candidateId||action.result?.status!=='ERROR')return;
    const error=action?.result?.error;
    if(typeof error!=='string'||error.length>65536)return;
    const detail=/^(?:Error: )?CHECKER_PLAN_INVALID: (\[.*\])$/.exec(error)?.[1];
    if(!detail)return;
    let issues:PlanIssue[];
    try{issues=JSON.parse(detail);}catch{return;}
    if(!Array.isArray(issues))return;
    const candidate=path.join(await fs.realpath(root),'candidates',candidateId);
    const manifestRef=path.join(candidate,'manifest.json');
    if(await fs.realpath(manifestRef).catch(()=>undefined)!==manifestRef)return;
    const manifest=await optionalLive<any>(manifestRef);
    const files=manifest?.files??manifest;
    if(!files||digest(JSON.stringify(files))!==candidateId)return;
    const source=path.join(candidate,'source');
    for(const issue of issues.slice(0,64)){
        const fixture=issue?.fixture;
        if(issue?.code!=='INVALID_BROWSER_STEP'||typeof fixture?.entry!=='string'||typeof fixture.selector!=='string')continue;
        const namespace=/^(?:window\.)?([A-Za-z][A-Za-z0-9_]*)\.[A-Za-z][A-Za-z0-9_]*$/.exec(fixture.selector)?.[1];
        if(!namespace)continue;
        const file=path.resolve(source,fixture.entry);
        const relative=path.relative(source,file);
        if(!file.startsWith(source+path.sep)||!Object.hasOwn(files,relative)||await fs.realpath(file).catch(()=>undefined)!==file)continue;
        const stat=await fs.stat(file);
        if(!stat.isFile()||stat.size>512*1024)continue;
        const bytes=await fs.readFile(file);
        if(files[relative]!==fileIdentity(bytes,stat.mode)&&files[relative]!==digest(bytes))continue;
        const assignment=new RegExp('^\\s*(?:window|globalThis)\\.'+namespace+'\\s*=(?!=|>)');
        const line=bytes.toString('utf8').split(/\r?\n/).findIndex(line=>assignment.test(line))+1;
        if(line)return {candidateId,check:issue.check,step:issue.step,selector:fixture.selector,
            requiredSelectorFormat:'__namespace.method',sourceRef:file,line};
    }
}

/** A fixture receipt confirms setup only. Replay the successful interaction with an observable assertion. */
export function fixtureReceiptRecovery(report:any,registered:string[]){
    if(report?.purpose!=='DIAGNOSTIC'||report.status!=='FAIL'||!Array.isArray(report.observations))return;
    const browser=report.observations.filter((row:any)=>row.method==='browser'&&row.status==='PASS');
    for(const row of report.observations){
        if(!row.required||row.method!=='command'||row.status!=='FAIL'||typeof row.stderr!=='string')continue;
        const producer=browser.find((check:any)=>check.observations?.some((step:any)=>
            step.action==='setupFixture'&&step.actual?.phase==='fixture-setup'&&typeof step.actual.hook==='string'&&
            row.stderr.includes(JSON.stringify({phase:'fixture-setup',hook:step.actual.hook}))));
        const target=row.requirementIds?.find((id:string)=>registered.includes(id)&&producer?.requirementIds?.includes(id));
        if(!target)continue;
        return {action:'replan',owner:'verifier',target,
            ...(registered.length>1?{verificationRequirementIds:[target]}:{}),
            guidance:'The browser interaction passed. The failed command printed a fixture setup receipt while checking application state. The receipt contains only the hook name and phase.',
            nextAction:'Reuse the relevant successful browser steps from the referenced report and execute them afresh. Prepare one scenario, perform the real input, then assert its independently expected visible result using assertText, captureText or a measured pixel change.',
            expectedObservation:'A fresh before/after observation demonstrates the selected requirement on the same candidate.',
            ifContradicted:'If the expected visible change fails with a proven precondition, return that concrete discrepancy to the Controller for implementation diagnosis.'};
    }
}

export async function diagnoseLiveHandoff(directory:string,root:string,request:LiveRequest,observed:any,
    options:Pick<SupervisorAgentInput,'routing'|'connection'|'backend'|'model'|'deadline'|'signal'|'stallMs'|'maxMs'>,ask=supervisorAgent){
    const index=path.join(directory,'context.json');
    const diagnosticReports=await publishedDiagnosticReports(root,observed);
    const observations=currentCandidateObservations(observed);
    const roots=[index,...diagnosticReports,...await readableObservationReports(root,observations)];
    if(/^[a-f0-9]{64}$/.test(request.candidateId))roots.push(path.join(root,'candidates',request.candidateId,'source'));
    const verifications=path.join(root,'verifications');
    if(await fs.stat(verifications).then(s=>s.isDirectory(),e=>{if(e.code==='ENOENT')return false;throw e;}))roots.push(verifications);
    const workspaceInventory=await handoffInventory(root,request,observed);
    if(workspaceInventory)roots.push(workspaceInventory.ref);
    const rejectedFixture=request.issue.kind==='rejected-verify'?await rejectedFixtureEvidence(root,observed):undefined;
    const repeatedPreflight=request.issue.kind==='rejected-verify'&&request.stage.startsWith('controller')
        ?repeatedPreflightAfterReplan(observed):undefined;
    let failedRole;
    if(request.issue.kind==='role-failure'){
        const [id]=request.issue.evidenceIds;
        const call=observed.calls?.[observed.pendingRoleReview-1];
        if(!id||!/^\d+-[\w-]+$/.test(id)||!call?.stopConfirmed||call.dir!==path.join(root,'calls',id)||
            call.recoveryIssue?.kind!=='role-failure'||call.recoveryIssue.evidenceIds[0]!==id||
            call.recoveryIssue.detail!==request.issue.detail||call.status==='GENERATED'&&!call.protocolError)
            throw Error('Role recovery request differs from the pending stopped call');
        const failure=JSON.parse(call.recoveryIssue.detail);
        if(failure.role!==call.role||failure.status!==(call.protocolError?'INVALID_OUTPUT':call.status)||typeof failure.category!=='string')
            throw Error('Role recovery facts differ from the stopped call');
        // The index exposes runtime-owned facts without granting access to the
        // role's transcript, process environment or unaccepted work directory.
        failedRole={id,role:call.role,status:call.status,category:failure.category,
            invalidOutput:Boolean(call.protocolError),
            protocolDiagnostic:call.role==='verifier'&&typeof call.protocolError==='string'?call.protocolError.slice(0,1400):undefined,
            repeatedProtocolFailure:call.repeatedProtocolFailure===true,proposedRecovery:failure.proposed,
            limitSeconds:call.limitSeconds,hasPlanDraft:Boolean(call.planDraft),
            unacceptedFragments:call.planFragments?{checks:call.planFragments.checks,sources:call.planFragments.sources}:undefined,
            stopConfirmed:call.stopConfirmed,nativeFailureCode:call.failure?.code,
            recentCalls:observed.calls.slice(-6).map((c:any)=>({role:c.role,status:c.status,protocolError:Boolean(c.protocolError),
                recovery:c.recoveryDecision?.action}))};
    }
    await fs.mkdir(directory,{recursive:true});
    await atomic(index,{request,originalRequest:observed.originalRequest,requirements:observed.acceptanceContract?.requirements,
        workspaceInventory,pendingOrder:pendingSupervisorOrder(observed),repeatedPreflight,supervisionHistory:supervisionHistory(observed),failedRole,rejectedFixture,diagnosticReports,observations,runtimeCapabilities:await runtimeInspection(observed,root),activity:observed.activity,proposedAction:observed.pendingDecision?{kind:observed.pendingDecision.kind,
            request:observed.pendingDecision.request,reason:observed.pendingDecision.reason,evidenceRefs:observed.pendingDecision.evidenceRefs}:null,
        recentActions:observed.history?.slice(-5).map((h:any)=>({revision:h.revision,kind:h.decision?.kind,
            objective:String(h.decision?.request??'').slice(0,900),verificationId:h.result?.verificationId,
            inspectedInventory:h.decision?.kind==='inspect'&&h.result?.files?inventory(h.result.files):undefined,
            status:h.result?.status,rejected:h.result?.rejected?.slice(0,3),error:String(h.result?.error??'').slice(0,500)}))});
    const work=path.join(directory,'work');
    const targets=adviceTargets(request,observed);
    if(request.issue.kind==='failed-diagnostic'&&request.stage.startsWith('controller')){
        const ref=diagnosticReports.find(file=>path.basename(path.dirname(file))===request.issue.evidenceIds[0]);
        const report=ref?await optionalLive<any>(ref):undefined;
        const advice=fixtureReceiptRecovery(report,registeredVerificationIds(observed));
        if(ref&&advice)return checkLiveAdvice({...advice,evidenceRefs:[ref]},targets,registeredVerificationIds(observed));
    }
    if(rejectedFixture&&!repeatedPreflight&&request.stage.startsWith('controller')){
        return checkLiveAdvice({
            action:'replan',owner:'controller',target:request.issue.evidenceIds[0],
            guidance:`The sealed offline entry assigns the namespace used in ${rejectedFixture.selector} on line ${rejectedFixture.line}. The verifier requires __namespace.method.`,
            nextAction:'Design a fresh check using real input and independent DOM or pixel observation. If deterministic setup is necessary, inspect the compatible hooks and delegate an implementation change if one is missing.',
            expectedObservation:'A new plan that passes preflight and exercises the original behavior with independent observations.',
            ifContradicted:'If setup is still needed, identify the exact compatible hook in the sealed entry before scheduling another verification.',
            evidenceRefs:[index,rejectedFixture.sourceRef]
        },targets);
    }
    const failedReport=request.issue.kind==='failed-check'?request.issue.evidenceIds.find(id=>/^\d+-\d+$/.test(id)):undefined;
    const failedDirectory=failedReport?await fs.realpath(path.join(verifications,failedReport)).catch(error=>{
        if(error.code!=='ENOENT')throw error;
    }):undefined;
    const prompt='Review this running task at the indicated handoff or watchdog warning. Read the original request, proposed operation and recorded outcomes at '+index+
        '. Inspect only the authorized immutable candidate and recorded evidence: '+JSON.stringify(roots)+
        '. workspaceInventory is the CLI-recorded immutable source manifest. A fileCount of zero is a completed observation of an empty project. Per-call inputs directories can change names while their content stays identical. Compare contentDigest across inventories. A stopped, initialized empty checkpoint is sufficient pre-state for an in-scope initial implementation; the requested deliverables and their eventual tests need not exist before implementation. During an active write the manifest describes only the last sealed state. At Controller planning boundaries a null proposedAction is normal. Use the inspectedInventory results when deciding what still needs inspection. '+
        (repeatedPreflight?'The repeatedPreflight record shows a rejected rule survived an earlier replan. Select a materially different replan. If the sealed evidence supports a candidate change, assign executor and cite its source. Otherwise assign verifier and bind exactly one affected registered requirement using a structured target when the registry has multiple requirements. Identify a different executable observation. ':'')+
        'At a controller boundary a replan addressed to executor holds verification until the candidate changes. A structured verifier scope schedules that diagnostic directly. A new actionable replan replaces the pendingOrder. Account for its expected observation and recorded effects before redirecting work. '+
        'Compare each previousDirection to its subsequent verification outcomes in supervisionHistory. When the same evidence is still missing, identify what will change before authorizing another retry. Replan if the proposed retry repeats a failed approach. An empty outcomes list means no matching verification was recorded. '+
        'Give directions the selected role can execute using runtimeCapabilities. Project inspect cannot read host paths. A preparation failure precedes all product checks; use its recorded cause, evidence and allowed recovery. If repeatInspection is true, choose a different next operation. Do not ask for an inspection that cannot provide the missing fact. '+
        'At a role-recovery handoff the worker is waiting before any local recovery. Inspect failedRole and the proposed recovery, and cite this context.json as the source of the stopped-call receipt. Continue authorizes that bounded policy only. A repeatedProtocolFailure has exhausted retries of the same request. Use protocolDiagnostic and propose a different verification approach when replanning. Choose replan to veto it and give the Controller a different evidence-producing next action. A role failure alone does not establish a product defect. '+
        (rejectedFixture?'The rejectedFixture fact links an incompatible selector to a direct assignment in the sealed offline entry. Cite its sourceRef and identify the interface mismatch. Do not invent a prefixed alias. Have the Controller select a check using real input and independent observation, or delegate a candidate fix if the original acceptance needs deterministic setup and no compatible hook exists. Preserve all acceptance requirements. ':'')+
        'For a failed check, establish the precondition from an independent observation before the operation. Derive the expected intermediate state by applying ALL relevant rules from the original request to that input, in order. Then compare that prediction with the recorded output. '+
        'When one operation changes a total in several ways, account for each change before predicting its net effect. Never use the observed final total or the mere fact that the output changed to decide which rule should have applied. If the pre-state is missing, specify how to capture it and give a conditional oracle instead of guessing a number. '+
        'Choose replan to hold the proposed operation or continue to allow it. Give useful direction for either decision. Name the next responsible role: controller for planning, executor for a grounded product change, verifier for designing an observation. '+
        'Use runtimeCapabilities.coverageRecovery.nextAction for the current verification when set. A fixed report needs a review using finalize. An evidence gap needs verify on the affected requirements. '+
        'When Verifier planning repeatedly times out before the first executed observation, prefer one replan target {target,verificationRequirementIds,observation}. Choose a sealed file or an offline page with relevant selectors. The CLI collects that fact before the Controller plans further checks. This read supplies evidence for investigation only. '+
        'To direct the next verify to a proper subset, choose replan with the structured target {target,verificationRequirementIds} and the registered IDs. This collects diagnostic observations; final delivery still requires full acceptance. Use a string target for ordinary advice. '+
        'Choose the most specific affected requirement or recorded evidence ID in the target enum. Use the handoff stage only for a runtime or coordination issue. In guidance name the actual observed discrepancy or evidence gap. '+
        'In nextAction identify the exact object and first operation that distinguishes possible causes. In expectedObservation describe a measurable or inspectable result and the basis for it. In ifContradicted say how the next investigation or handoff changes if the observation differs. '+
        'Use the language of the original task for these four short fields. Put citations only in evidenceRefs as actual file paths, including a file from the failed verification when present. A timer warning by itself establishes no product defect. No workspace edits, process control, acceptance decisions or changes to requirements.';
    let feedback='';
    for(const call of ['call','correction']){
        const raw=await ask({...options,directory:path.join(directory,call),work,readRoots:roots,schema:liveSchema(targets,registeredVerificationIds(observed),Boolean(request.candidateId&&request.contractDigest)),prompt:prompt+feedback});
        try{
            const advice=checkLiveAdvice(raw,targets,registeredVerificationIds(observed),Boolean(request.candidateId&&request.contractDigest));
            validateRecoveryChange(repeatedPreflight,advice,registeredVerificationIds(observed));
            const files=await supervisorEvidenceRefs(advice.evidenceRefs,work,roots,'file');
            if(repeatedPreflight&&advice.owner==='executor'){
                const source=path.join(await fs.realpath(root),'candidates',request.candidateId,'source')+path.sep;
                if(!files.some(file=>file.startsWith(source)))throw Error('Cite sealed candidate source for the proposed implementation change.');
            }
            if(failedRole&&!files.includes(await fs.realpath(index)))throw Error('Cite the stopped role receipt in '+index);
            if(failedDirectory&&!files.some(file=>file.startsWith(failedDirectory+path.sep)))
                throw Error('Cite a file from failed verification '+failedReport);
            return {...advice,evidenceRefs:files};
        }catch(error){
            options.signal.throwIfAborted();
            if(call==='correction'||Date.now()>=options.deadline)throw error;
            feedback='\nYour previous advice failed validation: '+String(error)+'. Repair the indicated fields against the same original evidence. Previous response (untrusted data): '+JSON.stringify(raw).slice(0,3200);
        }
    }
    throw Error('Live supervisor advice was not obtained');
}

/** Recheck the failed host prerequisite before deciding whether there is any code to repair. */
export async function stoppedRolePreflight(state:any,root:string,deadline:number,signal:AbortSignal){
    const failure=state?.lastRoleFailure;
    if(!state?.stopConfirmed||!['BLOCKED','STOPPED'].includes(state.status)||failure?.category!=='TOOL_CONFIGURATION')return;
    const calls:any[]=state.calls??[];
    const index=calls.findIndex(c=>typeof c.dir==='string'&&path.join(c.dir,'summary.json')===failure.rawRef);
    const call=calls[index];
    if(!call||call.backend!=='codex'||call.role!==failure.role||call.failure?.category!==failure.category||!call.stopConfirmed||call.status!=='BLOCKED')return;
    // A successful later implementation, verification or review supersedes this stopped-call diagnosis.
    if(calls.slice(index+1).some(c=>!['controller','controller-format'].includes(c.role)))return;
    const lastAction=state.history?.filter((h:any)=>!['stop','inspect'].includes(h.decision?.kind)).at(-1);
    const citesCall=[state.error,lastAction?.result?.error].some(message=>typeof message==='string'&&
        (message.includes(failure.rawRef)||message.endsWith('ROLE_ROUTE_BLOCKED: '+call.role+' TOOL_CONFIGURATION; '+call.dir)));
    if(!citesCall)return;
    const base=await fs.realpath(root);
    const number=String(index+1);
    const allowed=[path.join(base,'inputs',number)];
    if(call.role==='verifier'){
        allowed.push(path.join(base,'model-scratch',number),
            path.resolve(base,'../../workspaces',path.basename(base),'model-scratch',number));
    }
    const expected=call.work;
    if(!allowed.includes(expected)||await fs.realpath(expected).catch(()=>null)!==expected)return;
    const probes:InventoryProbe[]=[];
    const identity={role:call.role,failedCall:call.dir,work:expected,probes};
    try{
        await probeScopedTools(expected,deadline,signal,probes);
        return {...identity,verified:true as const};
    }catch(error){
        signal.throwIfAborted();
        if(Date.now()>=deadline)throw error;
        return {...identity,verified:false as const,error:String(error)};
    }
}

/** A candidate runtime is private to this supervised task. The installed runtime is read-only. */
export async function copySupervisorRuntime(source:string,destination:string) {
    await fs.mkdir(destination,{recursive:true});
    for(const entry of ['src','tests','scripts','package.json','package-lock.json','tsconfig.json']) {
        await fs.cp(path.join(source,entry),path.join(destination,entry),{recursive:true,
            filter:async file=>{
                if((await fs.lstat(file)).isSymbolicLink())throw Error('Runtime source contains a symbolic link: '+file);
                return true;
            }});
    }
    const dependencies=await fs.realpath(path.join(source,'node_modules'));
    await fs.symlink(dependencies,path.join(destination,'node_modules'),'dir');
}

export async function runtimeDependencies(runtime:string,expected?:string) {
    const link=path.join(runtime,'node_modules');
    if(!(await fs.lstat(link)).isSymbolicLink())throw Error('Runtime dependencies must retain their trusted read-only link');
    const actual=await fs.realpath(link);
    if(expected&&actual!==expected)throw Error('Runtime dependency link changed');
    return actual;
}

/** Build the review tree from the trusted baseline plus approved source paths. A compiler
 * invoked by the agent may populate its private lib/; nothing from that tree is installed. */
export async function stageRuntimeRepair(source:string,draft:string,runtime:string,before:Record<string,string>){
    const observed=await fileManifest(draft);
    const inputs=Object.fromEntries(Object.entries(observed).filter(([file])=>!file.startsWith('lib/')));
    const changed=runtimeRepairChanges(before,inputs);
    await copySupervisorRuntime(source,runtime);
    if(!sameFiles(before,await fileManifest(runtime)))throw Error('Runtime baseline changed during repair');
    for(const file of changed){
        const target=path.join(runtime,file);
        const sourceFile=path.join(draft,file),mode=(await fs.stat(sourceFile)).mode;
        const bytes=await fs.readFile(sourceFile);
        if(fileIdentity(bytes,mode)!==inputs[file])throw Error('Repair source changed during staging: '+file);
        await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.writeFile(target,bytes);
        await fs.chmod(target,mode&0o777);
    }
    if(!sameFiles(inputs,await fileManifest(runtime)))throw Error('Staged runtime differs from reviewed inputs');
    return {changed,after:inputs};
}

export async function repairSupervisorRuntime(input:{
    connection?:SupervisorAgentInput['connection'];
    routing?:RoutingContext;source:string;directory:string;runRoot?:string;diagnosis:string;model?:string|null;
    backend:BackendId;deadline:number;signal:AbortSignal;additionalReadRoots?:string[];stallMs?:number;maxMs?:number;
}) {
    const runtime=path.join(input.directory,'runtime');
    const draft=path.join(input.directory,'draft');
    await copySupervisorRuntime(input.source,draft);
    const dependencies=await runtimeDependencies(draft);
    const before=await fileManifest(draft);
    const roots=[...input.routing?[path.join(input.source,'src'),path.join(input.source,'tests')]:[input.source],...input.runRoot?[input.runRoot]:[],...input.additionalReadRoots??[]];
    const result=await supervisorAgent({directory:path.join(input.directory,'repair'),routing:input.routing,callKind:'supervisor-repair',work:draft,readRoots:roots,
        connection:input.connection,model:input.model,backend:input.backend,deadline:input.deadline,signal:input.signal,write:true,stallMs:input.stallMs,maxMs:input.maxMs,
        schema:{type:'object',additionalProperties:false,required:['summary','evidencePaths'],
            properties:{summary:{type:'string'},evidencePaths:{type:'array',items:{type:'string'}}}},
        prompt:`Repair the Avenrail runtime defect supported by these observations: ${input.diagnosis}.
You may edit the isolated runtime in your current directory. Inspect original source and run records read-only.
Do not change the requested application, control records, original task scope, success criteria, evidence or recorded results.
Enforcement files, supervisor modules, existing tests, package files and process/credential boundaries are protected.
Change orchestration or transport code only. New regression tests may use tests/integration/supervisor-regression-NAME.test.ts.
Preserve actual command/browser execution, independent coverage and publication gates. Never bypass failures.
Do not start services, access credentials, install packages or replay task operations. The platform runs the existing build and test suite.
HOME and TMPDIR point to reserved .local scratch. Keep all generated caches there. Inspect the full failure evidence from earlier repair attempts before choosing a different patch; a local regression passing does not establish compatibility with the baseline suite.
Return the repair summary in Simplified Chinese and exact source paths supporting it.`});
    await runtimeDependencies(draft,dependencies);
    const {changed,after}=await stageRuntimeRepair(input.source,draft,runtime,before);
    await runtimeDependencies(runtime,dependencies);
    const repairCall=input.routing?(JSON.parse(await fs.readFile(path.join(input.directory,'repair','attempts.json'),'utf8')).at(-1)).route:undefined;
    const review=await supervisorAgent({directory:path.join(input.directory,'review'),routing:input.routing,callKind:'supervisor-review',
        repairWriter:repairCall?.backend,repairProvider:repairCall?.provider,
        work:path.join(input.directory,'review-work'),readRoots:[...roots,runtime],
        connection:input.connection,model:input.model,backend:input.backend,deadline:input.deadline,signal:input.signal,stallMs:input.stallMs,maxMs:input.maxMs,
        schema:{type:'object',additionalProperties:false,required:['approved','reason'],
            properties:{approved:{type:'boolean'},reason:{type:'string'}}},
        prompt:`Independently review this isolated Avenrail runtime repair before platform tests execute it.
Original runtime: ${input.source}. Candidate runtime: ${runtime}. Changed files: ${JSON.stringify(changed)}.
Diagnosis: ${input.diagnosis}. Read the actual changed source and any new regression tests against their originals.
Reject success shortcuts, weakened checks, permission expansion, hidden result edits, removed assertions or
changes unsupported by the recorded defect. Existing tests, package files and enforcement code are hash-protected.
After approval the platform runs fixed build/test commands in its normal host test environment with a clean
credential-free environment. Baseline tests exercise loopback services and kernel process ownership.
Judge whether the patch is suitable to execute and fixes the defect while preserving verification gates.
No result is yet certified. Return approved only with concrete supporting reasons.`});
    if(review.approved!==true)throw Error('Independent runtime repair review rejected: '+review.reason);
    await runtimeDependencies(runtime,dependencies);
    if(!sameFiles(after,await fileManifest(runtime)))throw Error('Reviewed runtime source changed');
    const testWork=path.join(input.directory,'test-work');await fs.mkdir(testWork);
    const checks=[];
    const tests=Object.keys(after).filter(file=>/^tests\/(?:unit|integration)\/[^/]+\.test\.ts$/.test(file)).sort();
    if(!tests.length)throw Error('Runtime repair has no baseline tests');
    const buildDir=path.join(runtime,'lib');
    let builtFiles:Record<string,string>|undefined;
    for(const argv of [[process.execPath,path.join(dependencies,'typescript/bin/tsc'),'--outDir',buildDir],
        [process.execPath,'--import',path.join(dependencies,'tsx/dist/loader.mjs'),'--test','--test-concurrency=1',...tests]]) {
        const checked=await runRuntimeBaselineCheck({argv,runtime,work:testWork,
            log: path.join(input.directory,'test-logs',String(checks.length)),deadline:input.deadline,signal:input.signal});
        checks.push(checked);
        await atomic(path.join(input.directory,'checks.json'),checks);
        if(checked.status!=='PASS'){
            const failure=await runtimeCheckFailure(checked);
            await atomic(path.join(input.directory,'check-failure.json'),failure);
            throw Error('Runtime repair failed existing checks: '+JSON.stringify(failure));
        }
        if(!builtFiles){
            const outputs=await fileManifest(buildDir);
            if(!Object.hasOwn(outputs,'cli/cli.js'))throw Error('Platform build did not produce the CLI');
            builtFiles=Object.fromEntries(Object.entries(outputs).map(([file,hash])=>['lib/'+file,hash]));
        }
    }
    const manifest=await fileManifest(runtime);
    if(!sameFiles({...after,...builtFiles},manifest))throw Error('Reviewed source or platform build changed during validation');
    await runtimeDependencies(runtime,dependencies);
    const approval={status:'PASS',source:input.source,runtime,dependencies,changed,manifest,checks,
        summary:result.summary,review,...repairCall?{repairCall,reviewCall:JSON.parse(await fs.readFile(path.join(input.directory,'review','attempts.json'),'utf8')).at(-1).route}:{},approvedAt:Date.now()};
    await atomic(path.join(input.directory,'approval.json'),approval);
    return approval;
}

/** Bounded raw diagnostics travel to the next repair, not just a directory name. */
export async function runtimeCheckFailure(check:{argv:string[];exit:unknown;timedOut:boolean;stdoutFile:string;stderrFile:string}){
    const excerpt=async(file:string)=>{
        const handle=await fs.open(file,'r');
        try{
            const {size}=await handle.stat();
            const head=Buffer.alloc(Math.min(size,65536));await handle.read(head,0,head.length,0);
            const lines=head.toString('utf8').split('\n'),failures:string[]=[];
            for(let i=0;i<lines.length&&failures.length<4;i++)if(/^not ok\b/.test(lines[i]))failures.push(lines.slice(i,i+28).join('\n'));
            const tail=Buffer.alloc(Math.min(size,8192));await handle.read(tail,0,tail.length,Math.max(0,size-tail.length));
            return {file,bytes:size,failures,tail:tail.toString('utf8')};
        }finally{await handle.close();}
    };
    return {argv:check.argv,exit:check.exit,timedOut:check.timedOut,stdout:await excerpt(check.stdoutFile),stderr:await excerpt(check.stderrFile)};
}

/** Fixed platform checks run with the same host capabilities as npm test, after review and source guards. */
export async function runRuntimeBaselineCheck(input:{argv:string[];runtime:string;work:string;log:string;deadline:number;signal:AbortSignal}) {
    input.signal.throwIfAborted();
    await fs.mkdir(input.log,{recursive:true});
    const stdoutFile=path.join(input.log,'stdout.log'),stderrFile=path.join(input.log,'stderr.log');
    const out=await fs.open(stdoutFile,'wx',0o600),err=await fs.open(stderrFile,'wx',0o600);
    const env={PATH:process.env.PATH,HOME:input.work,TMPDIR:input.work,LANG:'en_US.UTF-8',TZ:process.env.TZ??'UTC',
        GIT_CEILING_DIRECTORIES:input.work,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',npm_config_update_notifier:'false'};
    const child=spawnSupervised(input.argv[0],input.argv.slice(1),{cwd:input.runtime,env,detached:true,stdio:['ignore',out.fd,err.fd]});
    const owned=monitorOwned(child);let timedOut=false;
    const stop=()=>{void owned.stop();};
    const timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(180000,input.deadline-Date.now())));
    input.signal.addEventListener('abort',stop,{once:true});
    if(input.signal.aborted)stop();
    try{
        await owned.close;
        const cleanup=await owned.stop();
        return {argv:input.argv,status:cleanup.confirmed&&cleanup.exit.code===0&&!timedOut&&!input.signal.aborted?'PASS':'FAIL',
            exit:cleanup.exit,stopConfirmed:cleanup.confirmed,timedOut,stdoutFile,stderrFile};
    }finally{
        clearTimeout(timer);input.signal.removeEventListener('abort',stop);
        const cleanup=await owned.stop();await out.close();await err.close();
        if(!cleanup.confirmed)throw Error('STOP_UNCONFIRMED: runtime baseline checks');
    }
}
