import {lastRunCall,settleRoutedReview,type RunDecision,type VerificationOutcome} from '../state/run-state.js';
import {evidenceRepairs} from '../verification/evidence-repair.js';
import {checkDiagnosticRedispatch, stalledBrowserRoutes, repeatedPreflightAfterReplan, pendingSupervisorOrder, supervisorRequiresImplementation, publishedDiagnosticEvidence} from './supervisor-live.js';
import {RoleConfigurationError, SupervisorReviewUnavailable, VerifierDraftTimeout} from '../runtime/errors.js';
import {rememberRejection} from '../agents/role-router.js';
import {currentScopeAudit} from '../acceptance/scope-audit.js';
import {DependencyPreparationError} from '../runtime/dependencies.js';
import {repeatedUnobservedTransitions} from '../verification/failed-paths.js';
import {executeVerification, verificationIntentDigest} from '../verification/verification.js';
import {currentCoverageReview} from '../acceptance/coverage.js';
import {digest as hash, fileManifest as manifest} from '../workspace/project.js';
import path from 'node:path';
import {productRoot} from '../workspace/product-version.js';
import type {createRoleRecovery} from './role-recovery.js';
import type {ActionContext} from './action-context.js';
import type {RunNextInput} from './next.js';
import {ensureImplementationReadiness} from './action-acceptance.js';

export async function verifyAction(context:ActionContext,d:Extract<RunDecision,{kind:'verify'}>,options:{
    input:RunNextInput; command:Parameters<typeof executeVerification>[0]['command'];
    handoff:ReturnType<typeof createRoleRecovery>['handoff']; consumeRetryId:()=>string|undefined;
 }):Promise<VerificationOutcome> {
    const {state,root,work,project,prompt,deadline,metrics,routing,signal,model,store,taskEnvironment,verificationContext,knownRawRefs,save}=context;
    const {input,command,handoff,consumeRetryId}=options;
    const contract=state.acceptanceContract;
    if(!contract)throw Error('Missing registered acceptance contract');
    if(supervisorRequiresImplementation(state))
        throw Error('Supervisor directed an implementation change. Inspect its receipt before starting another verifier on this candidate.');
    const order=pendingSupervisorOrder(state);
    if(order?.advice.observation)throw Error('Supervisor requires a candidate observation before verification.');
    const ids=order?.advice.verificationRequirementIds;
    if(ids&&(ids.length!==d.verificationRequirementIds?.length||!ids.every(id=>d.verificationRequirementIds?.includes(id))))
        throw Error('Verification differs from the outstanding Supervisor scope: '+JSON.stringify(ids));
    try {
        if (d.candidateId !== state.candidateId || !state.candidateId)
            throw Error('Verification candidate mismatch');
        const diagnostic=Boolean(d.verificationRequirementIds?.length);
        const diagnosticEvidence=await publishedDiagnosticEvidence(root,state,true);
        const repairs=(await evidenceRepairs(root,state)).filter(repair=>!diagnostic||
            repair.requirementIds.every(id=>d.verificationRequirementIds?.includes(id)));
        const missingConsumer=repairs.some(repair=>repair.consumerRequirements.some(id=>
            !diagnosticEvidence.requirements[id]?.checks.includes(repair.consumer)));
        if(diagnostic&&!missingConsumer)checkDiagnosticRedispatch(d,diagnosticEvidence.requirements,state);
        const fixedReview=diagnostic?null:currentCoverageReview(state);
        // Failed generation clears the current verification, but the sealed repair baseline still exists.
        const lastReview=diagnostic?null:state.lastCoverageReview;
        const repairReview=fixedReview??(!state.verification&&lastReview?.recovery?.kind==='collect-evidence'&&
            lastReview.candidateId===state.candidateId&&lastReview.contractDigest===contract.digest&&
            lastReview.environment===state.planEnvironment?lastReview:null);
        const recovery=repairReview?.recovery;
        if(recovery?.nextAction==='finalize')throw Error('Current verification is fixed for '+recovery.kind+'. Use finalize to review its evidence. '+JSON.stringify(recovery));
        const repairIds=recovery?.kind==='collect-evidence'?recovery.requirementIds:undefined;
        const repairVerificationId=repairIds?.length?repairReview?.verificationId:undefined;
        await ensureImplementationReadiness(context);
        if(!diagnostic)store.invalidateVerification();
        else if(state.verification?.status==='PASS')state.pendingDiagnostic={candidateId:state.candidateId,revision:state.revision};
        await save();
        const before = await manifest(project);
        if (hash(JSON.stringify(before)) !== state.candidateId) throw Error('Candidate changed before verification');
        // Behavioral verification must not be blocked by packaging. Finalize prepares and checks delivery.
        const prepared = {platformObservations:[] as unknown[]};
        if(!diagnostic)state.trustedVerificationEvidence=prepared.platformObservations;
        const interruptedPlanId=diagnostic?undefined:consumeRetryId();
        const intentDigest=diagnostic?verificationIntentDigest(d):undefined;
        const submittedPlans=intentDigest?state.calls.flatMap(c=>{
            const record=c.submittedPlan;
            return c.role==='verifier'&&c.status==='GENERATED'&&c.stopConfirmed&&!c.protocolError&&record?.intentDigest===intentDigest&&
                record.candidateId===state.candidateId&&record.candidateId===c.planCandidateId&&record.contractDigest===contract.digest&&
                record.environment===state.planEnvironment&&typeof c.dir==='string'&&record.ref===path.join(c.dir,'plan-artifact.json')?[record]:[];
        }):undefined;
        const preflightRepeat=repeatedPreflightAfterReplan(state);
        const {steps:diagnosticSteps,paths}=diagnosticEvidence;
        const diagnosticFailures=stalledBrowserRoutes(paths,preflightRepeat);
        const order=pendingSupervisorOrder(state);
        const probe=order?.advice.browserRetry;
        const prior=probe&&paths.find(p=>p.verificationId===probe.diagnosticId&&p.requirementIds.some(id=>(order!.advice.verificationRequirementIds??[order!.advice.target]).includes(id)));
        const entry=probe?.entry??prior?.entry;
        const requirementId=probe?.requirementId??prior?.requirementIds.find(id=>(order!.advice.verificationRequirementIds??[order!.advice.target]).includes(id));
        if(probe&&(!entry||!requirementId))throw Error('The pending browser retry needs a bound diagnostic entry and requirement.');
        const approvedBrowserRetry=probe&&entry&&requirementId?{...probe,entry,requirementId,supervisorRef:order!.ref}:undefined;
        const unresolved=diagnostic?paths.filter(route=>route.requirementIds.some(id=>{
            const receipt=diagnosticEvidence.requirements[id];
            return receipt?.status==='UNRESOLVED'&&receipt.reportRef===route.reportRef;
        })):[];
        const verified = await executeVerification({ history:state.history,evidenceRepairs:repairs,approvedBrowserRetry,
            unresolvedTransitions:repeatedUnobservedTransitions(unresolved,paths),diagnosticFailures,submittedPlans,repositoryPatchRequirementIds:currentScopeAudit(state)?.review.repositoryPatchRequirementIds,reviewPlanChange:input.onHandoff?async issue=>{await handoff('verification-plan',issue);}:undefined, repairVerificationId, repairRequirementIds:repairIds, state: { candidateId: state.candidateId, acceptanceContract: contract, revision: state.revision, deadline, repo: state.repo, inputManifest: state.inputManifest, trustedVerificationEvidence: state.trustedVerificationEvidence, planRecords:state.planRecords, planEnvironment:state.planEnvironment, planGroupSize:state.limits.planGroupSize }, root, work, project, productRoot, prompt, d, before, prepared, model, command, verificationContext:()=>({...verificationContext(),recentDiagnosticSteps:diagnosticSteps}), lastRoleCallId:()=>state.calls.at(-1)?.route?.id,
            settleSemanticReview:async (callId,rejected)=>{if(routing){
                if(rejected)rememberRejection(routing,state.candidateId,callId);
                settleRoutedReview(state,callId);
                await save();}},lastModelWork: () => lastRunCall(state).work, knownRawRefs, allowDependencyDownloads:state.installDependencies,taskEnvironment:taskEnvironment.values,signal, onStop: confirmed => { state.stopConfirmed = confirmed; }, isStopped: () => state.stopConfirmed, wrapPlan: input.wrapPlan, retrySealedPlanId:interruptedPlanId, repairSuccessMarkers:interruptedPlanId?input.repairSuccessMarkers:undefined, metrics });
        if (verified.originalObservation)
            state.originalObservation = verified.originalObservation;
        if(verified.kind==='diagnostic'){
            const observed=verified.diagnostic;
            if(observed.candidateId!==state.candidateId||observed.contractDigest!==contract.digest||
                observed.intentDigest!==intentDigest||verificationIntentDigest(observed.intent)!==intentDigest)
                throw Error('Diagnostic result differs from the current candidate, contract or requested observation');
            if(observed.status==='FAIL'&&state.verification?.status==='PASS')store.invalidateVerification(true);
            delete state.pendingDiagnostic;
            return {purpose:'DIAGNOSTIC',status:`DIAGNOSTIC_${observed.status}`,diagnosticId:observed.diagnosticId,
                candidateId:observed.candidateId,contractDigest:observed.contractDigest,planDigest:observed.planDigest,intentDigest:observed.intentDigest,
                browserRetryReceipt:observed.browserRetryReceipt,requirementIds:observed.requirementIds,reportRef:observed.reportRef,environment:observed.environment,
                observations:observed.observations.map((o:any)=>({check:o.check,method:o.method,status:o.status,
                    required:o.required,evidenceKind:o.evidenceKind,requirementIds:o.requirementIds,
                    candidateId:o.candidateId,contractDigest:o.contractDigest,failureKind:o.failureKind,error:o.error}))};
        }else{
            store.publishVerification(verified.report);
            state.planRecords.push(verified.reusablePlan);
            return verified.report;
        }
    } catch (verifyError) {
        if(state.pendingDiagnostic&&state.stopConfirmed){
            if(state.verification?.status==='PASS')store.invalidateVerification(true);
            delete state.pendingDiagnostic;
        }
        if(verifyError instanceof RoleConfigurationError||verifyError instanceof VerifierDraftTimeout||verifyError instanceof SupervisorReviewUnavailable)throw verifyError;
        // Catch verify-specific errors and record them as ERROR result instead of re-throwing
        // Do NOT re-throw - allow decision to be recorded to history with ERROR status
        return { status:'ERROR',error:String(verifyError),candidateId:state.candidateId,
            contractDigest:contract.digest,environment:state.planEnvironment,
            ...(verifyError instanceof DependencyPreparationError&&verifyError.dependencyFailure?
                {dependencyFailure:verifyError.dependencyFailure}:{}) };
    }
}
