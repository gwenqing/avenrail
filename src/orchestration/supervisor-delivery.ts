import {verifyGroupEvidence} from '../verification/group-evidence.js';
import {validateRepositoryPatchChecks} from '../delivery/repository-patch.js';
import {readDeliveryReport} from '../delivery/review-bundle.js';
import {deferredDeliveryFailures} from '../delivery/delivery.js';
import {currentScopeAudit} from '../acceptance/scope-audit.js';
import {currentCandidateReadiness} from '../agents/implementation-handoff.js';
import {coverageIdentity,finalizationBinding,coverageGate,priorCoverageContracts,coverageSchema,validateCoverageReply} from '../acceptance/coverage.js';
import {correctionOutputSchema} from '../acceptance/coverage-recovery.js';
import {bindCoverageSchema,resolveCoverageQuotes,validatePlan} from '../acceptance/acceptance.js';
import {verifyReviewReceipt} from '../agents/role-router.js';
import {isDeepStrictEqual} from 'node:util';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileManifest,sameFiles,digest} from '../workspace/project.js';
import {atomic} from '../state/atomic.js';
import type {SupervisorRecord,SupervisorEvent} from './supervisor-lifecycle.js';
import type {LeasedRunState} from '../state/run-state.js';

const read=async(file:string)=>JSON.parse(await fs.readFile(file,'utf8'));

export async function publishSupervisedDelivery(state:LeasedRunState,record:SupervisorRecord,publicEvent:(event:SupervisorEvent)=>SupervisorEvent,save:()=>Promise<void>) {
    if(record.routing?.digest!==state.routing?.digest)throw Error('Supervised routing policy changed');
    await validateSupervisedDelivery(state);
    await atomic(path.join(state.delivery!,'supervision.json'),{status:'SUCCESS',supervisorId:record.id,
        model:record.model,backend:record.backend,candidateId:state.candidateId,verificationId:state.verificationId,
        requirements:state.acceptanceContract!.requirements.length,attempts:record.attempts,
        repairs:record.repairs.length,events:record.events.map(publicEvent),
        independentlyRecheckedAt:Date.now()});
    record.status='SUCCESS';record.phase='delivered';record.endedAt=Date.now();await save();
    return {...state,supervision:record};
}

// Match stored corrections to their original reviewer output before rechecking both observations.
async function confirmedCorrections(state:any, verificationDir:string) {
    const saved=state.lastCoverageReview;
    if(!saved?.receipts?.length)return [];
    const identity=coverageIdentity(state.verification);
    if(!Object.entries(identity).every(([k,v])=>saved[k]===v)||saved.environment!==state.planEnvironment)
        throw Error('Stale coverage adjudication');
    for(const receipt of saved.receipts){
        const ref=receipt.reviewRef;
        if(typeof ref!=='string'||path.dirname(ref)!==verificationDir||!/^(?:coverage-review-\d+|conflict-review-\d+-\d+)\.json$/.test(path.basename(ref)))
            throw Error('Invalid coverage adjudication location');
        const record=await read(ref);
        const kind=path.basename(ref).startsWith('conflict-review-')?'checker-review':'coverage';
        const call=state.calls.find((item:any)=>item.dir===record.callRef&&item.role===kind);
        const raw=record.assessment??record.review;
        if(!Object.entries(identity).every(([k,v])=>record[k]===v)||!call?.stopConfirmed||call.status!=='GENERATED'||
            !isDeepStrictEqual(resolveCoverageQuotes(JSON.parse(call.outputMessage),state.acceptanceContract),raw)||!raw?.corrections?.some((c:any)=>
                ['verificationId','checkId','sourceQuote','reason','failureExcerpt','replacementCheckIds'].every(k=>isDeepStrictEqual(c[k],receipt[k]))))
            throw Error('Coverage adjudication differs from its reviewer output');
    }
    return saved.receipts;
}

/** The original supervisor rechecks the fixed gate even after activating a repaired inner runtime. */
export async function validateSupervisedDelivery(state:any) {
    if(state.status!=='SUCCESS'||!state.delivery||!state.stopConfirmed)throw Error('Supervised delivery is unconfirmed');
    const source=path.join(state.delivery,'source');
    const files=await fileManifest(path.join(state.work,'project'));
    const stored=(await read(path.join(state.root,'candidates',state.candidateId,'manifest.json'))).files;
    const binding=finalizationBinding(state,{candidateId:state.candidateId,verificationId:state.verificationId},files,stored);
    if(!binding.accepted||!sameFiles(files,await fileManifest(source)))throw Error('Supervised delivery source binding rejected');
    const scope=currentScopeAudit(state);
    // Scope audit is always required; stale scope cannot be waived
    if(!scope?.accepted)throw Error('Supervised delivery scope audit is missing or stale');
    const readiness=currentCandidateReadiness(state,files,scope.review.deliverables);
    // Implementation readiness is always required; cannot be skipped
    if(!readiness?.accepted)throw Error('Supervised delivery implementation readiness is missing, rejected or stale');
    const report=await readDeliveryReport(state.delivery);
    await verifyReviewReceipt(state,report?.coverage);
    // Verification report MUST exist and have observations
    if(!report?.verification)throw Error('Supervised delivery verification report is missing');
    if(!report.verification.observations || report.verification.observations.length === 0)throw Error('Supervised independent delivery gate rejected: missing verification observations');
    const plan=await read(path.join(state.root,'verifications',state.verificationId,'plan.json'));
    if(validatePlan(plan,state.acceptanceContract,state.originalRequest)!==state.verification.planDigest)
        throw Error('Supervised sealed plan changed');
    const deliveredFiles=await fileManifest(state.delivery);
    const patchIds=new Set<string>(scope.review.repositoryPatchRequirementIds??[]);
    validateRepositoryPatchChecks(plan,patchIds);
    if(patchIds.size&&!state.verification.repositoryPatchSha256)throw Error('Missing verified delivery patch digest');
    if(state.verification.repositoryPatchSha256&&deliveredFiles['change.patch']?.split(':',1)[0]!==state.verification.repositoryPatchSha256)throw Error('Supervised delivery patch differs from verified candidate patch');
    const deliveryFailures=deferredDeliveryFailures(readiness.deferredDelivery,deliveredFiles,report.verification.observations,state.candidateId,Boolean(state.repo||scope.review.repositoryPatchRequestQuote));
    if(deliveryFailures.length)throw Error('Supervised delivery artifacts rejected: '+deliveryFailures.join('; '));
    const verificationDir=path.join(state.root,'verifications',state.verificationId);
    await verifyGroupEvidence({dir:verificationDir,plan,report:report.verification,environment:state.planEnvironment,contract:state.acceptanceContract,original:state.originalRequest});
    const indexRef=state.lastCoverageReview?.inputIndex;
    let expectedReadReceipt;
    if(indexRef!==undefined||report.coverage?.readReceipt!==undefined){
        if(typeof indexRef!=='string'||path.dirname(path.dirname(indexRef))!==verificationDir||
            !/^review-input-[a-zA-Z0-9]+$/.test(path.basename(path.dirname(indexRef)))||path.basename(indexRef)!=='index.json')
            throw Error('Invalid coverage input index location');
        const index=await read(indexRef);
        if(!index.readReceipt||!Object.entries(coverageIdentity(state.verification)).every(([k,v])=>index[k]===v))
            throw Error('Coverage input index binding rejected');
        expectedReadReceipt=index.readReceipt;
    }
    const coverageCall=state.calls.findLast((call:any)=>call.role==='coverage');
    const priorReports=state.history.filter((h:any)=>h.result?.candidateId===state.candidateId&&h.result?.verificationId&&
        h.result.verificationId!==state.verificationId).map((h:any)=>h.result);
    if(coverageCall?.alternateOf){
        const schema=bindCoverageSchema(coverageSchema,state.acceptanceContract,plan);
        schema.properties.corrections=correctionOutputSchema(coverageSchema.properties.corrections,priorReports,state.acceptanceContract);
        validateCoverageReply(schema,coverageCall.outputMessage);
        if(!isDeepStrictEqual(resolveCoverageQuotes(JSON.parse(coverageCall.outputMessage),state.acceptanceContract),report.coverage))
            throw Error('Recovered coverage differs from the independent reviewer output');
    }
    const gate=coverageGate({contract:state.acceptanceContract,original:state.originalRequest,plan,expectedReadReceipt,
        environment:state.planEnvironment,planRecords:state.planRecords,priorReceipts:await confirmedCorrections(state,verificationDir),
        review:report.coverage,report:report.verification,files:{...files,...Object.fromEntries(Object.entries(deliveredFiles).map(([k,v])=>['delivery/'+k,v]))},
        priorReports,ancestors:await priorCoverageContracts(state.root,state.acceptanceContract,priorReports,state.originalRequest),
        evidenceRoots:[state.delivery,...typeof coverageCall?.work==='string'?[path.join(coverageCall.work,'project')]:[]],
        knownRawRefs:state.calls.flatMap((c:any)=>['stdout.jsonl','stderr.log','summary.json','intent.json'].map(f=>path.join(c.dir,f)))});
    // Coverage gate must pass; no exceptions
    if(!gate.accepted)throw Error('Supervised independent delivery gate rejected: '+gate.rejects.join('; '));
    if(digest(JSON.stringify(files))!==state.candidateId)throw Error('Supervised candidate digest mismatch');
}
