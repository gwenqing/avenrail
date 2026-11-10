import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {validateDeliverables,executorHandoff,validateCandidateReadiness,currentCandidateReadiness,reviewCandidateReadiness} from '../../src/agents/implementation-handoff.js';
import {validateScopeAudit,scopeAuditSchema,auditOriginalScope} from '../../src/acceptance/scope-audit.js';

const original='Build a calculator. Provide usage instructions.';
const contract=mergeContract(undefined,[{id:'calculate',text:'Calculate',sourceQuote:'Build a calculator.',evidenceKind:'behavior'},{id:'usage',text:'Usage instructions',sourceQuote:'Provide usage instructions.',evidenceKind:'artifact'}],original);
const deliverables=[{id:'calculator',kind:'implementation',description:'Working calculator',sourceQuote:'Build a calculator.',requirementIds:['calculate']},{id:'manual',kind:'document',description:'Usage',sourceQuote:'Provide usage instructions.',requirementIds:['usage']}];
const files={'main.py':'source-hash','guide.txt':'document-hash'};
const input={candidateId:'candidate',contract,deliverables,original,files};
const complete={contractProblems:[],deliverables:[{deliverableId:'calculator',present:true,artifactKind:'implementation',evidencePaths:['main.py'],reason:'Read callable implementation'},{deliverableId:'manual',present:true,artifactKind:'document',evidencePaths:['guide.txt'],reason:'Read usage instructions'}]};

test('deliverable contract covers original requirements, without file-extension or business-domain rules',()=>{
 assert.deepEqual(validateDeliverables(deliverables,contract,original),deliverables);
 assert.throws(()=>validateDeliverables(deliverables.slice(0,1),contract,original),/omits registered/);
 assert.throws(()=>validateDeliverables([...deliverables,deliverables[0]],contract,original),/duplicate/);
 assert.throws(()=>validateDeliverables([{...deliverables[0],sourceQuote:'Invented'},deliverables[1]],contract,original),/unsourced/);
});
test('implementation handoff explicitly subordinates audit-only controller wording to original deliverables',()=>{
 const prompt=executorHandoff(original,deliverables,'Repeat scope audit before doing anything else');
 assert.match(prompt,/platform has already completed/);assert.match(prompt,/subordinate to the original deliverables/);
 assert.ok(prompt.includes(original));assert.ok(prompt.includes('Working calculator'));assert.match(prompt,/document-only request/);
});
test('scope findings determine completeness conservatively, without an inconsistent model flag causing a retry loop',async()=>{
 assert.ok(!scopeAuditSchema.required.includes('complete'));
 const review={reviewedRequirementIds:['calculate','usage'],missing:[],limitations:[],deliverables};
 assert.equal(validateScopeAudit(review,contract,original).accepted,true);
 const contradiction=validateScopeAudit({...review,complete:true,limitations:['Original input format is ambiguous']},contract,original);
 assert.equal(contradiction.accepted,false);assert.equal(contradiction.review.complete,false);assert.equal(contradiction.review.limitations.length,1);
 await auditOriginalScope(contract,original,async prompt=>{
  assert.match(prompt,/Missing implementation, absent files, unexecuted tests/);return JSON.stringify(review);
 });
});
test('audit-only output is rejected even when the executor claimed implementation complete',async()=>{
 const auditOnly={...input,files:{'audit.json':'audit-hash','README.md':'claim-hash'}};
 const rejected=await reviewCandidateReadiness(auditOnly,async prompt=>{
  assert.match(prompt,/not executor messages/);assert.match(prompt,/audit, requirements registry, plan or status document/);
  return JSON.stringify({contractProblems:[],deliverables:complete.deliverables.map(r=>({...r,present:false,artifactKind:'document',evidencePaths:['audit.json'],reason:'Audit findings and status prose exist, requested deliverable missing'}))});
 });
 assert.equal(rejected.accepted,false);assert.equal(rejected.rejects.length,2);
});
test('readiness rejects unknown files, wrong kinds and missing rows; review labels do not substitute for captured file bindings',()=>{
 assert.equal(validateCandidateReadiness(complete,input).accepted,true);
 for(const row of [
  {...complete.deliverables[0],artifactKind:'document'},
  {...complete.deliverables[0],evidencePaths:['../run.json']},
  {...complete.deliverables[0],evidencePaths:[]},
  {...complete.deliverables[0],evidencePaths:['/tmp/fake.py']},
 ])assert.equal(validateCandidateReadiness({...complete,deliverables:[row,complete.deliverables[1]]},input).accepted,false);
 assert.throws(()=>validateCandidateReadiness({...complete,deliverables:complete.deliverables.slice(0,1)},input),/Missing deliverable/);
 assert.throws(()=>validateCandidateReadiness({...complete,deliverables:[...complete.deliverables,complete.deliverables[0]]},input),/Invalid candidate/);
 assert.equal(validateCandidateReadiness({...complete,contractProblems:['Original asks for an implementation, not an audit']},input).accepted,false);
});
test('readiness expires on source, candidate, contract, deliverable and confirmed-stop changes',()=>{
 const readiness=validateCandidateReadiness(complete,input);
 const state={candidateId:input.candidateId,acceptanceContract:contract,originalRequest:original,stopConfirmed:true,candidateReadiness:readiness};
 assert.equal(currentCandidateReadiness(state,files,deliverables)?.accepted,true);
 assert.equal(currentCandidateReadiness({...state,candidateId:'other'},files,deliverables),null);
 assert.equal(currentCandidateReadiness({...state,stopConfirmed:false},files,deliverables),null);
 assert.equal(currentCandidateReadiness(state,{...files,'main.py':'changed'},deliverables),null);
 assert.equal(currentCandidateReadiness(state,files,[{...deliverables[0],description:'Changed expected artifact'},deliverables[1]]),null);
 const expanded=mergeContract(contract,[{id:'additional',text:'More calculator scope',sourceQuote:'calculator',evidenceKind:'behavior'}],original);
 assert.equal(currentCandidateReadiness({...state,acceptanceContract:expanded},files,deliverables),null);
});

test('native project-prefixed references bind only to exact captured files without directory traversal',()=>{
 const prefixed={...complete,deliverables:complete.deliverables.map(r=>({...r,evidencePaths:r.evidencePaths.map(p=>'project/'+p)}))};
 const result=validateCandidateReadiness(prefixed,input);assert.equal(result.accepted,true);
 assert.deepEqual(result.review.deliverables[0].evidencePaths,['main.py']);
 for(const ref of ['project/../main.py','/project/main.py','project/missing.py']){
  const invalid={...prefixed,deliverables:[{...prefixed.deliverables[0],evidencePaths:[ref]},prefixed.deliverables[1]]};
  assert.equal(validateCandidateReadiness(invalid,input).accepted,false);
 }
 const ambiguous=validateCandidateReadiness(prefixed,{...input,files:{...files,'project/main.py':'nested-file'}});
 assert.deepEqual(ambiguous.review.deliverables[0].evidencePaths,['project/main.py']);
});
test('a requested audit report, dataset or media artifact is permitted without demanding application code',()=>{
 for(const kind of ['document','data','media','other']){
  const request='Produce the requested artifact.';
  const c=mergeContract(undefined,[{id:'output',text:request,sourceQuote:request,evidenceKind:'artifact'}],request);
  const d=[{id:'artifact',kind,description:request,sourceQuote:request,requirementIds:['output']}];
  const result=validateCandidateReadiness({contractProblems:[],deliverables:[{deliverableId:'artifact',present:true,artifactKind:kind,evidencePaths:['output'],reason:'Read the actual requested artifact'}]}, {candidateId:'c',contract:c,deliverables:d,original:request,files:{output:'hash'}});
  assert.equal(result.accepted,true);assert.match(result.meaning,/neither behavior nor final acceptance/);
 }
});
