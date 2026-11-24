import test from 'node:test';
import assert from 'node:assert/strict';
import {codeBuddyFinalResult} from '../../src/backends/codebuddy.js';

test('CodeBuddy accepts only one successful terminal result from headless JSON output',()=>{
    const message={type:'message',role:'assistant',content:'intermediate'};
    const result={type:'result',subtype:'success',is_error:false,result:'done'};
    assert.equal(codeBuddyFinalResult(JSON.stringify([message,result])),'done');
    for(const events of [[message],[result,message],[result,result],[{...result,is_error:true}],[{...result,subtype:'error'}],result]){
        assert.throws(()=>codeBuddyFinalResult(JSON.stringify(events)));
    }
});
