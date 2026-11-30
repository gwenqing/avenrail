import type {FragmentReceipt} from '../acceptance/plan-artifact.js';
import type {browserRetryReceipt} from '../verification/browser-retry.js';
import type {DependencyFailure} from '../runtime/dependencies.js';
import type {RoleSeconds} from '../agents/role-limits.js';
import type {newRouter,Route,RouteReceipt} from '../agents/role-router.js';
import type {ModelConnection} from '../backends/model-connection.js';
import type {RuntimeMetrics} from './runtime-metrics.js';
import type {AcceptanceContract,Requirement} from '../acceptance/acceptance.js';
import type {CoverageAction,ConflictReceipt} from '../acceptance/coverage-recovery.js';
import type {ReusablePlan} from '../acceptance/plan-reuse.js';
import type {validateScopeAudit} from '../acceptance/scope-audit.js';
import type {validateCandidateReadiness} from '../agents/implementation-handoff.js';
import type {saveCheckpoint} from './checkpoint.js';
import type {BackendId} from '../backends/types.js';
import type {FollowUp,FollowUpTicket} from '../orchestration/follow-up.js';
import type {LiveIssue,LiveResult} from '../orchestration/supervisor-live.js';
import type {CandidateObservationSpec} from '../verification/candidate-observation.js';
import type {RoleConfigurationBlock} from '../runtime/errors.js';

type TaskView = {
    requirements:(Omit<Requirement,'evidenceKind'> & Partial<Pick<Requirement,'evidenceKind'>>)[];
    preserve:string[]; unknowns:string[]; nextWork:string[];
};
type DecisionFields = {
    nextBinding?:string;
    basedOnRevision:number; request:string; reason:string; evidenceRefs:string[];
    candidateId?:string; verificationId?:string; expectedObservation?:string;
    taskView?:TaskView|null; session?:'fresh'|'reuse'; onSuccess?:FollowUp;
    reuseVerificationId?:string; origin?:string;
    authorization?:{controllerRevision?:number;[key:string]:unknown};
};
export type RunDecision = DecisionFields & (
    | {kind:'inspect'|'ask'|'stop'}
    | {kind:'finalize'}
    | {kind:'delegate'; nextExecutor?:BackendId|''}
    | {kind:'verify'; verificationRequirementIds?:string[]; diagnosticGap?:string}
    | {kind:'observe'; observation:CandidateObservationSpec; verificationRequirementIds:string[]}
);

export type VerificationRecord = {
    candidateId:string; verificationId:string; contractDigest:string; planDigest:string;
    status:'PASS'|'FAIL'; observations:unknown[]; repositoryPatchSha256?:string;
    [key:string]:unknown;
};
export type VerificationOutcome = VerificationRecord | {
    purpose:'DIAGNOSTIC'; status:'DIAGNOSTIC_PASS'|'DIAGNOSTIC_FAIL'; diagnosticId:string;
    candidateId:string; contractDigest:string; planDigest:string; intentDigest?:string;
    environment:string; requirementIds:string[]; reportRef:string; observations:unknown[];
    browserRetryReceipt?:ReturnType<typeof browserRetryReceipt>;
} | {
    status:'ERROR'; error:string; candidateId:string; contractDigest:string;
    environment:string; dependencyFailure?:DependencyFailure;
};

// History also contains non-verification results. Older diagnostics can lack an intent digest.
export function isPassingDiagnostic(result:unknown):result is {
    status:'DIAGNOSTIC_PASS'; diagnosticId?:unknown; planDigest?:unknown; intentDigest?:unknown;
} {
    return typeof result==='object' && result!==null && 'status' in result && result.status==='DIAGNOSTIC_PASS';
}

// Persisted calls may predate provider and candidate binding metadata.
type StoredRoute = {id:string;role:string} & Partial<Omit<RouteReceipt,'id'|'role'>>;
export type SubmittedPlan = {
    candidateId:string; contractDigest:string; environment:string; sha256:string; ref:string; intentDigest?:string;
};
export type RunCall = {
    role:string; status:string; dir:string; work:string; stopConfirmed:boolean;
    threadId?:string; outputMessage?:string; route?:StoredRoute; resultCandidateId?:string;
    beforeSource?:string; planCandidateId?:string; submittedPlan?:SubmittedPlan; reviewPlanDigest?:string;
    planDraft?:FragmentReceipt; planFragments?:FragmentReceipt;
    emptyPlanTimeoutKey?:string; definitionTimeout?:{base?:string;ids:string[]}; fragmentContinuationKey?:string;
    configurationBlock?:RoleConfigurationBlock; alternateOf?:string; schemaDigest?:string|null;
    limitSeconds?:number|null; callDeadline?:number|null;
    failure?:unknown; repeatedProtocolFailure?:boolean; protocolError?:string;
    recoveryIssue?:LiveIssue; recoveryDecision?:{action:string;evidence:string;reason?:string};
    [key:string]:unknown;
};
export type CoverageRecord = {
    candidateId:string; verificationId:string; contractDigest:string; planDigest:string;
    accepted?:boolean; rejects?:string[];
    review?:{requirements?:{requirementId:string;verdict:string;limitation?:string;evidencePaths?:string[]}[];
        unverified?:unknown[]; conflicts?:unknown[]; corrections?:unknown[]};
    callId?:string; environment?:string; recovery?:CoverageAction; receipts?:ConflictReceipt[]; reviewRef?:string;
    [key:string]:unknown;
};

type RouteChange = {id:string;kind:string;from:Route;to:Route;at:number;reason:string;evidence:string;candidateId:string;checkpoint:string};
type RoleFailure = {
    role:string; category:string; rawRef:string; status:string; necessaryCondition:string;
    error?:string; limitSeconds?:number|null; callDeadline?:number|null; totalDeadline?:number|null; nativeFailure?:unknown;
};
type RecoveryEvent =
    | {action:'resume-verifier-fragments';role:string;at:number;sourceCall:string}
    | {action:'retry-read-only-call';role:string;at:number;sourceCall:string;attempt:number;failure:RoleFailure};

// Older checkpoints may omit the current verification pointer and the optional recovery fields.
export type RunState = {
    candidateId:string; verificationId:string; verification?:VerificationRecord|null;
    acceptanceContract?:AcceptanceContract; stopConfirmed:boolean; status:string;
    revision:number; partial?:string; liveReviews?:{result:LiveResult}[];
    activeRoute?:StoredRoute & {beforeSource?:string}; controllerCalls?:number;
    durableCheckpoint?:Awaited<ReturnType<typeof saveCheckpoint>>; checkpointManifest?:Record<string,string>|null;
    pendingRouteChange?:RouteChange; routeChanges?:RouteChange[]; lastRoleFailure?:RoleFailure;
    recoveries?:RecoveryEvent[];
    activity?:{phase:string;at?:number;startedAt?:number;call?:number;reviewPlanDigest?:string;deadline?:number|null;role?:string;attempt?:number;reason?:string};
    calls:RunCall[]; pendingDecision?:RunDecision; pendingFollowUp?:FollowUpTicket|null;
    pendingRoleReview?:number; pendingDiagnostic?:{candidateId:string;revision:number};
    configurationBlock?:RoleConfigurationBlock; planningBlock?:{rawRef:string;requirementIds?:string[]};
    lastCoverageReview?:CoverageRecord|null; executorThread?:string; executorSession?:{backend:string;id:string};
    delivery?:string; coverage?:unknown;
};

// Fields available to action handlers after run initialization and checkpoint restoration.
export type ActionState = RunState & {
    id:string; root:string; routing?:ReturnType<typeof newRouter>;
    revision:number; workCalls:number; limits:{work:number;planGroupSize?:number};
    taskView:TaskView; taskViewHistory?:unknown[]; scopeAudit?:ReturnType<typeof validateScopeAudit>;
    scopeAuditHistory?:unknown[]; candidateReadiness?:ReturnType<typeof validateCandidateReadiness>;
    candidateReadinessHistory?:unknown[]; deliverableKindAudits?:{key:string;ref:string}[];
    unsettledReviews?:(Partial<StoredRoute> & {id:string})[]; repo?:string; baseline?:Record<string,string>;
    history:{decision?:RunDecision;result?:unknown;revision:number;origin?:string}[];
    productVersions?:{id:string;at:number;revision:number}[]; planEnvironment:string; planRecords:ReusablePlan[];
    installDependencies:boolean;
    inputManifest?:unknown; baselineObservations?:unknown[]; trustedVerificationEvidence?:unknown[];
    accessEvidence?:{outsideReadDenied?:boolean;outsideWriteDenied?:boolean;[key:string]:unknown}; patch?:unknown; originalObservation?:unknown; dependencyPreparation?:unknown;
    error?:string;
};

export function lastRunCall(state:RunState) {
    const call=state.calls.at(-1);
    if(!call)throw Error('Expected a recorded role call');
    return call;
}
export function routedCallId(call:RunCall) {
    if(!call.route?.id)throw Error('Expected a bound role route receipt');
    return call.route.id;
}

export type LeasedRunState = Omit<ActionState,'taskView'|'installDependencies'|'planRecords'|'planEnvironment'> & {
    id:string; mode:string; root:string; work?:string; originalRequest:string;
    sourceManifestVersion?:number; cost:string; startedAt:number; endedAt?:number; deadline:number|null;
    limits:ActionState['limits'] & {decisions:number;roleSeconds?:RoleSeconds};
    planRecords?:ReusablePlan[]; taskView?:TaskView; planEnvironment?:string; installDependencies?:boolean;
    decisions:number; requestedRepo?:string; unlimited?:boolean; initializing?:boolean;
    connection?:ModelConnection; routing?:ReturnType<typeof newRouter>; executorBackend?:BackendId; executorModel?:string|null;
    environment?:{file?:string;names:string[];digest:string}; metrics?:RuntimeMetrics;
    coverageEnvironmentBlock?:{rawRef:string}; coverageSchemaRecoveries?:string[];
    previousErrors?:{at:number;error:string}[]; originalDeadline?:number|null; limitChanges?:unknown[];
    discardedFollowUps?:{at:number;ticket:FollowUpTicket;reason:string}[];
    ownerPid?:number; processSession?:string; probeRefs?:string[]; operatorObservations?:unknown[];
    executionSessions?:{startedAt:number;endedAt?:number;deadline:number|null;retrySealedPlanId?:string;repairSuccessMarkers?:boolean}[];
    repeatObservationCount?:number; lastObservationSignature?:string; checkpointWarning?:string; metricsWarning?:string;
};

export function hasActionState(state:LeasedRunState):state is LeasedRunState & ActionState {
    return state.taskView!==undefined && state.installDependencies!==undefined &&
        state.planRecords!==undefined && state.planEnvironment!==undefined;
}

export function recoveryEvidenceRef(state:LeasedRunState) {
    return state.coverageEnvironmentBlock?.rawRef ?? state.configurationBlock?.rawRef ??
        state.planningBlock?.rawRef ?? state.calls.at(-1)?.dir;
}

export function settleRoutedReview(state:ActionState,id:string) {
    if(!state.unsettledReviews)throw Error('Missing routed review receipts');
    state.unsettledReviews=state.unsettledReviews.filter(receipt=>receipt.id!==id);
}
