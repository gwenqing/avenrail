import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repairSemanticReferences} from '../../src/acceptance/coverage.js';
test('citation correction preserves failures and rejects fabricated or deleted evidence',async()=>{
 const review={verdict:'FAIL',scope:'defect',limitations:'browser unverified',evidencePaths:['app.js','observation:old']};
 const base={review,files:{'app.js':'digest'},observations:[{check:'actual',status:'FAIL'}],roots:[],knownRawRefs:[]};
 const result=await repairSemanticReferences({...base,repair:async()=>({evidencePaths:['app.js','observation:actual']})});
 assert.equal(result.review.verdict,'FAIL');assert.equal(result.review.limitations,review.limitations);
 assert.deepEqual(result.referenceCorrection?.originalReview,review);assert.equal(result.referenceCorrection?.accepted,true);
 for(const evidencePaths of [['app.js','observation:invented'],['observation:actual'],[]]){
  const rejected=await repairSemanticReferences({...base,repair:async()=>({evidencePaths})});
  assert.equal(rejected.referenceCorrection?.accepted,false);assert.deepEqual(rejected.review,review);assert.deepEqual(rejected.invalidEvidencePaths,['observation:old']);
 }
 assert.deepEqual(review.evidencePaths,['app.js','observation:old']);
});
test('valid references require no additional model call',async()=>{
 const result=await repairSemanticReferences({review:{verdict:'PASS',evidencePaths:['app.js']},files:{'app.js':'digest'},observations:[],roots:[],knownRawRefs:[],repair:async()=>{throw Error('unnecessary call');}});
 assert.equal(result.referenceCorrection,null);
});
