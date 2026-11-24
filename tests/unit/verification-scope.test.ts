import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decisionOutputSchema,unwrapDecisionOutput} from '../../src/orchestration/decision-schema.js';
import {bindVerificationScope,checkedVerificationScope} from '../../src/orchestration/verification-scope.js';
import {checkLiveAdvice,currentVerificationDirective,liveSchema} from '../../src/orchestration/supervisor-live.js';

const registered=['entry','offline','reload'];
const action={kind:'verify',request:'Observe the requested behavior',candidateId:'candidate',verificationId:'',onSuccess:'return',reuseVerificationId:''};
const advice={action:'replan',owner:'controller',target:'7-verifier',guidance:'The writer stopped.',nextAction:'Open the saved candidate.',
    expectedObservation:'The offline page initializes.',ifContradicted:'Record the browser load failure.',evidenceRefs:['receipt.json']};
const targets=[...registered,'7-verifier'];

test('an explicit structured hold survives wire normalization without changing old full verification decisions',()=>{
    const structured=checkLiveAdvice({...advice,target:{target:'7-verifier',verificationRequirementIds:['offline']}},targets,registered);
    assert.equal(structured.target,'7-verifier');
    assert.deepEqual(structured.verificationRequirementIds,['offline']);
    assert.deepEqual(checkLiveAdvice(structured,targets,registered),structured);
    assert.deepEqual(checkLiveAdvice(advice,targets,registered),advice);
    const shape:any=liveSchema(targets,registered).properties.target;
    assert.deepEqual(shape.anyOf[0].enum,targets);
    assert.deepEqual(shape.anyOf[1].properties.verificationRequirementIds.items.enum,registered);
    const binding={original:'Open a page.',revision:4,candidateId:'candidate',verificationId:'',canFinalize:false,previousQuotes:[],reusableIds:[],registeredIds:registered};
    const variants=decisionOutputSchema(binding).properties.action.anyOf.filter((v:any)=>v.properties.kind.enum.includes('verify'));
    assert.equal(variants.length,2);
    assert.ok(variants.some((v:any)=>!v.properties.verificationRequirementIds));
    const directed=decisionOutputSchema({...binding,directedIds:['offline']}).properties.action.anyOf.filter((v:any)=>v.properties.kind.enum.includes('verify'));
    assert.equal(directed.length,1);
    assert.deepEqual(directed[0].properties.verificationRequirementIds.items.enum,['offline']);
    const raw=unwrapDecisionOutput(JSON.stringify({action:{...action,verificationRequirementIds:['offline']}}));
    assert.deepEqual(JSON.parse(raw).verificationRequirementIds,['offline']);
    assert.deepEqual(bindVerificationScope(action,registered),action);
    assert.deepEqual(bindVerificationScope({...action,onSuccess:'finalize',reuseVerificationId:'previous'},registered,['offline']),
        {...action,verificationRequirementIds:['offline']});
});

test('scope binds the actual contract and forbids widening or conditional delivery',()=>{
    assert.equal(checkedVerificationScope([],registered),undefined);
    assert.deepEqual(checkedVerificationScope(['reload','entry'],registered),['entry','reload']);
    for(const bad of [['missing'],['entry','entry'],registered,'offline'])
        assert.throws(()=>checkedVerificationScope(bad,registered));
    assert.throws(()=>bindVerificationScope({...action,verificationRequirementIds:['entry']},registered,['offline']));
    assert.throws(()=>bindVerificationScope({...action,verificationRequirementIds:['entry'],onSuccess:'finalize'},registered));
    assert.throws(()=>bindVerificationScope({...action,kind:'delegate',verificationRequirementIds:['entry']},registered));
    assert.throws(()=>checkLiveAdvice({...advice,action:'continue',verificationRequirementIds:['entry']},targets,registered));
});

test('a scoped hold applies to one bound replanning decision and expires on another candidate or revision',()=>{
    const state:any={id:'run',revision:4,candidateId:'candidate',planEnvironment:'env',verificationId:'v',
        acceptanceContract:{digest:'contract',requirements:registered.map(id=>({id}))},history:[]};
    const request={stage:'role-recovery',revision:4,runId:state.id,candidateId:state.candidateId,environment:'env',contractDigest:'contract',verificationId:'v'};
    const result={request,ref:'advice.json',advice:{...advice,verificationRequirementIds:['offline']}};
    state.liveReviews=[{result}];
    assert.deepEqual(currentVerificationDirective(state),['offline']);
    state.revision=5;state.history=[{revision:4,result:{status:'ERROR',error:'Error: held. Evidence: advice.json'}}];
    assert.deepEqual(currentVerificationDirective(state),['offline']);
    assert.equal(currentVerificationDirective({...state,candidateId:'other'}),undefined);
    assert.equal(currentVerificationDirective({...state,planEnvironment:'other'}),undefined);
    assert.equal(currentVerificationDirective({...state,revision:6}),undefined);
    assert.equal(currentVerificationDirective({...state,history:[{revision:4,result:{status:'PASS'}}]}),undefined);
});
