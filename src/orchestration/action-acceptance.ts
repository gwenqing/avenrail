import {settleRoutedReview,lastRunCall,routedCallId} from '../state/run-state.js';
import type {RunDecision} from '../state/run-state.js';
import {rememberRejection} from '../agents/role-router.js';
import {currentCandidateReadiness, reviewCandidateReadiness, validateCandidateReadiness} from '../agents/implementation-handoff.js';
import {auditOriginalScope, currentScopeAudit, scopeAuditPolicy, specializeDeliverableKinds, validateScopeAudit} from '../acceptance/scope-audit.js';
import {mergeContract, validateContract} from '../acceptance/acceptance.js';
import {digest as hash, fileManifest as manifest, sameFiles} from '../workspace/project.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {atomic} from '../state/atomic.js';
import type {ActionContext} from './action-context.js';

export async function registerActionScope({state,prompt,root,store,model,save}:ActionContext,d:RunDecision) {
    if (d.taskView) {
        const view = d.taskView;
        if (!Array.isArray(view.requirements))
            throw Error('Acceptance requirements must be an array');
        if (!state.acceptanceContract) {
            for (const old of state.taskView.requirements.filter((r: any) => r.id !== 'original')) {
                if (!view.requirements.some((r: any) => r.id === old.id && r.text === old.text && r.sourceQuote === old.sourceQuote))
                    throw Error('Legacy requirement missing from acceptance migration: ' + old.id);
            }
        }
        const contract = mergeContract(state.acceptanceContract, view.requirements, prompt);
        if (contract.digest !== state.acceptanceContract?.digest) {
            await fs.mkdir(path.join(root, 'acceptance'), { recursive: true });
            await atomic(path.join(root, 'acceptance', contract.digest + '.json'), contract);
            store.publishContract(contract);
        }
        state.taskViewHistory ??= [];
        state.taskViewHistory.push({ revision: state.revision, previous: state.taskView, proposed: view, contractDigest: contract.digest });
        state.taskView = { requirements: contract.requirements, preserve: view.preserve, unknowns: view.unknowns, nextWork: view.nextWork };
        await save();
    }
    if (['delegate','verify','finalize'].includes(d.kind)) {
        validateContract(state.acceptanceContract,prompt);
        const scopeNeedsRefresh=state.scopeAudit?.policy!==scopeAuditPolicy||
            state.candidateReadiness?.review?.contractProblems?.length;
        let scope=scopeNeedsRefresh?null:currentScopeAudit(state);
        if (!scope || !scope.accepted) {
            scope=await auditOriginalScope(state.acceptanceContract,prompt,(request,schema)=>model('scope-audit',request,'read-only',schema),Boolean(state.repo));
            if(state.scopeAudit){
                state.scopeAuditHistory??=[];
                state.scopeAuditHistory.push({revision:state.revision,audit:state.scopeAudit});
            }
            state.scopeAudit=scope;
            await atomic(path.join(root,'acceptance','scope-'+state.acceptanceContract.digest+'-'+state.revision+'.json'),scope);
            await save();
        }
        if (!scope.accepted) throw Error('ORIGINAL_SCOPE_INCOMPLETE: consult scopeAudit in controller context; append missing sourced requirements or resolve limitations before work/verification. This is not a product failure.');

    }
}

export async function ensureImplementationReadiness(context:ActionContext):Promise<ReturnType<typeof validateCandidateReadiness>>{
    const {state,root,project,prompt,model,routing,save}=context;
    const scope=currentScopeAudit(state);
    if(!scope?.accepted||!state.acceptanceContract)throw Error('ORIGINAL_SCOPE_INCOMPLETE: original deliverables are not registered');
    const files=await manifest(project);
    if(!state.candidateId||hash(JSON.stringify(files))!==state.candidateId)throw Error('Candidate changed before implementation readiness review');
    const deliverables=scope.review.deliverables;
    let readiness=currentCandidateReadiness(state,files,deliverables);
    if(!readiness){
        // Preserve the previous verdict; source/policy changes require a new independent review.
        if(state.candidateReadiness){
            state.candidateReadinessHistory??=[];
            state.candidateReadinessHistory.push({revision:state.revision,readiness:state.candidateReadiness});
        }
        readiness=await reviewCandidateReadiness({candidateId:state.candidateId,contract:state.acceptanceContract,deliverables,original:prompt,files},(request,schema)=>model('candidate-readiness',request,'read-only',schema));
        if(!sameFiles(files,await manifest(project)))throw Error('Candidate changed during implementation readiness review');
        state.candidateReadiness=readiness;
        if(routing){
            const id=routedCallId(lastRunCall(state));
            if(!readiness.accepted)rememberRejection(routing,state.candidateId,id);
            settleRoutedReview(state,id);
        }
        await fs.mkdir(path.join(root,'implementation-readiness'),{recursive:true});
        await atomic(path.join(root,'implementation-readiness',state.revision+'-'+state.candidateId+'.json'),readiness);
        await save();
    }
    if(readiness.unclassified.length){
        const key=hash(JSON.stringify([readiness.contractDigest,readiness.deliverablesDigest,readiness.unclassified]));
        const reviews=state.deliverableKindAudits??=[];
        if(!reviews.some((item:any)=>item.key===key)){
            const audit=await auditOriginalScope(state.acceptanceContract,prompt,(request,schema)=>model('scope-audit',
                request+'\nReassess the requested output kinds from the original wording alone. Keep existing deliverable IDs, source quotes, stages and requirement mappings. Prior registry: '+JSON.stringify(deliverables),'read-only',schema),Boolean(state.repo));
            const refined=specializeDeliverableKinds(deliverables,readiness.unclassified,audit);
            const ref=path.join(root,'acceptance','kinds-'+key+'.json');
            await atomic(ref,{candidateId:state.candidateId,previous:scope,readiness,audit,refined});
            reviews.push({key,ref});
            const changed=refined.some((d,i)=>d.kind!==deliverables[i].kind);
            if(changed){
                (state.scopeAuditHistory??=[]).push({revision:state.revision,audit:state.scopeAudit});
                state.scopeAudit=validateScopeAudit({...scope.review,deliverables:refined},state.acceptanceContract,prompt);
            }
            await save();
            if(changed)return ensureImplementationReadiness(context);
        }
    }
    if(!readiness.accepted)throw Error('IMPLEMENTATION_INCOMPLETE: project files are missing, of the wrong type or lack bound evidence. Consult candidateReadiness. Run-time results belong to independent verification. '+JSON.stringify(readiness.rejects));
    return readiness;
}
