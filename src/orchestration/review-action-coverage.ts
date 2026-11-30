import {settleRoutedReview,lastRunCall,routedCallId,type VerificationRecord} from '../state/run-state.js';
import {coverageAction, correctionOutputSchema, reviewInputsRead} from '../acceptance/coverage-recovery.js';
import {rememberRejection} from '../agents/role-router.js';
import {readReviewEvidence, writeCoverageInputs, reviewObservationIndex} from '../acceptance/review-evidence.js';
import {bindCoverageSchema, coverageCheckBindings, resolveCoverageQuotes} from '../acceptance/acceptance.js';
import {coverageSchema, coverageGate, coverageIdentity, currentCoverageReview, verifiedSuccessMarkerCorrections, priorCoverageContracts} from '../acceptance/coverage.js';
import path from 'node:path';
import {atomic} from '../state/atomic.js';
import type {ActionContext} from './action-context.js';

export async function reviewActionCoverage(context:ActionContext,input:{
    verification:VerificationRecord; request:string; verificationDir:string; planRef:string; sealedPlan:any; finalReport:VerificationRecord; priorReports:any[];
    currentFiles:Record<string,string>; deliveryFiles:Record<string,string>; preparation:string;
    bundle:{attachmentIndex:string;files:Record<string,string>};
}) {
    const {state,prompt,root,routing,verificationContext,model,save,knownRawRefs}=context;
    const {request,verificationDir,planRef,sealedPlan,finalReport,priorReports,currentFiles,deliveryFiles,preparation,bundle}=input;
    const contract=state.acceptanceContract;
    if(!contract)throw Error('Missing registered acceptance contract');
    const v=input.verification;
    const reportRef = path.join(verificationDir, 'coverage-input-' + state.revision + '.json');
    await atomic(reportRef, {current:finalReport, priorReports});
    const markerCorrections = verifiedSuccessMarkerCorrections(sealedPlan,finalReport,priorReports);
    const currentEvidence = {planRef,reportRef,observations:reviewObservationIndex(finalReport.observations)};
    const priorEvidence = priorReports.map((report: any) => ({
        verificationId:report.verificationId, planRef:report.planRef, status:report.status,
        failures:reviewObservationIndex(report.observations.filter((o:any)=>o.status!=='PASS')),
    }));
    const previousCoverage=currentCoverageReview(state);
    const priorReceipts=previousCoverage?.environment===state.planEnvironment?previousCoverage.receipts??[]:[];
    const reviewRef=path.join(verificationDir,'coverage-review-'+state.revision+'.json');
    const inputs=await writeCoverageInputs(verificationDir,sealedPlan,finalReport,bundle.attachmentIndex);
    const accessPrompt='First open the coverage input index at '+JSON.stringify(inputs.indexFile)+
        '. Read its readReceipt and return it verbatim. Open the listed check files for their actual definitions and observations, and inspect the absolute read-only project snapshot supplied for this call. If any existing input could not be opened, list its exact path and error in unreadInputs; use an empty readReceipt if the index itself could not be read. If you read the inputs but a necessary behavior was never exercised, leave unreadInputs empty and describe the missing evidence in the requirement row.'+
        ' Open deliveryAttachmentIndex from that input. Its relative paths resolve beside attachments.json. For delivery requirements, open the relevant actual staged plan, check records, ordered steps, screenshots and logs as required, and inspect the replay arguments against the sealed check. Cite the files inspected. The CLI will publish these same staged bytes only after coverage approval. The final report index and coverage verdict are written after approval, so review the staged files at their supplied paths. A staged file does not substitute for a passing, bound check or missing product evidence.';
    const diagnosticFailures=state.history.filter((h:any)=>h.result?.status==='DIAGNOSTIC_FAIL'&&h.result.candidateId===state.candidateId&&h.result.contractDigest===contract.digest)
        .map((h:any)=>({requirementIds:h.result.requirementIds,reportRef:h.result.reportRef}));
    const coveragePrompt=`Earlier scoped diagnostic failures on this candidate: ${JSON.stringify(diagnosticFailures)}. Inspect any affected requirement against fresh evidence. SEALED CHECK REFERENCE MAP (metadata only, not a claim of correctness): ${JSON.stringify(coverageCheckBindings(contract,sealedPlan))}. For each requirement row, checkIds MUST contain only IDs from that row in this map. A passing check bound to another requirement or evidence kind cannot be additionally cited, even if its browser steps also touch the same UI. Do not copy rejected checkIds from previous reviews. Independently judge sufficiency; retain FAIL/INCONCLUSIVE and empty checkIds when appropriate. Independent runtime context: ${JSON.stringify(verificationContext())}. Controller finalization request: ${request}. Previous coverage review and runtime rejection feedback for this exact verification: ${JSON.stringify(currentCoverageReview(state))}. Treat this feedback as observations to independently check, not permission to waive failures. The platform-proven success-marker corrections, if present, retain the old failures and reconcile only their old stdout matchers using the unchanged command and a fresh passing observation: ${JSON.stringify(markerCorrections)}. Inspect them alongside the actual evidence. Do not list them again among local reviewer corrections. A local reviewer correction may name multiple invalid checks from the same single prior plan; each needs its own exact reference and original-source reason. Independently review FULL ORIGINAL request, current candidate, frozen plan, actual observations and prior failures. Return concise coverage, never use implementation self-report as fact. Return exactly one row for EVERY acceptanceContract requirement, with its unchanged requirementId and sourceQuote. All rows, including semantic ones, need checkIds of actual passing checks mapped to that ID in the sealed plan. Do not replace a behavior or artifact requirement with a semantic row. Semantic rows additionally need actual candidate-relative file paths (e.g. README.md) and a scoped executed review. Independently compare the actual argv/interactions and assertion against the requirement: existence-only, no-op, self-report or unrelated checks do NOT prove behavior even when labelled behavior and exited zero. Such rows remain INCONCLUSIVE. A registry may itself miss original scope; report any necessary omitted original requirement as required=true in unverified, never invent a PASS row. Sealed plan file: ${planRef}. ${readReviewEvidence} Missing evidence for necessary original requirements stays INCONCLUSIVE. All original requirements must be covered. Repository task: ${Boolean(state.repo)}; original-input-integrity applies only to an input repository. Patch application applies to an input repository or an explicitly requested patch against the empty baseline. unverified items must explicitly say required; optional unknowns do not block delivery. Only original necessary requirements are required, each with an exact sourceQuote. Do not add new scope or impose optional optimizations. Already adjudicated failures for this exact verification: ${JSON.stringify(priorReceipts.map((r:any)=>[r.verificationId,r.checkId]))}. Do not resubmit them. For an outstanding invalid checker, cite a literal failureExcerpt from its recorded error/stdout/stderr, an exact sourceQuote from the affected registered requirement, and the current replacementCheckIds proving every affected requirement. Explain exactly how the cited evidence disproves the old checker. If the mismatch might reflect a real product defect or missing evidence, leave it open and identify the missing observation. Correct at most one prior verification plan only for a demonstrably invalid check, preserving original business expectation; cite exact prior verification/check and source quote. Do not turn product failures into checker corrections. Original request:\n${prompt}\nCurrent report index:\n${JSON.stringify(currentEvidence)}\nPrepared delivery artifacts: ${JSON.stringify(deliveryFiles)}\nPrior failure index (full reports in priorReports in the current coverage-input file):\n${JSON.stringify(priorEvidence)}`;
    const reviewSchema=bindCoverageSchema(coverageSchema,contract,sealedPlan);
    reviewSchema.properties.corrections=correctionOutputSchema(coverageSchema.properties.corrections,priorReports,contract);
    const requestReview=async (hint:string)=>resolveCoverageQuotes(JSON.parse(await model('coverage',accessPrompt+'\n'+hint+'\n'+coveragePrompt,
        'read-only',reviewSchema,undefined,undefined,undefined,preparation)),contract);
    const priorFeedback=previousCoverage?.recovery?.kind==='repair-review'
        ? 'The gate rejected fields in the previous review of these same observations. Recheck the cited fields against their raw sources: '+JSON.stringify(previousCoverage.recovery.reasons).slice(0,2400) : '';
    let review=await requestReview(priorFeedback);
    let coverageCall=lastRunCall(state);
    // An unread input can be retried in place. Preserve any explicit rejection for normal adjudication.
    if(!reviewInputsRead(review,inputs.readReceipt)&&!review?.requirements?.some((row:any)=>row.verdict==='FAIL')){
        await atomic(path.join(verificationDir,'unread-inputs-'+state.revision+'-'+state.calls.length+'.json'),
            {...coverageIdentity(v),indexFile:inputs.indexFile,review,callRef:coverageCall.dir});
        if(routing){
            settleRoutedReview(state,routedCallId(coverageCall));
            await save();
        }
        review=await requestReview('Previous attempt could not inspect the evidence. From any working directory read this absolute index with cat, then open the relevant files by their absolute paths: '+JSON.stringify(inputs.indexFile));
        coverageCall=lastRunCall(state);
    }
    const gateInput={expectedReadReceipt:inputs.readReceipt,environment:state.planEnvironment,planRecords:state.planRecords,reviewRef,contract:contract,plan:sealedPlan,review,
        original:prompt,report:finalReport,files:{...currentFiles,
            ...Object.fromEntries(Object.entries(deliveryFiles).map(([key,value])=>['delivery/'+key,value])),
            ...Object.fromEntries(Object.entries(bundle.files).map(([key,value])=>['delivery/review/'+key,value]))},
        priorReports,ancestors:await priorCoverageContracts(root,contract,priorReports,prompt),evidenceRoots:[path.join(coverageCall.work,'project'),preparation],knownRawRefs:knownRawRefs()};
    let coverage=coverageGate({...gateInput,priorReceipts});
    let recovery=coverageAction(contract,review,coverage.rejects);
    const persistReview=async()=>{
        const record={environment:state.planEnvironment,inputIndex:inputs.indexFile,recovery,...coverageIdentity(v),
            ...routing?{callId:routedCallId(coverageCall)}:{},review,...coverage,receipts:coverage.receipts??priorReceipts};
        await atomic(path.join(verificationDir,'coverage.json'),record);
        state.lastCoverageReview=record;
        await save();
        return record;
    };
    if(routing){
        const id=routedCallId(coverageCall);
        if(review.requirements?.some((row:any)=>row.verdict==='FAIL'))rememberRejection(routing,state.candidateId,id);
        settleRoutedReview(state,id);
    }
    await atomic(reviewRef,{...coverageIdentity(v),review,callRef:coverageCall.dir});
    let coverageRecord=await persistReview();
    // Process a fixed report in place. Every iteration must settle an outstanding check or exit.
    while(recovery?.kind==='reconcile-history'){
        const targetId=recovery.conflicts[0].verificationId;
        const target=recovery.conflicts.filter(c=>c.verificationId===targetId);
        const prior=priorReports.find((p:any)=>p.verificationId===targetId);
        const checkIds=target.map(c=>c.checkId);
        const affected=prior.observations.filter((o:any)=>checkIds.includes(o.check));
        const assessment=JSON.parse(await model('checker-review',
            'Independently adjudicate these specific historical failures against the fixed original contract. Read the old plan and raw observations, then the current checks and actual observations for the affected requirements. Only correct a demonstrably invalid checker. Preserve the original business expectation. Cite its exact failure excerpt, registered source quote, and current passing replacement check IDs covering all affected requirements. A later PASS alone is insufficient. If a product defect remains possible or evidence is missing, leave the correction out and specify the first missing observation or concrete reproduction in finding. Do not write or execute anything. Original request: '+prompt+
            '\nOpen checks: '+JSON.stringify(target)+'\nOld plan: '+prior.planRef+'\nCurrent plan: '+planRef+'\nEvidence index: '+reportRef+'\nCurrent check bindings: '+JSON.stringify(coverageCheckBindings(contract,sealedPlan)),
            'read-only',{type:'object',additionalProperties:false,required:['corrections','finding'],properties:{
                corrections:correctionOutputSchema(coverageSchema.properties.corrections,[{...prior,observations:affected}],contract),finding:{type:'string'}}}));
        const assessmentRef=path.join(verificationDir,'conflict-review-'+state.revision+'-'+state.calls.length+'.json');
        await atomic(assessmentRef,{...coverageIdentity(v),target,assessment,callRef:lastRunCall(state).dir});
        const allowed=Array.isArray(assessment.corrections)&&assessment.corrections.every((c:any)=>c.verificationId===targetId&&checkIds.includes(c.checkId));
        if(allowed&&assessment.corrections.length){
            // The full review stays byte-for-byte equal to its role receipt.
            const adjudicated=coverageGate({...gateInput,review:{...review,corrections:assessment.corrections},
                reviewRef:assessmentRef,priorReceipts:coverageRecord.receipts});
            coverage=coverageGate({...gateInput,priorReceipts:adjudicated.receipts??coverageRecord.receipts});
        }
        const next=coverageAction(contract,review,coverage.rejects);
        if(next?.kind==='reconcile-history'&&next.conflicts.length>=recovery.conflicts.length){
            recovery={kind:'collect-evidence',nextAction:'verify',requirementIds:[...new Set<string>(affected.flatMap((o:any)=>o.requirementIds??[]))],
                reasons:[String(assessment.finding||'Historical failure lacks a bound replacement observation: '+targetId)],conflicts:next.conflicts};
        }else recovery=next;
        coverageRecord=await persistReview();
    }
    if(recovery?.kind==='read-review-inputs'){
        state.status='NO_NEW_OBSERVATION';
        state.error='Coverage inputs could not be reviewed for the fixed verification. Index: '+inputs.indexFile+
            '. Last coverage call: '+coverageCall.dir;
    }
    return {coverage,recovery,review,coverageRecord};
}
