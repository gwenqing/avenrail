import type {SubmittedPlan} from '../state/run-state.js';
import {checkEvidenceRepairPlan,explainEvidenceRepair,type EvidenceRepair} from './evidence-repair.js';
import {passingDiagnosticSeed} from '../acceptance/diagnostic-definitions.js';
import {browserProgress,browserRetryReceipt,reviewedBrowserCheck,type ApprovedBrowserRetry} from './browser-retry.js';
import {discoverInterpreters,validatePlanInterpreters} from '../runtime/interpreters.js';
import {generateRepositoryPatch} from '../delivery/delivery.js';
import {repositoryPatchCheck,usesRepositoryPatch,validateRepositoryPatchChecks} from '../delivery/repository-patch.js';
import {MissingBrowserText,type TextCapture,requestedBrowserEvidence} from './browser-evidence.js';
import {requireChangedEvidence} from '../acceptance/coverage-recovery.js';
import {requireIntermediateObservation,readFailedPaths,rejectRepeatedPaths,changedAssertionTarget,type DiagnosticFailurePath} from './failed-paths.js';
import {executeCheck} from './execute-check.js';
import {reviewPlanWarnings} from '../acceptance/plan-preflight.js';
import {requirementProgress} from '../acceptance/scope-audit.js';
import {pythonLockRoots,prepareDependencies} from '../runtime/dependencies.js';
import {buildBatchedPlan} from '../acceptance/plan-batches.js';
import {loadSealedPlanRetry,loadReusablePlan,planReuseBlockers,recordReusablePlan,reusePlanSchema,validatePlanReuseGuards,type ReusablePlan} from '../acceptance/plan-reuse.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import { planSchema as basePlanSchema } from './verification-tools.js';
import { acceptanceEntryPoints, acceptancePlanSchema, bindPlanSchema, diagnosticScope, validateAssignedPlan, validatePlan, bindObservation, type AcceptanceContract } from '../acceptance/acceptance.js';
import { rejectedCoveragePlans } from '../acceptance/coverage.js';
import { copySnapshot, digest as hash, fileManifest as manifest, observeInput, sameFiles } from '../workspace/project.js';
import { atomic } from '../state/atomic.js';
import type { Metrics } from '../state/runtime-metrics.js';
import {inlineNodeSyntaxProbe} from '../acceptance/plan-syntax.js';
import {readVerificationFailures} from './verification-recovery.js';
import {collectGroupEvidence,groupReceiptFile,type GroupExecution,type GroupReceipt} from './group-evidence.js';
import {RoleConfigurationError,SupervisorReplan,SupervisorReviewUnavailable} from '../runtime/errors.js';
const planSchema = reusePlanSchema(acceptancePlanSchema(basePlanSchema));
type Snapshot = {
    candidateId: string;
    acceptanceContract: AcceptanceContract;
    revision: number;
    deadline: number;
    repo?: string;
    inputManifest: any;
    trustedVerificationEvidence?: unknown[];
    planRecords: ReusablePlan[];
    planEnvironment: string;
    planGroupSize?:number;
};


/** Only the exact Controller objective can authorize automatic reuse. Older decisions still run freshly. */
export function verificationIntentDigest(decision:{request:unknown;expectedObservation?:unknown}){
    if(typeof decision.request!=='string'||!decision.request.trim()||typeof decision.expectedObservation!=='string'||!decision.expectedObservation.trim())return;
    return hash(JSON.stringify(['verification-intent/v1',decision.request,decision.expectedObservation]));
}

/** Read the newest completed observation for these exact scoped inputs, including older reports without an index. */
async function lastDiagnosticFailure(root:string,state:Snapshot,scope:string[],intentDigest:string){
    const base=path.join(root,'diagnostics');
    const entries=await fs.readdir(base,{withFileTypes:true}).catch(error=>{
        if(error.code==='ENOENT')return [];
        throw error;
    });
    const attempts=await Promise.all(entries.filter(e=>e.isDirectory()&&e.name.startsWith('diagnostic-')).map(async entry=>{
        const file=path.join(base,entry.name,'report.json');
        try{return {id:entry.name,file,time:(await fs.stat(file)).mtimeMs};}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }));
    const completed=attempts.filter(a=>a!==undefined).sort((a,b)=>b.time-a.time||b.id.localeCompare(a.id));
    for(const attempt of completed){
        const report=JSON.parse(await fs.readFile(attempt.file,'utf8'));
        if(report.purpose!=='DIAGNOSTIC'||report.diagnosticId!==attempt.id||report.candidateId!==state.candidateId||
            report.contractDigest!==state.acceptanceContract.digest||report.environment!==state.planEnvironment||report.intentDigest!==intentDigest||
            JSON.stringify(report.requirementIds)!==JSON.stringify(scope))continue;
        if(report.status==='PASS')return;
        if(report.status==='FAIL')return {diagnosticId:attempt.id,reportRef:attempt.file,planDigest:report.planDigest};
    }
}

/** Only host receipts of successfully submitted Verifier output are eligible for diagnostic reuse. */
async function submittedDiagnosticPlan(root:string,state:Snapshot,receipts:readonly SubmittedPlan[],scope:string[],original:string,intentDigest:string,validate:(plan:any)=>void) {
    const base=await fs.realpath(root);
    for(const receipt of [...receipts].reverse()){
        if(typeof receipt?.ref!=='string'||receipt.intentDigest!==intentDigest||receipt.candidateId!==state.candidateId||receipt.contractDigest!==state.acceptanceContract.digest||
            receipt.environment!==state.planEnvironment||path.basename(receipt.ref)!=='plan-artifact.json')continue;
        const callDir=path.dirname(receipt.ref);
        if(path.resolve(path.dirname(callDir))!==path.resolve(root,'calls')||!/^\d+-verifier$/.test(path.basename(callDir)))continue;
        try {
            const file=await fs.realpath(receipt.ref);
            if(file!==path.resolve(base,path.relative(root,receipt.ref))||!file.startsWith(base+path.sep))continue;
            const stat=await fs.stat(file);
            if(!stat.isFile()||stat.size>4*1024*1024)continue;
            const bytes=await fs.readFile(file,'utf8');
            if(hash(bytes)!==receipt.sha256)continue;
            const {contractDigest,coverage,reuseGuards,checks}=JSON.parse(bytes);
            const plan={contractDigest,coverage,reuseGuards,checks};
            validateAssignedPlan(plan,state.acceptanceContract,original,scope);
            validate(plan);
            return {plan,receipt};
        } catch { /* A stale or unsuitable submission leaves normal diagnostic generation available. */ }
    }
}

type Model = (role: string, prompt: string, sandbox: 'read-only' | 'workspace-write', schema?: object, threadId?: string, planContextDigest?:string) => Promise<string>;
/** Executes a sealed plan and returns a report. Publication belongs to the main loop. */
export async function executeVerification(input: {
    state: Snapshot;
    root: string;
    work: string;
    project: string;
    productRoot: string;
    prompt: string;
    d: {
        request: string;
        expectedObservation?:string;
        origin?:string;
        reuseVerificationId?: string;
        verificationRequirementIds?: string[];
    };
    before: Record<string, string>;
    prepared: {
        platformObservations: any[];
    };
    model: Model;
    command: (argv: string[], cwd: string, timeoutMs: number) => Promise<any>;
    verificationContext: () => unknown;
    lastModelWork: () => string;
    lastRoleCallId?:()=>string|undefined;
    settleSemanticReview?:(id:string,rejected:boolean)=>Promise<void>;
    knownRawRefs: () => string[];
    signal: AbortSignal;
    onStop: (confirmed: boolean) => void;
    isStopped: () => boolean;
    approvedBrowserRetry?: ApprovedBrowserRetry;
    wrapPlan?: (plan: any) => any;
    metrics: Metrics;
    taskEnvironment?:Record<string,string>;
    allowDependencyDownloads?:boolean;
    reviewPlanChange?:(issue:NonNullable<ReturnType<typeof changedAssertionTarget>>)=>Promise<void>;
    repairVerificationId?:string;
    repairRequirementIds?:string[];
    repositoryPatchRequirementIds?:string[];
    evidenceRepairs?:EvidenceRepair[];
    diagnosticFailures?:DiagnosticFailurePath[];
    unresolvedTransitions?:DiagnosticFailurePath[];
    submittedPlans?:readonly SubmittedPlan[];
    history?:any[];
    retrySealedPlanId?:string;
    repairSuccessMarkers?:boolean;
}) {
    const { state, root, work, project, productRoot, prompt, d, before, prepared, model, command, verificationContext, signal, onStop, isStopped, wrapPlan, metrics } = input;
    let originalObservation: any;
    const scope=diagnosticScope(state.acceptanceContract,prompt,d.verificationRequirementIds);
    if(scope&&(d.reuseVerificationId||input.retrySealedPlanId||input.repairVerificationId||input.repairSuccessMarkers||input.repairRequirementIds?.length))
        throw Error('Diagnostic scope cannot be combined with formal verification reuse or repair');
    const intentDigest=verificationIntentDigest(d);
    const diagnostic=scope?{purpose:'DIAGNOSTIC' as const,intentDigest,diagnosticId:'diagnostic-'+randomUUID(),requirementIds:scope,environment:state.planEnvironment}:undefined;
    return metrics.measure('phase', diagnostic?'diagnostic-verification':'verification', async span => {
        async function runChecks(plan:any,planDigest:string,attemptId:string,dir:string,
            groupIdentity?:{purpose:'DIAGNOSTIC';diagnosticId:string},formalGroup?:{id:string;dir:string}){
            const verificationId=formalGroup?.id??attemptId;
            const checksDirectory=path.join(formalGroup?.dir??dir,'checks');
            const identity=groupIdentity??{verificationId};
            let sourceObservation:unknown;
            const observations: any[] = [];
            const requestedEvidence=requestedBrowserEvidence(plan.checks);
            const evidenceFiles=new Map<string,string>();
            const textCaptures=new Map<string,TextCapture[]>();
            const results = new Map<string, string>();
            const interrupted = () => signal.aborted || Date.now() >= state.deadline;
            function checkDeadline() {
                signal.throwIfAborted();
                if (Date.now() >= state.deadline) throw Error('Verification deadline reached');
            }
            async function record(check: any, observation: any) {
                observations.push(bindObservation(observation, check, state.acceptanceContract, planDigest, state.candidateId, groupIdentity??verificationId));
                await atomic(path.join(dir, 'observations.json'), observations);
                results.set(check.id, observation.status);
            }
            if (!Array.isArray(plan.checks) || !plan.checks.length || plan.checks.length > 256 || new Set(plan.checks.map((c: any) => c.id)).size !== plan.checks.length)
                throw Error('Invalid verification check list');
            const checkWork = path.join(work, 'verification-' + attemptId);
            await fs.mkdir(checkWork);
            await metrics.measure('snapshot', 'verification-input', async () => copySnapshot(project, path.join(checkWork, 'project')));
            const checkProject = path.join(checkWork, 'project');
            checkDeadline();
            await atomic(path.join(dir,'interpreters.json'),{...interpreters,managedPythonPlanned});
            const dependencies=await prepareDependencies({project:checkProject,work,logDir:path.join(dir,'dependency-logs'),allowDownloads:input.allowDependencyDownloads??false,deadline:()=>state.deadline,signal,onStop});
            await atomic(path.join(dir,'dependencies.json'),dependencies);
            if(managedPythonPlanned){
                const preparedTools=await discoverInterpreters({work,project:checkProject,logDir:path.join(root,'interpreter-probes'),managedPython:true,deadline:state.deadline,signal,onStop});
                await atomic(path.join(dir,'interpreters.json'),{...interpreters,available:[...interpreters.available,...preparedTools.available],managedPython:preparedTools.managedPython,managedPythonPlanned});
                if(!preparedTools.managedPython)throw Error('Locked environment did not provide a runnable Python interpreter');
            }
            const patchFile=path.join(dir,'change.patch');
            const repositoryPatch=plan.checks.some(usesRepositoryPatch)?await generateRepositoryPatch(root,work,state.candidateId,patchFile,state.deadline,signal,onStop):undefined;
            const syntax:any[]=[];
            const syntaxDir=path.join(dir,'syntax-source');await fs.mkdir(syntaxDir);
            for(const c of plan.checks){
                const probe=c.method==='command'&&c.expectedExit===0?inlineNodeSyntaxProbe(c.argv):undefined;
                if(!probe)continue;
                let parsed=false,last:any;const syntaxRef=path.join(dir,'syntax.json');
                for(const format of probe.formats){
                    checkDeadline();
                    const sourceFile=path.join(syntaxDir,hash(c.id)+'.'+format);await fs.writeFile(sourceFile,probe.source,{flag:'wx'});
                    let result;
                    try {
                        result=await command([process.execPath,'--check',sourceFile],checkProject,Math.min(10000,c.timeoutMs));
                    } catch (error) {
                        await record(c,{status:'ERROR',failureKind:interrupted()?'INTERRUPTED':'EXECUTION_ERROR',error:String(error)});
                        throw error;
                    }
                    last=result;
                    syntax.push({check:c.id,format,typeErasure:probe.typeErasure,scope:'PARSE_ONLY_NOT_ACCEPTANCE_EVIDENCE',...result});
                    await atomic(syntaxRef,syntax);
                    if(!isStopped()){
                        await record(c,{status:'ERROR',failureKind:'EXECUTION_ERROR',error:'STOP_UNCONFIRMED: check syntax preflight',rawRef:syntaxRef});
                        throw Error('STOP_UNCONFIRMED: check syntax preflight');
                    }
                    if(!result.timedOut&&result.exit.code===0){parsed=true;break;}
                }
                if(!parsed){
                    const failureKind = interrupted() ? 'INTERRUPTED' :
                        !last.timedOut && last.exit.code === 1 && /\bSyntaxError:/.test(last.stderr) ? 'CHECKER_SYNTAX' : 'EXECUTION_ERROR';
                    const error = failureKind === 'CHECKER_SYNTAX' ? 'Invalid generated Node assertion '+c.id : 'Could not finish Node assertion syntax preflight for '+c.id;
                    await record(c,{status:'ERROR',failureKind,error,rawRef:syntaxRef});
                    throw Error(error+'; evidence: '+syntaxRef);
                }
            }
            const execution={dir,checkWork,checkProject,checksDirectory,identity,planDigest,patchFile,
                evidenceFiles,textCaptures,requestedEvidence,observations};
            for (const c of plan.checks) {
                checkDeadline();
                const blockedBy = (c.dependsOn ?? []).filter((id: string) => results.get(id) !== 'PASS');
                if (blockedBy.length) {
                    await record(c, {status:'BLOCKED', failureKind:'PREREQUISITE_FAILED', blockedBy});
                    continue;
                }
                let observation: any;
                try {
                    observation=await executeCheck(c,input,execution);
                } catch (error) {
                    if(error instanceof MissingBrowserText&&isStopped()&&!interrupted()){
                        await record(c,{status:'FAIL',failureKind:'ASSERTION_FAILED',missingBrowserText:error.input,error:error.message});
                        continue;
                    }
                    await record(c, {status:'ERROR', failureKind:interrupted() ? 'INTERRUPTED' : c.phase === 'preparation' ? 'PREPARATION_FAILED' : 'EXECUTION_ERROR', error:String(error)});
                    throw error;
                }
                if (!isStopped()) {
                    observation = {...observation, status:'ERROR', error:observation.error ?? 'STOP_UNCONFIRMED: verification resources'};
                }
                if (observation.status !== 'PASS') {
                    const stoppedDuringCheck = interrupted() && (observation.status === 'ERROR' || c.method === 'http' || c.method === 'browser');
                    observation.failureKind = stoppedDuringCheck ? 'INTERRUPTED' :
                        c.phase === 'preparation' ? 'PREPARATION_FAILED' :
                        observation.services?.some((service: {ready: boolean}) => !service.ready) ? 'SERVICE_STARTUP_FAILED' :
                        observation.failureKind ?? (observation.status === 'ERROR' ? 'EXECUTION_ERROR' :
                        c.method === 'semantic' ? 'REVIEW_FAILED' : 'ASSERTION_FAILED');
                }
                await record(c, observation);
                if (!isStopped())
                    throw Error('STOP_UNCONFIRMED: verification resources');
            }
            checkDeadline();
            if (state.repo) {
                const originalObservation = await observeInput(state.repo);
                sourceObservation=originalObservation;
                const unchanged = sameFiles(state.inputManifest.files, originalObservation.files) && state.inputManifest.head === originalObservation.head && state.inputManifest.gitStatus === originalObservation.gitStatus && state.inputManifest.metadataStatus === originalObservation.metadataStatus && originalObservation.metadataStatus !== 'ERROR' && originalObservation.metadataStatus !== 'INVALID_GIT_MARKER';
                observations.push({ check: 'original-input-integrity', method: 'platform', status: unchanged ? 'PASS' : 'FAIL', baselineRef: path.join(root, 'baseline.json'), actual: originalObservation, meaning: 'Read-only observed file hashes, HEAD and dirty status compared with authorized input; no original writes are requested by runtime.' });
                await atomic(path.join(dir, 'original-input-observation.json'), originalObservation);
            }
            if(!formalGroup)observations.push(...prepared.platformObservations);
            const checkedFiles = await manifest(checkProject);
            const changedInputs = Object.keys(before).filter(f => before[f] !== checkedFiles[f]);
            if (changedInputs.length)
                observations.push({ check: 'source-integrity', method: 'command', status: 'FAIL', changedInputs });
            const unchanged = JSON.stringify(before) === JSON.stringify(await manifest(project));
            return {observations,unchanged,repositoryPatch,sourceObservation};
        }
        const lockRoots=pythonLockRoots(before);
        const managedPythonPlanned=lockRoots.length===1&&Object.hasOwn(before,path.join(lockRoots[0],'pyproject.toml'));
        const probeDir=await fs.mkdtemp(path.join(work,'interpreter-probe-'));
        const interpreters=await discoverInterpreters({work,project:probeDir,logDir:path.join(root,'interpreter-probes'),
            managedPython:false,inputRepository:state.repo,deadline:state.deadline,signal,onStop});
        const patchIds=new Set(input.repositoryPatchRequirementIds??[]);
        const priorDiagnostic=scope&&intentDigest?await lastDiagnosticFailure(root,state,scope,intentDigest):undefined;
        const previousFailure = await readVerificationFailures(root, state.candidateId, state.acceptanceContract.digest);
            const failedPaths=[...await readFailedPaths(root,state.planRecords,state.candidateId,state.acceptanceContract.digest,state.planEnvironment),...(input.diagnosticFailures??[])];
            const gaps = await rejectedCoveragePlans(root,state);
            const failedCheckIds = scope || input.repairVerificationId ? [] : previousFailure?.failures.map(failure => failure.check) ?? [];
            const repairs=input.evidenceRepairs??[];
            if(!scope)for(const repair of repairs)failedCheckIds.push(repair.consumer,...repair.producers.map(p=>p.id));
            const repairRecord=input.repairVerificationId&&state.planRecords.find(r=>r.verificationId===input.repairVerificationId&&r.candidateId===state.candidateId&&r.contractDigest===state.acceptanceContract.digest&&r.environment===state.planEnvironment);
            let repairBaseline:any;
            if(input.repairVerificationId&&!repairRecord)throw Error('Missing sealed coverage repair baseline in the current environment');
            if(repairRecord){
                const bytes=await fs.readFile(path.join(root,'verifications',repairRecord.verificationId,'plan.json'),'utf8');
                if(hash(bytes)!==repairRecord.fileDigest)throw Error('Coverage repair baseline differs from sealed plan');
                repairBaseline=JSON.parse(bytes);
                if(validatePlan(repairBaseline,state.acceptanceContract,prompt)!==repairRecord.planDigest)throw Error('Invalid coverage repair baseline');
                for(const c of repairBaseline.checks)if(c.requirementIds.some((id:string)=>input.repairRequirementIds?.includes(id)))failedCheckIds.push(c.id);
            }
            const requestedReuse = !repairRecord && !input.retrySealedPlanId && d.reuseVerificationId ? await loadReusablePlan({root,id:d.reuseVerificationId,records:state.planRecords,contract:state.acceptanceContract,original:prompt,files:before,environment:state.planEnvironment}) : null;
            const reused = input.retrySealedPlanId
                ? await loadSealedPlanRetry({root,id:input.retrySealedPlanId,candidateId:state.candidateId,contract:state.acceptanceContract,original:prompt,records:state.planRecords,repairSuccessMarkers:input.repairSuccessMarkers})
                : requestedReuse?.plan.checks.some((check: {id: string}) => failedCheckIds.includes(check.id)) ? null : requestedReuse;
            const planningContext=verificationContext() as Record<string,unknown>;
            const recent=(refs:unknown,count:number)=>Array.isArray(refs)?refs.slice(-count):refs;
            // All Verifier backends can already read plan-batches. Publish the reference before
            // any group receives its path. A resumed attempt gets a fresh runtime-specific copy.
            const toolsRef=path.join(root,'plan-batches','verifier-tools-'+randomUUID()+'.txt');
            let toolsReady:Promise<void>|undefined;
            const draftProductChecks = async (group:AcceptanceContract,feedback:string) => {
                toolsReady??=fs.writeFile(toolsRef,[
                    'Commands and prerequisites',
                    'Each check runs inside an isolated copy of the candidate root. Use direct argv, for example node -e with the program as one argument. Source files, documented entry points and public behavior can be exercised this way. Assert results with a nonzero exit on mismatch. expectedStdout matches a substring. Put generated fixtures in OS temp directories. Use phase=preparation for setup and dependsOn for checks that require its success. Run independent checks after unrelated failures. Avoid wrapping inline source in nested shell quotes.',
                    'Choose a portable command from the interpreter probes. The CLI prepares any announced managed Python after sealing. Commands have no external network. Only explicitly configured task environments can access local database services. Network services and browsers belong in their managed check methods.',
                    'Managed services and HTTP',
                    'Use service={argv,readyPath,readyStatus,timeoutMs}. The service gets PORT, HOST and DATA_DIR. An argv entry can contain {PORT}. For a static candidate use '+JSON.stringify([process.execPath,path.join(productRoot,'lib/runtime/static-server.js'),'.'])+' with its actual build directory. Steps use GET/POST/PUT/PATCH/DELETE, selector=relative path, value=request body, expected=JSON with status and optional json subset, includes, capture, requestHeaders. Later fields may reference {{captureName.id}}. restart tests persistence. session selects a separate cookie jar.',
                    'Managed browser and offline files',
                    'For offline pages, service={file:"candidate-relative entry"} opens the actual file automatically in isolated, network-disabled Chromium. For networked pages use a managed service. Use actual selectors with goto, reload, click, fill, select, press, check, uncheck, assertText, assertValue, assertVisible, assertCount and assertURL. Supply selector/value/expected strings, empty when unused. assertVisible checks visibility. To verify a hidden state, assert the candidate’s actual hidden-state marker with assertCount. assertCount can test existence for an empty or hidden node. Press taps a key. To test sustained input use keyDown, observe the effect, then keyUp. Assertions can specify timeoutMs within the check budget.',
                    'Browser session selects a user context and page selects a tab. upload takes a file input selector and candidate-relative fixture path. draw takes element-relative {x,y} points, drag a target selector, wheel JSON {x,y}. download clicks the selected control and checks the bytes via expected JSON containing filename, includes, json or zip={entryName:requiredText}. Select takes a plain value or JSON {"label":"visible text"} or {"index":1}.',
                    'State transitions, capture and replay',
                    'Use setupFixture only with an existing candidate hook: selector=__applicationNamespace.method, value=JSON argument array, expected empty. Runtime records only the setup receipt {phase,hook}; the hook return value is discarded. Use a separate visible observation after real input. Complete that interaction and observation before another setupFixture. Confirm the exact hook name on the offline page. Adding __ to a name found in source does not make the prefixed hook exist. If no compatible hook is available, use real input and independent DOM or pixel observations, or report the missing prerequisite to the Controller if needed. Capture the actual pre-state, send real user input on the same page, and assert the result. captureText saves ordered DOM strings for a selector and a unique name in value. To test an input-dependent change, capture before/after and calculate the expected relation independently, including the allowed nondeterministic outcomes. Capture alone needs a separate assertion.',
                    'Browser evidence includes an opaque attemptId for this actual execution, plus candidateId, contractDigest and planDigest. Use attemptId for checks that need an execution identity. A diagnostic has purpose=DIAGNOSTIC and diagnosticId. Formal acceptance supplies verificationId. Check product outcomes against the observed steps and captures.',
                    'For a following command, dependsOn must include the earlier browser check ID. An argv argument {browserEvidence:ID} is a read-only file path. With node -e read JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")). It contains ordered steps and captures:[{name,selector,url,text:[...ordered strings]}]. Each replay collects fresh observations.',
                    'For a named DOM text input use {browserText:CHECK_ID:CAPTURE_NAME} as a separate command argument with dependsOn. It resolves to a JSON array of text strings from at least one matched node in that named capture in this execution. Read JSON.parse(process.argv[n]); the argument is data, not a file path. For an intentional zero-node check assertCount or use the full browser evidence file.',
                    'For rendered visuals capturePixels and assertPixels measure screenshots. selector chooses the element. expected is JSON with color (#RRGGBB), optional RGB tolerance and fractional region [left,top,width,height]. capturePixels.value names a baseline. For motion use the same color and region and a positive minCount on the baseline. Empty expected captures the whole element. assertPixels.value may refer to the capture on the same page and selector. Compare minCount/maxCount, min/maxDeltaCount, DeltaX or DeltaY, for example maxDeltaX:-5. Observe the baseline immediately before the action and isolate the required visible effect.',
                    'Evidence and reuse',
                    'For a failed flow inspect the last observed waypoint and collect the first missing discriminating observation. Preserve applicable prior check definitions, execute them afresh, and use reuseGuards for stable candidate-relative interface files. Formal packaging and baseline patch application run at finalize. Product export behavior remains in scope when requested. Semantic checks declare a narrow quality scope with empty argv and steps and null service. Commands use null service and empty steps.',
                ].join('\n\n')+'\n',{flag:'wx',mode:0o400});
                await toolsReady;
                const context={
                    candidateId:state.candidateId,contractDigest:group.digest,requirements:group.requirements,repository:Boolean(state.repo),
                    taskEnvironment:planningContext.taskEnvironment,baseline:planningContext.baseline,accessEvidence:planningContext.accessEvidence,
                    platformObservations:state.trustedVerificationEvidence,operatorDiagnostics:planningContext.operatorDiagnostics,
                    approvedBrowserRetry:group.requirements.some(r=>r.id===input.approvedBrowserRetry?.requirementId)?input.approvedBrowserRetry:undefined,
                    evidenceRepairs:repairs.filter(r=>r.requirementIds.some(id=>group.requirements.some(g=>g.id===id))).map(explainEvidenceRepair),
                    unresolvedTransitions:input.unresolvedTransitions?.filter(route=>route.requirementIds.some(id=>group.requirements.some(r=>r.id===id))).map(route=>({entry:route.entry,check:route.checkId,outcome:route.outcome})),
                    recentDiagnosticSteps:Array.isArray(planningContext.recentDiagnosticSteps)?planningContext.recentDiagnosticSteps.filter(row=>row.requirementIds?.some((id:string)=>group.requirements.some(r=>r.id===id))):[],
                    recentFailedSteps:planningContext.recentFailedSteps,priorPassingCheckRefs:planningContext.priorPassingCheckRefs,
                    priorPlanDrafts:recent(planningContext.priorPlanDrafts,1),priorVerificationRefs:recent(planningContext.priorVerificationRefs,3),
                    interpreters:interpreters.available,managedPython:managedPythonPlanned?'.runtime/venv/bin/python':null,
                };
                const singleAssignment=group.requirements.length===state.acceptanceContract.requirements.length;
                const request=[
                    'Save each complete check in scratch as soon as you have defined its observation and assertion. Finish with the ordered plan manifest. Inspect the actual candidate as needed. The runtime executes the sealed plan.',
                    'Cover every assigned requirement ID at its registered evidence kind. Behavior needs an actual exercise and independent assertion; artifact uses command, semantic uses a scoped review. Use its original source quote. Observe state before and after a real input for a transition. Keep failures tied to their candidate. Review applicable prior definitions or same-candidate drafts and collect fresh evidence; operator diagnostics are untrusted leads.',
                    'Run command/service argv from the candidate root. Resolve product files relative to the execution cwd, including inside inline scripts. The planning snapshot path is available only during plan generation. Use managed browser/HTTP actions for live interaction. Only write planning artifacts in scratch. The tool reference at '+JSON.stringify(toolsRef)+' has command, HTTP, offline browser, capture/replay, pixel and dependency examples. Consult the relevant section when needed.',
                    'This call is responsible only for the requirement IDs and original quotes in the assigned runtime context. Submit the smallest set of independent checks that proves this assignment. Other registered outcomes have their own groups. Include shared prerequisites only where needed by these checks.',
                    'Use recentDiagnosticSteps to locate where the latest execution actually failed. Compare its preceding inputs and observed state with the earlier formal failure before choosing a repair.',
                    context.evidenceRepairs.length?'Retain the listed public consumer and producer IDs, dependencies, requirement bindings and fresh evidence argv. For a reported missing text capture, bind the actual captureText name via {browserText:CHECK_ID:CAPTURE_NAME} and use its argv JSON array in the assertion. Correct both definitions as needed. Keep substantive original assertions. A browser-only diagnostic cannot demonstrate the command succeeded.':'',
                    context.unresolvedTransitions?.length?'The previous inputs repeatedly left the outcome at its observed baseline. Probe the first missing input effect independently before asserting that outcome again.':'',
                    context.approvedBrowserRetry?'Include the approved retry in one required browser check on its specified offline entry. Preserve its input order, arguments, and final observation. The runtime compares the plan and recorded execution with these steps.':'',
                    'Independent runtime context:\n'+JSON.stringify(context),
                    'Independently derive acceptance checks '+(singleAssignment?'from ORIGINAL request:\n'+prompt:'from the assigned requirements and source quotes above.'),
                    scope?'Diagnostic scope: '+JSON.stringify(group.requirements.map(r=>r.id))+'. Browser observations carry attemptId and diagnosticId.':'',
                    singleAssignment||scope&&group.requirements.length===scope.length?'Controller investigation request (subordinate to the original requirements): '+d.request:'',
                    acceptanceEntryPoints,
                    (singleAssignment||scope&&group.requirements.length===scope.length)&&d.expectedObservation?'Controller expected observation: '+d.expectedObservation:'',
                    feedback,
                ].filter(Boolean).join('\n');
                return JSON.parse(await model('verifier',request,'read-only',bindPlanSchema(planSchema,group),undefined,intentDigest));
            };
            const generate=async(group:AcceptanceContract,feedback:string)=>{
                const managed=group.requirements.filter(r=>patchIds.has(r.id)).map(repositoryPatchCheck);
                const product=group.requirements.filter(r=>!patchIds.has(r.id));
                const draft=product.length?await draftProductChecks({...group,requirements:product},feedback+(managed.length?' The CLI independently supplies the formal delivery patch check. Draft only the listed product requirements.':'')):
                    {contractDigest:group.digest,coverage:'Verified CLI delivery patch',checks:[]};
                return managed.length?{...draft,checks:[...draft.checks,...managed]}:draft;
            };
            const checkBindings=(plan:any)=>{
                for(const route of input.unresolvedTransitions??[]){
                    for(const check of plan.checks){
                        if(check.method==='browser'&&check.service?.file===route.entry&&route.outcome&&
                            route.requirementIds.some(id=>check.requirementIds.includes(id)))
                            requireIntermediateObservation(check.steps,route.outcome);
                    }
                }
                validatePlanInterpreters(plan,interpreters,managedPythonPlanned);
                validateRepositoryPatchChecks(plan,patchIds);
            };
            const inspectChangedTarget=async(plan:any)=>{
                if(!input.reviewPlanChange)return;
                const changed=changedAssertionTarget(plan,failedPaths);
                if(!changed)return;
                const proposalDir=diagnostic?path.join(root,'diagnostics',diagnostic.diagnosticId):path.join(root,'verifications');
                await fs.mkdir(proposalDir,{recursive:true});
                const ref=path.join(proposalDir,'proposed-'+hash(JSON.stringify(plan))+'.json');
                await atomic(ref,plan);
                await input.reviewPlanChange({...changed,detail:changed.detail+' Proposed plan: '+ref});
            };
            const reviewChecker=async(plan:any)=>{
                if(input.approvedBrowserRetry&&plan.checks.some((c:any)=>c.requirementIds?.includes(input.approvedBrowserRetry!.requirementId)))reviewedBrowserCheck(plan,input.approvedBrowserRetry);
                for(const repair of repairs)if(repair.requirementIds.every(id=>plan.checks.some((c:any)=>c.requirementIds?.includes(id))))checkEvidenceRepairPlan(plan,repair);
                checkBindings(plan);
                validatePlanReuseGuards(plan.reuseGuards,before);
                for(const check of plan.checks){
                    if(check.method!=='browser')continue;
                    const invalidStep=check.steps.findIndex((step:any)=>step.action==='assertVisible'&&step.expected.trim().toLowerCase()==='false');
                    if(invalidStep!==-1)throw Error('Browser check '+check.id+' step '+(invalidStep+1)+
                        ': assertVisible only checks visibility. Verify the actual hidden-state marker with assertCount.');
                }
                const commands=plan.checks.flatMap((check:any)=>[check.argv,check.service?.argv]);
                if(planReuseBlockers(commands,[path.join(root,'inputs')+path.sep]).length)
                    throw Error('The check uses a planning snapshot path. Read product files relative to the candidate root at execution time, including inside scripts.');
                if(state.acceptanceContract.requirements.length<=(state.planGroupSize??16))rejectRepeatedPaths(plan,failedPaths);
                await inspectChangedTarget(plan);
                return reviewPlanWarnings(plan,prompt,(request,schema)=>model('checker-review',request,'read-only',schema,undefined,hash(JSON.stringify(plan))),previousFailure?.failures);
            };
            const usable = reused && !gaps.has(reused.from.planDigest) ? reused : null;
            if(usable)await reviewChecker(usable.plan);
            const retryFeedback = (group:AcceptanceContract) => {
                const ids=new Set(group.requirements.map(r=>r.id));
                const fullAssignment=group.requirements.length===state.acceptanceContract.requirements.length;
                const assigned=(row:{affectedRequirementIds:string[]})=>fullAssignment||row.affectedRequirementIds.some(id=>ids.has(id));
                const failures=previousFailure?.failures.filter(assigned)??[];
                const blockedOrInterrupted=previousFailure?.blockedOrInterrupted.filter(assigned)??[];
                const repairs=input.repairRequirementIds?.filter(id=>ids.has(id))??[];
                return [
                    repairBaseline&&repairs.length?'Coverage repair of sealed verification '+input.repairVerificationId+'. Affected requirement IDs: '+JSON.stringify(repairs)+'. Preserve other definitions. Read the rejected coverage rows for this group and add the first missing discriminating observation.':'',
                    priorDiagnostic?'The previous diagnostic for this exact candidate, contract, environment and scope failed. Read its actual evidence at '+priorDiagnostic.reportRef+'. Identify the observed failure for this assignment. Preserve the original product expectations. You may explicitly resubmit the same checks to reproduce a real failure, or fix a checker whose error the evidence demonstrates.':'',
                    gaps.size ? 'Previous coverage reviews require new evidence: '+(fullAssignment?JSON.stringify([...gaps.values()]):'Inspect the recorded coverage for the requirements assigned here.') : '',
                    failures.length||blockedOrInterrupted.length ? 'Recorded retry evidence for this assignment: '+JSON.stringify({failures,blockedOrInterrupted,instruction:previousFailure?.instruction}) : '',
                ].filter(Boolean).join('\n');
            };
            let submitted=scope&&intentDigest&&!priorDiagnostic?await submittedDiagnosticPlan(root,state,input.submittedPlans??[],scope,prompt,intentDigest,plan=>{
                checkBindings(plan);
                rejectRepeatedPaths(plan,failedPaths);
            }):undefined;
            if(submitted){
                try { await reviewChecker(submitted.plan); }
                catch(error){
                    // The independent checker rejected this definition. Obtain a fresh scoped plan.
                    if(!(error instanceof Error&&error.message.startsWith('CHECKER_PLAN_INVALID:')))throw error;
                    submitted=undefined;
                }
            }
            const attemptId=diagnostic?.diagnosticId??String(state.revision)+'-'+Date.now();
            const dir=path.join(root,diagnostic?'diagnostics':'verifications',attemptId);
            const receipts:GroupReceipt[]=[];
            const earlyResults:{requirementIds:string[];reportRef:string;status:string}[]=[];
            const runGroup=async (plan:any,requirementIds:string[],last:boolean)=>{
                if(last&&(diagnostic||!receipts.length))return;
                checkBindings(plan);
                const planDigest=validateAssignedPlan(plan,state.acceptanceContract,prompt,requirementIds);
                rejectRepeatedPaths(plan,failedPaths);
                if(input.approvedBrowserRetry&&requirementIds.includes(input.approvedBrowserRetry.requirementId))reviewedBrowserCheck(plan,input.approvedBrowserRetry);
                const groupId='group-'+randomUUID();
                const id=diagnostic?{purpose:'DIAGNOSTIC' as const,diagnosticId:groupId}:undefined;
                const groupDir=diagnostic?path.join(root,'diagnostics',groupId):path.dirname(groupReceiptFile(dir,groupId));
                const binding={...id,candidateId:state.candidateId,contractDigest:state.acceptanceContract.digest,
                    environment:state.planEnvironment,requirementIds,planDigest};
                await fs.mkdir(groupDir,{recursive:true});
                const reportRef=path.join(groupDir,'report.json');
                try{
                    const execution=await runChecks(plan,planDigest,groupId,groupDir,id,diagnostic?undefined:{id:attemptId,dir});
                    const {observations,unchanged}=execution;
                    const status=unchanged&&observations.every(o=>o.required===false||o.status==='PASS')?'PASS':'FAIL';
                    if(diagnostic){
                        await atomic(path.join(groupDir,'plan.json'),{...plan,...binding});
                        await atomic(reportRef,{...binding,status,unchanged,observations});
                    }else{
                        if(execution.sourceObservation)originalObservation=execution.sourceObservation;
                        const receipt:GroupExecution={...binding,verificationId:attemptId,plan,observations,unchanged,
                            repositoryPatchSha256:execution.repositoryPatch?.sha256};
                        const ref=groupReceiptFile(dir,groupId);
                        await atomic(ref,receipt);
                        receipts.push({id:groupId,sha256:hash(await fs.readFile(ref,'utf8'))});
                    }
                    earlyResults.push({requirementIds,reportRef:diagnostic?reportRef:groupReceiptFile(dir,groupId),status});
                }catch(error){
                    if(!isStopped()||signal.aborted||Date.now()>=state.deadline||error instanceof RoleConfigurationError||
                        error instanceof SupervisorReplan||error instanceof SupervisorReviewUnavailable)throw error;
                    await atomic(reportRef,{...binding,status:'ERROR',error:String(error)});
                    if(!diagnostic){
                        // Retain the stopped failure and mark every unexecuted check explicitly.
                        const observations=await fs.readFile(path.join(groupDir,'observations.json'),'utf8').then(JSON.parse).catch((readError)=>{
                            if(readError.code==='ENOENT')return [];
                            throw readError;
                        });
                        for(const check of plan.checks){
                            if(!observations.some((o:any)=>o.check===check.id))
                                observations.push(bindObservation({status:'ERROR',failureKind:'EXECUTION_ERROR',error:'Group execution did not reach this check',
                                    rawRef:reportRef},check,state.acceptanceContract,planDigest,state.candidateId,attemptId));
                        }
                        const ref=groupReceiptFile(dir,groupId);
                        const receipt:GroupExecution={...binding,verificationId:attemptId,plan,observations,unchanged:false};
                        await atomic(ref,receipt);
                        receipts.push({id:groupId,sha256:hash(await fs.readFile(ref,'utf8'))});
                    }
                    earlyResults.push({requirementIds,reportRef,status:'ERROR'});
                }
            };
            const passingSeed=!scope&&!repairBaseline&&!usable&&!input.approvedBrowserRetry&&(!gaps.size||(repairs.length&&d.origin==='runtime-diagnostic-recovery'))&&input.history?
                await passingDiagnosticSeed({root,work,snapshot:project,candidateId:state.candidateId,contract:state.acceptanceContract,
                    original:prompt,environment:state.planEnvironment,assigned:state.acceptanceContract.requirements.map(r=>r.id),history:input.history}):undefined;
            let plan = submitted?.plan ?? usable?.plan ?? await buildBatchedPlan({
                root, passingSeed,stableCheckIds:repairs.flatMap(r=>[r.consumer,...r.producers.map(p=>p.id)]),repairBaseline, repairRequirementIds:input.repairRequirementIds, candidateId:state.candidateId, environment:state.planEnvironment, contract:state.acceptanceContract,
                original:prompt, verificationRequirementIds:scope, diagnosticIntentDigest:intentDigest, retryDiagnosticId:priorDiagnostic?.diagnosticId, groupSize:state.planGroupSize, failedCheckIds, rejectedPlanDigests:[...gaps.keys()].sort(),
                review:reviewChecker,
                // Fault injection only applies to complete plans. Production groups always use reviewed definitions.
                onGroupReady:wrapPlan?undefined:runGroup,
                generate:(group,feedback)=>generate(group,[feedback,retryFeedback(group),
                    earlyResults.length?'Earlier group executions. They do not extend your assignment: '+JSON.stringify(earlyResults):''].join('\n')),
            });

        if (wrapPlan) {
            const originalPlan = structuredClone(plan);
            plan = wrapPlan(plan);
            await fs.appendFile(path.join(root, 'development-plan-injections.jsonl'), JSON.stringify({ revision: state.revision, originalPlan, injectedPlan: plan, label: 'Development fault injection, not a model decision' }) + '\n');
        }
        for(const repair of repairs)checkEvidenceRepairPlan(plan,repair);
        if(input.approvedBrowserRetry)reviewedBrowserCheck(plan,input.approvedBrowserRetry);
        if(repairBaseline)requireChangedEvidence(repairBaseline,plan,input.repairRequirementIds??[]);
        rejectRepeatedPaths(plan,failedPaths);
        const planDigest = scope?validateAssignedPlan(plan,state.acceptanceContract,prompt,scope):validatePlan(plan,state.acceptanceContract,prompt);
        checkBindings(plan);
        await inspectChangedTarget(plan);
        if(gaps.has(planDigest))throw Error("Verification plan still lacks required evidence: "+JSON.stringify(gaps.get(planDigest)));
        await fs.mkdir(dir, { recursive: true });
        const executionGroups=receipts.length?receipts:undefined;
        await atomic(path.join(dir, 'plan.json'), { ...plan,...diagnostic, candidateId: state.candidateId, planDigest,executionGroups });
        const reusablePlan = diagnostic?undefined:recordReusablePlan({plan,sealedBytes:await fs.readFile(path.join(dir,'plan.json'),'utf8'),files:before,contract:state.acceptanceContract,original:prompt,candidateId:state.candidateId,verificationId:attemptId,environment:state.planEnvironment,ephemeralRoots:[root,work]});
        const results=executionGroups
            ? await collectGroupEvidence({dir,receipts:executionGroups,verificationId:attemptId,environment:state.planEnvironment,
                contract:state.acceptanceContract,original:prompt,candidateId:state.candidateId,plan,planDigest})
            : await runChecks(plan,planDigest,attemptId,dir,diagnostic).then(execution=>{
                originalObservation=execution.sourceObservation;
                return {...execution,repositoryPatchSha256:execution.repositoryPatch?.sha256};
            });
        const {observations,unchanged,repositoryPatchSha256}=results;
        if(executionGroups)observations.push(...prepared.platformObservations);
        for(const observation of observations){
            if(observation.method==='browser'&&observation.status==='FAIL')
                observation.browserProgress=browserProgress(observation,plan.checks.find((c:any)=>c.id===observation.check)?.steps);
        }
        const retry=input.approvedBrowserRetry&&browserRetryReceipt(plan,observations,input.approvedBrowserRetry);
        if(retry&&!retry.observed){
            const check=observations.find(o=>o.check===retry.checkId);
            if(!check||check.status==='PASS')throw Error('Approved browser retry has incomplete execution evidence for '+retry.checkId);
        }
        const result = { ...(retry?{browserRetryReceipt:retry}:{}),attemptId,executionGroups,repositoryPatchSha256, planRef: path.join(dir, 'plan.json'), candidateId: state.candidateId, contractDigest: state.acceptanceContract.digest, planDigest, coverage: plan.coverage, planReuse:usable?.from ?? null, observations, unchanged, status: observations.length && unchanged && observations.every(o => o.required === false || o.status === 'PASS') ? 'PASS' as const : 'FAIL' as const };
        const reportRef=path.join(dir,'report.json');
        if(diagnostic){
            const unassessedRequirementIds=state.acceptanceContract.requirements.map(r=>r.id).filter(id=>!diagnostic.requirementIds.includes(id));
            const report={...result,...diagnostic,intent:{request:d.request,expectedObservation:d.expectedObservation??null},unassessedRequirementIds,reportRef,submittedPlan:submitted?.receipt??null};
            await atomic(reportRef,report);
            span.status=report.status;
            return {kind:'diagnostic' as const,diagnostic:report,originalObservation};
        }
        if(!reusablePlan)throw Error('Missing formal sealed plan record');
        const report={...result,verificationId:attemptId};
        await atomic(path.join(dir,'requirement-progress.json'),requirementProgress(state.acceptanceContract,report,state.candidateId));
        await atomic(reportRef,report);
        return {kind:'verification' as const,report,originalObservation,reusablePlan};
    });
}
