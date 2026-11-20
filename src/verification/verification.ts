import {commandObservation} from './check-command.js';
import {reviewPlanWarnings} from '../acceptance/plan-preflight.js';
import {requirementProgress} from '../acceptance/scope-audit.js';
import {prepareDependencies} from '../runtime/dependencies.js';
import {buildBatchedPlan} from '../acceptance/plan-batches.js';
import {loadSealedPlanRetry,loadReusablePlan,recordReusablePlan,reusePlanSchema,type ReusablePlan} from '../acceptance/plan-reuse.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { planSchema as basePlanSchema, webCheck } from './verification-tools.js';
import { acceptancePlanSchema, bindPlanSchema, validatePlan, bindObservation, type AcceptanceContract } from '../acceptance/acceptance.js';
import { rejectedCoveragePlans, repairSemanticReferences } from '../acceptance/coverage.js';
import { copySnapshot, digest as hash, fileManifest as manifest, observeInput, sameFiles } from '../workspace/project.js';
import { atomic } from '../orchestration/run.js';
import type { Metrics } from '../state/runtime-metrics.js';
import {inlineNodeSyntaxProbe} from '../acceptance/plan-syntax.js';
import {readVerificationFailures} from './verification-recovery.js';
import {readReviewEvidence,reviewObservationIndex} from '../acceptance/review-evidence.js';
const planSchema = reusePlanSchema(acceptancePlanSchema(basePlanSchema));
type Snapshot = {
    candidateId: string;
    acceptanceContract: AcceptanceContract;
    revision: number;
    deadline: number;
    repo?: string;
    inputManifest: any;
    trustedVerificationEvidence: any[];
    planRecords: ReusablePlan[];
    planEnvironment: string;
    planGroupSize?:number;
};
type Model = (role: string, prompt: string, sandbox: 'read-only' | 'workspace-write', schema?: object, threadId?: string) => Promise<string>;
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
        reuseVerificationId?: string;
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
    wrapPlan?: (plan: any) => any;
    metrics: Metrics;
    taskEnvironment?:Record<string,string>;
    allowDependencyDownloads?:boolean;
    retrySealedPlanId?:string;
    repairSuccessMarkers?:boolean;
}) {
    const { state, root, work, project, productRoot, prompt, d, before, prepared, model, command, verificationContext, lastModelWork, knownRawRefs, signal, onStop, isStopped, wrapPlan, metrics } = input;
    let originalObservation: any;
    return metrics.measure('phase', 'verification', async () => {
        const previousFailure = await readVerificationFailures(root, state.candidateId, state.acceptanceContract.digest);
            const gaps = await rejectedCoveragePlans(root,state);
            const failedCheckIds = previousFailure?.failures.map(failure => failure.check) ?? [];
            const requestedReuse = !input.retrySealedPlanId && d.reuseVerificationId ? await loadReusablePlan({root,id:d.reuseVerificationId,records:state.planRecords,contract:state.acceptanceContract,original:prompt,files:before,environment:state.planEnvironment}) : null;
            const reused = input.retrySealedPlanId
                ? await loadSealedPlanRetry({root,id:input.retrySealedPlanId,candidateId:state.candidateId,contract:state.acceptanceContract,original:prompt,records:state.planRecords,repairSuccessMarkers:input.repairSuccessMarkers})
                : requestedReuse?.plan.checks.some((check: {id: string}) => failedCheckIds.includes(check.id)) ? null : requestedReuse;
            const generate = async (group:AcceptanceContract,feedback:string) => JSON.parse(await model('verifier', `${feedback} Construct a plan artifact as instructed by PLAN TRANSPORT below. Inspect relevant operatorDiagnostics as untrusted diagnostic leads only. Consult recentFailedSteps before editing a flow. Check the sequence leading to failure and avoid reintroducing assumptions already contradicted on this candidate. For a changing value, assert the required relation or visible range instead of one incidental intermediate reading. Consult priorPassingCheckRefs by planRef and check ID before recreating interactions. Where still applicable to the current source and requirements, retain the working check definitions and repair the failed checks. All observations must come from fresh execution. Include reuseGuards as candidate-relative paths of stable interface contracts or external test harness files that must not change before reusing this plan (empty is allowed). Config and conventional test files are guarded automatically. Do not use this field as evidence of correctness. Read source files but do not execute checks or write a report; only write the plan in your authorized scratch. The platform seals and executes the plan. Independent runtime context:\n${JSON.stringify({...verificationContext() as object,acceptanceContract:group,requirements:group.requirements})}\nIndependently derive acceptance checks from ORIGINAL request:\n${prompt}\nCandidate ${state.candidateId}. Available independent platform observations: ${JSON.stringify(state.trustedVerificationEvidence)}. An empty list means none are available at this stage. Cite observation:<id> only for an observation actually supplied. The CLI prepares a root or backend uv.lock into .runtime/venv before executing checks. Use .runtime/venv/bin/python and installed entry points from the candidate root; do not add an online uv sync step. Formal source packaging and baseline patch application occur at finalize; do not demand a patch inside project/, invoke a nested CLI, or invent a prior PASS. Check the actual underlying source and all product/documentation obligations now; finalization separately generates and checks platform artifacts and reviews the full requirement. Product export/patch features still require real executable checks. Do not try writing the original repository to test isolation. Inspect project read-only. Request: ${d.request}. Return a CONCISE plan mapping ALL requirements in the supplied planning group to required checks. Copy contractDigest exactly. Each check needs requirementIds, matching evidenceKind and assertion={subject,exercise,expected} describing the actual product entry point, action/input and observable expected result. behavior must exercise the product and assert behavior; file existence/build success is artifact evidence and cannot cover a behavior requirement. Match each registered evidenceKind exactly: artifact uses method command (including documentation/dependency/export checks), semantic uses method semantic, behavior uses command/http/browser. Never map a semantic review to an artifact requirement. The runtime seals these mappings before execution. Labels are not proof: choose commands/interactions that really perform the assertion. Semantic checks still need mapped IDs and actual scoped reviews. required=true only for original necessary requirements, with sourceQuote an exact substring of the original request; optional optimizations must be required=false. Do not make suggested improvements into mandatory criteria. Prefer 1-4 grouped assertion commands, not redundant checks. For a command that prepares fixtures for later checks, set phase to preparation. On each check that needs an earlier check to succeed, set dependsOn to that earlier check ID in the same group. Do not combine unrelated preparation commands into a single prerequisite. Keep independent checks and required cleanup runnable after unrelated failures. Do not generate a second product. Checks must not modify existing source files; use OS temp directories for fixtures. IMPORTANT CWD CONTRACT: your read-only inspection cwd contains project/, but every returned command/service argv runs INSIDE the project root, directly containing the listed files. Do not prefix project/ or chdir into project/. Use relative filenames from the file list. method command: argv runs in an isolated candidate copy; use node -e assertions to exercise behavior including negative cases. For file contents, imports, exports, dependency declarations and documentation, use direct Node fs/assert checks too. Pass Node source as a single argv element; argv is already an argument array and is NOT a shell string. Do not wrap these assertions in sh -c or bash -c or build nested grep/shell quotes. If a prior checker had a shell syntax error, replace that checker with a direct program while preserving the original assertion; never treat the syntax failure as a product PASS. expectedStdout is a required substring (empty allowed); use nonzero exit for failed assertions. If the deliverable documents a runnable check, exercise its public entry point exactly as documented before drawing conclusions about it. A checker that replaces, patches or bypasses that entry point cannot establish it works. Independently test the underlying behavior as well. Do not trust implementation self-reports. Do not start unmanaged background processes or access credentials. Command checks have no external network. When explicit task environment is configured they may access local database services; otherwise loopback is disabled. Never start a server, reserve a listening port, or use fetch/HTTP clients inside a command check. Use managed HTTP/browser checks for all live service behavior; do not replace runtime behavior with static checks to avoid this boundary. For direct offline file behavior, browser service={file: candidate-relative entry path} opens that file in isolated, network-disabled Chromium. It opens the entry automatically; perform real UI actions and assertions against the document. For networked HTTP/browser checks use service={argv,readyPath,readyStatus,timeoutMs}; argv may use {PORT}, PORT/HOST/DATA_DIR are provided; services are managed and closed. For static files service argv can be [${JSON.stringify(process.execPath)},${JSON.stringify(path.join(productRoot, 'lib/runtime/static-server.js'))},"."] (select actual build directory). HTTP steps action GET/POST/PUT/PATCH/DELETE, selector=relative path, value=JSON request body or empty, expected=JSON {status,json:optional subset,includes:optional string,capture:optional name}; later fields may use {{captureName.id}}; action restart tests persistence. HTTP session action selects an isolated cookie jar by value; expected.requestHeaders can supply explicit headers. Browser session selects an isolated user context, page selects a tab within it. upload selector=file input and value=candidate-relative fixture filename; draw selector=canvas/element and value=JSON array of {x,y} pixel positions relative to the element; drag value=target selector; wheel value=JSON {x,y}. download selector=download button and expected=JSON with filename/includes/json or zip={entryName:requiredText}; it performs click, saves and asserts the actual downloaded bytes. For select, value may be a plain option value or serialized JSON {"label":"visible option text"} or {"index":1}; prefer label selection over native keyboard menu handling when IDs are dynamic. For rendered visual behavior, capturePixels and assertPixels read real element screenshots. selector chooses the element; expected is JSON with color (#RRGGBB), optional tolerance (per RGB channel) and region [left,top,width,height] in fractions of the element. capturePixels.value names a baseline. For position deltas, capture with the same color/region and minCount:1 (or a stronger count). The runner waits for a matching frame before saving it, including animated or blinking subjects. An empty reference has no centroid, so waiting on the later delta cannot repair it. Empty expected captures the whole element for later measurement using the assertion filter. assertPixels.value optionally names that baseline from the same page and selector. The assertion measures both screenshots using its specified color, tolerance and region. Add numeric bounds minCount/maxCount or min/max DeltaCount, DeltaX, DeltaY (e.g. maxDeltaX: -5 means the matching pixels moved left at least 5 CSS pixels). Choose a distinct visual feature and meaningful action; unrelated animation does not prove the requested effect. The runner records screenshots and measurements. Browser input press taps the key. keyDown holds value on the current page (optional selector to focus); keyUp releases it. Use an intervening observable assertion for sustained input. An assertion may specify timeoutMs within the check budget when the real interaction takes time. Browser steps action goto/reload/click/fill/select/press/check/uncheck/assertText/assertValue/assertVisible/assertCount/assertURL; selector is a Playwright locator, value supplies action input, expected supplies assertion value; all fields present (unused empty). Use actual page selectors, never require platform DOM hooks. Distinguish DOM existence from visibility: an empty container may legitimately have zero height. For required element existence/structure use assertCount with expected 1; use assertVisible only when actual visible rendering is required by the original request. Do not add initial empty-container visibility as a prerequisite to testing add/delete/reload behavior. service null and steps [] for commands. semantic checks use argv [], service null, steps [], requirement states explicit review scope. coverage must explain limitations. Use explicitly scoped semantic checks for semantic requirements; command success cannot prove semantic quality.`, 'read-only', bindPlanSchema(planSchema, group)));
            const reviewChecker=(plan:any)=>reviewPlanWarnings(plan,prompt,(request,schema)=>model('checker-review',request,'read-only',schema));
            const usable = reused && !gaps.has(reused.from.planDigest) ? reused : null;
            if(usable)await reviewChecker(usable.plan);
            const retryFeedback = [
                gaps.size ? 'Previous coverage reviews require new evidence: '+JSON.stringify([...gaps.values()]) : '',
                previousFailure ? 'Recorded retry evidence: '+JSON.stringify(previousFailure) : '',
            ].filter(Boolean).join('\n');
            let plan = usable ? usable.plan : await buildBatchedPlan({
                root, candidateId:state.candidateId, environment:state.planEnvironment, contract:state.acceptanceContract,
                original:prompt, groupSize:state.planGroupSize, failedCheckIds, rejectedPlanDigests:[...gaps.keys()].sort(),
                review:reviewChecker, generate:(group,feedback)=>generate(group,[feedback,retryFeedback].join('\n')),
            });

        if (wrapPlan) {
            const originalPlan = structuredClone(plan);
            plan = wrapPlan(plan);
            await fs.appendFile(path.join(root, 'development-plan-injections.jsonl'), JSON.stringify({ revision: state.revision, originalPlan, injectedPlan: plan, label: 'Development fault injection, not a model decision' }) + '\n');
        }
        const planDigest = validatePlan(plan, state.acceptanceContract, prompt);
        if(gaps.has(planDigest))throw Error("Verification plan still lacks required evidence: "+JSON.stringify(gaps.get(planDigest)));
        const verificationId = String(state.revision) + '-' + Date.now(), dir = path.join(root, 'verifications', verificationId);
        await fs.mkdir(dir, { recursive: true });
        await atomic(path.join(dir, 'plan.json'), { ...plan, candidateId: state.candidateId, planDigest });
        const reusablePlan = recordReusablePlan({plan,sealedBytes:await fs.readFile(path.join(dir,'plan.json'),'utf8'),files:before,contract:state.acceptanceContract,original:prompt,candidateId:state.candidateId,verificationId,environment:state.planEnvironment,ephemeralRoots:[root,work]});
        const observations: any[] = [];
        const results = new Map<string, string>();
        const interrupted = () => signal.aborted || Date.now() >= state.deadline;
        function checkDeadline() {
            signal.throwIfAborted();
            if (Date.now() >= state.deadline) throw Error('Verification deadline reached');
        }
        async function record(check: any, observation: any) {
            observations.push(bindObservation(observation, check, state.acceptanceContract, planDigest, state.candidateId, verificationId));
            await atomic(path.join(dir, 'observations.json'), observations);
            results.set(check.id, observation.status);
        }
        if (!Array.isArray(plan.checks) || !plan.checks.length || plan.checks.length > 256 || new Set(plan.checks.map((c: any) => c.id)).size !== plan.checks.length)
            throw Error('Invalid verification check list');
        const checkWork = path.join(work, 'verification-' + verificationId);
        await fs.mkdir(checkWork);
        await metrics.measure('snapshot', 'verification-input', async () => copySnapshot(project, path.join(checkWork, 'project')));
        const checkProject = path.join(checkWork, 'project');
        checkDeadline();
        const dependencies=await prepareDependencies({project:checkProject,work,logDir:path.join(dir,'dependency-logs'),allowDownloads:input.allowDependencyDownloads??false,deadline:()=>state.deadline,signal,onStop});
        await atomic(path.join(dir,'dependencies.json'),dependencies);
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
        for (const c of plan.checks) {
            checkDeadline();
            const blockedBy = (c.dependsOn ?? []).filter((id: string) => results.get(id) !== 'PASS');
            if (blockedBy.length) {
                await record(c, {status:'BLOCKED', failureKind:'PREREQUISITE_FAILED', blockedBy});
                continue;
            }
            let observation: any;
            try {
                if (c.method === 'command') {
                    const o = await command(c.argv, checkProject, Math.min(120000, c.timeoutMs));
                    observation = commandObservation(c,o);
                }
                else if (c.method === 'http' || c.method === 'browser') {
                    const checkDeadline = Math.min(state.deadline, Date.now() + Math.min(c.timeoutMs, 180000));
                    const checkData = path.join(checkWork, 'data-' + hash(c.id).slice(0, 16));
                    await fs.mkdir(checkData, { recursive: true });
                    const o = await metrics.measure('check', c.method, async (span) => { const checked = await webCheck({ taskEnvironment:input.taskEnvironment,work: checkData, deadline: () => checkDeadline, signal: signal, onStop: confirmed => { onStop(confirmed); } }, checkProject, c, path.join(dir, 'checks', hash(c.id).slice(0, 16))); span.status = checked.status; return checked; });
                    observation = o;
                }
                else if (c.method === 'semantic') {
                    const semanticEvidenceRef = path.join(dir, 'semantic-evidence-' + hash(c.id).slice(0, 16) + '.json');
                    const semanticEvidence = [...observations, ...state.trustedVerificationEvidence];
                    await atomic(semanticEvidenceRef, semanticEvidence);
                    const semanticIndex = JSON.stringify({file:semanticEvidenceRef,observations:reviewObservationIndex(semanticEvidence)});
                    const semanticSchema = { type: 'object', additionalProperties: false, required: ['verdict', 'evidencePaths', 'scope', 'limitations'], properties: { verdict: { enum: ['PASS', 'FAIL', 'INCONCLUSIVE'] }, evidencePaths: { type: 'array', items: { type: 'string' } }, scope: { type: 'string' }, limitations: { type: 'string' } } };
                    let review = JSON.parse(await model('semantic', `Independent runtime context: ${JSON.stringify(verificationContext())}. Review only this original requirement against actual project files. Never claim machine execution. Original: ${prompt}\nScope: ${c.requirement}\nActual preceding runner and platform evidence index: ${semanticIndex}. ${readReviewEvidence} Repository task: ${Boolean(state.repo)}; original-repository and patch checks are NOT_APPLICABLE for a new project. Review only semantic/static quality; do not declare runtime evidence missing merely because you did not execute it yourself when it is supplied above. Do not invent new required criteria. Cite candidate-relative paths or observation:<id> for these actual observations.`, 'read-only', semanticSchema));
                    const semanticCall=input.lastRoleCallId?.();
                    const corrected = await repairSemanticReferences({ review, files: before, observations: [...observations, ...state.trustedVerificationEvidence], roots: [path.join(lastModelWork(), 'project')], knownRawRefs: knownRawRefs(), repair: async (feedback) => JSON.parse(await model('semantic-references', `Correct citation references ONLY. Do not change verdict, scope or limitations. Preserve already valid citations. Do not replace a failed or unverified observation with a claim of success. Read actual candidate files if necessary; cite only supplied current observations, candidate files or recorded raw logs. If evidence is unavailable return original references so the runtime rejects them. Original requirement: ${prompt}\nCurrent actual evidence index: ${semanticIndex}. ${readReviewEvidence}\nCitation feedback: ${JSON.stringify(feedback)}`, 'read-only', { type: 'object', additionalProperties: false, required: ['evidencePaths'], properties: { evidencePaths: { type: 'array', items: { type: 'string' } } } })) });
                    review = corrected.review;
                    const { invalidEvidencePaths, referenceCorrection } = corrected;
                    if(semanticCall)await input.settleSemanticReview?.(semanticCall,review.verdict==='FAIL'&&!invalidEvidencePaths.length&&review.evidencePaths.length>0);
                    observation = { review, invalidEvidencePaths, referenceCorrection, evidenceHint: invalidEvidencePaths.length ? 'Use candidate-relative files, observation:<actual check ID>, or an existing recorded native call log; unknown external files are not evidence.' : undefined, status: review.verdict === 'PASS' && review.evidencePaths.length && !invalidEvidencePaths.length ? 'PASS' : review.verdict === 'FAIL' ? 'FAIL' : 'INCONCLUSIVE' };
                }
                else
                    throw Error('Unsupported verification capability');
            } catch (error) {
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
            originalObservation = await observeInput(state.repo);
            const unchanged = sameFiles(state.inputManifest.files, originalObservation.files) && state.inputManifest.head === originalObservation.head && state.inputManifest.gitStatus === originalObservation.gitStatus && state.inputManifest.metadataStatus === originalObservation.metadataStatus && originalObservation.metadataStatus !== 'ERROR' && originalObservation.metadataStatus !== 'INVALID_GIT_MARKER';
            observations.push({ check: 'original-input-integrity', method: 'platform', status: unchanged ? 'PASS' : 'FAIL', baselineRef: path.join(root, 'baseline.json'), actual: originalObservation, meaning: 'Read-only observed file hashes, HEAD and dirty status compared with authorized input; no original writes are requested by runtime.' });
            await atomic(path.join(dir, 'original-input-observation.json'), originalObservation);
        }
        observations.push(...prepared.platformObservations);
        const checkedFiles = await manifest(checkProject);
        const changedInputs = Object.keys(before).filter(f => before[f] !== checkedFiles[f]);
        if (changedInputs.length)
            observations.push({ check: 'source-integrity', method: 'command', status: 'FAIL', changedInputs });
        const unchanged = JSON.stringify(before) === JSON.stringify(await manifest(project));
        const result = { verificationId, planRef: path.join(dir, 'plan.json'), candidateId: state.candidateId, contractDigest: state.acceptanceContract.digest, planDigest, coverage: plan.coverage, planReuse:usable?.from ?? null, observations, unchanged, status: observations.length && unchanged && observations.every(o => o.required === false || o.status === 'PASS') ? 'PASS' : 'FAIL' };
        await atomic(path.join(dir,'requirement-progress.json'),requirementProgress(state.acceptanceContract,result,state.candidateId));
        await atomic(path.join(dir, 'report.json'), result);
        return { report: result, originalObservation, reusablePlan };
    });
}
