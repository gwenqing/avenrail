import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateDecision} from '../../src/orchestration/next.js';
test('Next rejects stale and fabricated action dispatch',()=>{
 const decision={basedOnRevision:4,kind:'inspect',request:'Read actual test failure',reason:'Need evidence',evidenceRefs:[]};
 assert.equal(validateDecision(decision,4),decision);
 assert.throws(()=>validateDecision(decision,5));
 assert.throws(()=>validateDecision({...decision,kind:'grant-permissions'},4));
});
