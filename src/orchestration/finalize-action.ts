import type {RunDecision} from '../state/run-state.js';
import {verifyGroupEvidence} from '../verification/group-evidence.js';
import {verifyReviewReceipt} from '../agents/role-router.js';
import {currentScopeAudit} from '../acceptance/scope-audit.js';
import {prepareReviewBundle} from '../delivery/review-bundle.js';
import {deferredDeliveryFailures, prepareDeliveryArtifacts} from '../delivery/delivery.js';
import {rejectedCoveragePlans, finalizationBinding} from '../acceptance/coverage.js';
import {fileManifest as manifest, sameFiles} from '../workspace/project.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {ActionContext} from './action-context.js';
import {ensureImplementationReadiness} from './action-acceptance.js';
import {reviewActionCoverage} from './review-action-coverage.js';
import {historicalReports,checkCoverageEnvironment} from './coverage-history.js';

export async function finalizeAction(context:ActionContext,d:Extract<RunDecision,{kind:'finalize'}>) {
    const {state,root,work,project,prompt,deadline,signal,metrics,routing,taskEnvironment,store}=context;
    async function prepareDelivery(currentFiles: Record<string, string>) {
        const prepared = await prepareDeliveryArtifacts({ state: { patchRequested:Boolean(currentScopeAudit(state)?.review.repositoryPatchRequestQuote),candidateId: state.candidateId, repo: state.repo, inputManifest: state.inputManifest, baseline: state.baseline, accessEvidence: state.accessEvidence, baselineObservations: state.baselineObservations, deadline }, root, work, project, currentFiles, signal, onStop: confirmed => { state.stopConfirmed = confirmed; }, metrics });
        if (prepared.originalObservation)
            state.originalObservation = prepared.originalObservation;
        if (prepared.patch)
            state.patch = prepared.patch;
        return prepared;
    }
    const readiness=await ensureImplementationReadiness(context);
    const v = state.verification;
    const currentFiles = await manifest(project);
    const storedCandidate = await fs.readFile(path.join(root, 'candidates', state.candidateId || 'none', 'manifest.json'), 'utf8').then(JSON.parse).catch(() => null);
    const storedFiles = storedCandidate?.files ?? storedCandidate;
    const binding = finalizationBinding(state, d, currentFiles, storedFiles);
    if (!binding.accepted) {
        return { rejected: binding.rejects };
    }
    if(!v || !state.acceptanceContract)throw Error('Missing bound verification');
    if ((await rejectedCoveragePlans(root,{...state,acceptanceContract:state.acceptanceContract})).has(v.planDigest)) {
        return { rejected: ['This plan lacks required evidence. Run verify with checks that exercise the missing requirements.'], nextAction: 'verify' };
    }
    const priorReports=historicalReports(state,v.verificationId);
    const verificationDir = path.join(root, 'verifications', v.verificationId);
    const planRef = path.join(verificationDir, 'plan.json');
    const sealedPlan = JSON.parse(await fs.readFile(planRef, 'utf8'));
    await checkCoverageEnvironment(state,root,v,sealedPlan,priorReports);
    const { preparation, platformObservations } = await prepareDelivery(currentFiles);
    const deliveryFiles=await manifest(preparation);
    if(v.repositoryPatchSha256&&v.repositoryPatchSha256!==deliveryFiles['change.patch']?.split(':',1)[0])throw Error('Published patch differs from verified candidate patch');
    const deliveryFailures=deferredDeliveryFailures(readiness.deferredDelivery,deliveryFiles,platformObservations,state.candidateId,Boolean(state.repo||currentScopeAudit(state)?.review.repositoryPatchRequestQuote));
    if(deliveryFailures.length)throw Error('DELIVERY_INCOMPLETE: '+deliveryFailures.join('; '));
    const finalReport = { ...v, observations: [...v.observations, ...platformObservations], status: v.status === 'PASS' && platformObservations.every(o => o.status === 'PASS') ? 'PASS' as const : 'FAIL' as const };
    await verifyGroupEvidence({dir:verificationDir,plan:sealedPlan,report:finalReport,environment:state.planEnvironment,contract:state.acceptanceContract,original:prompt});
    const bundle=await prepareReviewBundle(preparation,root,{candidateId:state.candidateId,verification:finalReport,
        acceptanceContract:state.acceptanceContract,baseline:state.baseline,originalRequest:prompt},sealedPlan,state.history);
    const stagedReview=await manifest(path.join(preparation,'review'));
    const stagedDelivery={...deliveryFiles,...Object.fromEntries(Object.entries(stagedReview).map(([name,value])=>['review/'+name,value]))};
    const {coverage,recovery,review,coverageRecord}=await reviewActionCoverage(context,{
        verification:v,request:d.request,verificationDir,planRef,sealedPlan,finalReport,priorReports,currentFiles,deliveryFiles,preparation,bundle});
    const finalizationRejects=[...coverage.rejects];
    if(!sameFiles(currentFiles,await manifest(project)))finalizationRejects.push('Task source changed during final coverage review');
    if(!sameFiles(stagedDelivery,await manifest(preparation)))finalizationRejects.push('Prepared delivery changed during final coverage review');
    if(!await bundle.unchanged())finalizationRejects.push('Prepared acceptance attachments changed during final coverage review');
    if (!coverage.accepted || finalizationRejects.length) {
        return { rejected: finalizationRejects, recovery, nextAction:recovery?.nextAction, coverageReview: review, coverageRef: path.join(root, 'verifications', v.verificationId, 'coverage.json') };
    }
    const identity=await verifyReviewReceipt(state,review);
    const delivery = path.join(root, 'delivery-' + v.verificationId);
    await bundle.finish({coverage:review,conflictReceipts:coverageRecord.receipts,routeReceipt:identity,routeWriters:routing?.writers,
        routeCalls:routing?state.calls.map((c:any)=>({...c.route,transport:c.transport,acp:c.acp,resultCandidateId:c.resultCandidateId,status:c.status,stopConfirmed:c.stopConfirmed,reportedCostUsd:c.reportedCostUsd,usage:c.usage,outputObtained:c.status==='GENERATED'&&!c.protocolError})):undefined},
        taskEnvironment.names,state.productVersions?.at(-1)?.id);
    await fs.rename(preparation, delivery);
    store.publishDelivery(delivery, review);
    return { delivered: delivery, observations:platformObservations, coverage: 'Machine observations plus explicitly scoped semantic review; not a formal completeness proof.' };
}
