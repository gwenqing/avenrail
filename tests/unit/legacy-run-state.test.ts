import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isPassingDiagnostic} from '../../src/state/run-state.js';
import {createRunStore} from '../../src/state/run-store.js';

test('saving an older checkpoint preserves unknown fields and never promotes historical evidence',async()=>{
    const legacy={
        candidateId:'new',verificationId:'',stopConfirmed:true,status:'STOPPED',revision:8,calls:[],
        history:[{result:{candidateId:'old',verificationId:'v1',status:'PASS'}}],
        legacyRecovery:{source:'previous runtime',receipts:['receipt-1']}
    };
    const snapshots:unknown[]=[];
    const store=createRunStore('/records',legacy,async (_file,value)=>{snapshots.push(value);});
    assert.throws(()=>store.publishDelivery('/delivery',{}),/unbound/);
    await store.save();
    assert.deepEqual(snapshots,[legacy]);
    assert.equal(Object.hasOwn(legacy,'verification'),false);
    store.publishCandidate('next');
    await store.save();
    assert.deepEqual(snapshots[1],{...legacy,candidateId:'next',verificationId:'',verification:null});
    assert.deepEqual(legacy.legacyRecovery.receipts,['receipt-1']);
});


test('legacy diagnostic history is recognized without inventing an intent digest',()=>{
    const result={status:'DIAGNOSTIC_PASS',diagnosticId:'d1',planDigest:'p1'};
    assert.equal(isPassingDiagnostic(result),true);
    assert.equal(Object.hasOwn(result,'intentDigest'),false);
    for(const other of ['DIAGNOSTIC_PASS',null,{status:'PASS'},{status:'DIAGNOSTIC_FAIL'}])
        assert.equal(isPassingDiagnostic(other),false);
});
