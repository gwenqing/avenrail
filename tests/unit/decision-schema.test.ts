import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decisionSchema,decisionOutputSchema,unwrapDecisionOutput} from '../../src/orchestration/decision-schema.js';
import {validateFollowUpDecision} from '../../src/orchestration/follow-up.js';

const ready={original:'Return 2.',revision:3,candidateId:'candidate',verificationId:'verification',canFinalize:true,previousQuotes:[],reusableIds:['plan']};
const action=(kind:string,onSuccess='return',reuseVerificationId='')=>({kind,request:'Perform the requested action',candidateId:ready.candidateId,verificationId:ready.verificationId,onSuccess,reuseVerificationId});
function allowed(schema:any,value:any):boolean {
 if(schema.anyOf)return schema.anyOf.some((branch:any)=>allowed(branch,value));
 if(schema.enum&&!schema.enum.includes(value))return false;
 if(schema.properties&&value&&typeof value==='object')return Object.entries(value).every(([key,item])=>!schema.properties[key]||allowed(schema.properties[key],item));
 return true;
}

test('generated finalization cannot confuse the current verification with a reusable plan',()=>{
 const before=structuredClone(decisionSchema),schema=decisionOutputSchema(ready).properties.action;
 assert.equal(allowed(schema,action('finalize')),true);
 assert.equal(allowed(schema,action('finalize','return','plan')),false);
 assert.equal(allowed(schema,action('finalize','finalize')),false);
 assert.throws(()=>validateFollowUpDecision(action('finalize','return','plan')),/only meaningful/);
 assert.equal(allowed(schema,action('verify','finalize','plan')),true);
 assert.equal(allowed(schema,action('verify','return','unknown')),false);
 assert.equal(allowed(schema,action('delegate','return','plan')),false);
 assert.equal(allowed(schema,action('delegate','verify-and-finalize','plan')),true);
 assert.deepEqual(decisionSchema,before);
});

test('generation offers only candidate-bound verification and currently eligible finalization',()=>{
 const initial=decisionOutputSchema({...ready,candidateId:'',verificationId:'',canFinalize:false});
 assert.equal(allowed(initial.properties.action,{...action('verify'),candidateId:'',verificationId:''}),false);
 const unchecked=decisionOutputSchema({...ready,canFinalize:false}).properties.action;
 assert.equal(allowed(unchecked,action('finalize')),false);
 assert.equal(allowed(unchecked,action('verify')),true);
 const bound=decisionOutputSchema(ready);
 assert.equal(allowed(bound.properties.action,{...action('finalize'),candidateId:'stale'}),false);
 assert.equal(allowed(bound,{basedOnRevision:2}),false);
});

test('controller can only request executable verification actions for a fixed coverage recovery',()=>{
 const review=decisionOutputSchema({...ready,coverageNextAction:'finalize'}).properties.action;
 assert.equal(allowed(review,action('verify')),false);
 assert.equal(allowed(review,action('finalize')),true);
 const missing=decisionOutputSchema({...ready,coverageNextAction:'verify'}).properties.action;
 assert.equal(allowed(missing,action('finalize')),false);
 assert.equal(allowed(missing,action('verify')),true);
 assert.equal(allowed(missing,action('delegate')),true);
});

test('decision wire normalization preserves intent and cannot overwrite root revision or reason',()=>{
 const common={basedOnRevision:3,reason:'Original reason',evidenceRefs:[],expectedObservation:'Evidence',session:'fresh',taskView:null};
 const selected=action('finalize');
 const raw=JSON.stringify({...common,action:{...selected,basedOnRevision:99,reason:'Override'}});
 const decoded=JSON.parse(unwrapDecisionOutput(raw));
 assert.deepEqual(decoded,{...common,...selected});validateFollowUpDecision(decoded);
 const legacy=JSON.stringify({...common,...selected});assert.equal(unwrapDecisionOutput(legacy),legacy);
 assert.equal(unwrapDecisionOutput('not JSON'),'not JSON');
});
