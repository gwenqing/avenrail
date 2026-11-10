import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browserSelection} from '../../src/verification/browser-actions.js';
test('managed select supports dynamic options by label/index while preserving plain values',()=>{
 assert.equal(browserSelection('option-uuid'),'option-uuid');assert.deepEqual(browserSelection('{"label":"独立标注 B"}'),{label:'独立标注 B'});
 assert.deepEqual(browserSelection('{"index":1}'),{index:1});assert.deepEqual(browserSelection('{"value":"uuid"}'),{value:'uuid'});
 for(const value of ['{}','{"label":""}','{"index":-1}','{"index":1.5}','{"label":"B","index":1}','{"url":"outside"}'])assert.throws(()=>browserSelection(value));
});
