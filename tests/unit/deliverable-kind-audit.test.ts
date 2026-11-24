import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {specializeDeliverableKinds,validateScopeAudit} from '../../src/acceptance/scope-audit.js';
import {currentCandidateReadiness,validateCandidateReadiness} from '../../src/agents/implementation-handoff.js';

test('classifying an other deliverable requires matching independent scope, bound files, and a new candidate review',()=>{
    const original='Include a delivery note.',id='note';
    const contract=mergeContract(undefined,[{id,text:original,sourceQuote:original,evidenceKind:'artifact'}],original);
    const described={id,kind:'other',description:original,sourceQuote:original,requirementIds:[id],stage:'project' as const};
    const files={'note.md':'recorded-hash'},input={original,contract,candidateId:'candidate',files,deliverables:[described]};
    const observed={deliverableId:id,present:true,artifactKind:'document',evidencePaths:['note.md'],reason:'Written note inspected'};
    const rejected=validateCandidateReadiness({contractProblems:[],deliverables:[observed]},input);
    assert.equal(rejected.accepted,false);assert.match(rejected.rejects[0],/expected kind other, observed document/);
    const independent=validateScopeAudit({reviewedRequirementIds:[id],missing:[],limitations:[],deliverables:[{...described,kind:'document'}]},contract,original);
    const refined=specializeDeliverableKinds(input.deliverables,rejected.unclassified,independent);
    assert.deepEqual(refined,[{...described,kind:'document'}]);assert.equal(described.kind,'other');
    const state={candidateId:input.candidateId,acceptanceContract:contract,originalRequest:original,stopConfirmed:true,candidateReadiness:rejected};
    assert.equal(currentCandidateReadiness(state,files,refined),null);
    for(const row of [{...observed,present:false},{...observed,evidencePaths:['absent.md']}]){
        const missing=validateCandidateReadiness({contractProblems:[],deliverables:[row]},input);
        assert.deepEqual(missing.unclassified,[]);assert.equal(missing.accepted,false);
    }
    assert.deepEqual(specializeDeliverableKinds([{...described,kind:'implementation'}],rejected.unclassified,independent),[{...described,kind:'implementation'}]);
    assert.deepEqual(specializeDeliverableKinds(input.deliverables,rejected.unclassified,{...independent,accepted:false}),input.deliverables);
    const changedBinding={...independent,review:{...independent.review,deliverables:[{...described,kind:'document',requirementIds:['different']}] }};
    assert.deepEqual(specializeDeliverableKinds(input.deliverables,rejected.unclassified,changedBinding),input.deliverables);
});
