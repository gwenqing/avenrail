import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {recordOperatorObservation,receiveOperatorObservations} from '../../src/state/operator-observations.js';
import {buildDecisionContext} from '../../src/orchestration/decision-context.js';

test('explicit external diagnostics are copied immutably and never grant acceptance or budget',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-observation-'));
 try{
  const file=path.join(root,'input.txt');await fs.writeFile(file,'Observed a real browser readiness failure.');
  const state:any={root,id:'same',revision:4,status:'CANCELLED',deadline:12345,verification:{status:'FAIL'},history:[{failure:'preserved'}]};
  const note=await recordOperatorObservation(state,root,file);await fs.writeFile(file,'later changes');
  assert.equal(JSON.parse(await fs.readFile(note.rawRef,'utf8')).text,'Observed a real browser readiness failure.');
  assert.match(note.trust,/Not acceptance evidence/);assert.equal(state.status,'CANCELLED');assert.equal(state.deadline,12345);assert.equal(state.verification.status,'FAIL');assert.equal(state.history.length,1);
  const context=buildDecisionContext(state,{files:{}},'facts',0);assert.equal(context.operatorObservations[0].rawRef,note.rawRef);assert.match(context.operatorObservations[0].trust,/Independently reproduce/);
  await fs.writeFile(file,'x'.repeat(65537));await assert.rejects(recordOperatorObservation(state,root,file),/64 KiB/);assert.equal(state.operatorObservations.length,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('live diagnostics are adopted once by the writer and preserve the failed verdict',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-live-note-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const state:any={revision:7,status:'RUNNING',verification:{status:'FAIL'}};
 const input=path.join(root,'diagnosis.txt');await fs.writeFile(input,'Reproduce the documented entry point.');
 await recordOperatorObservation({revision:6},root,input,true);
 assert.equal(await receiveOperatorObservations(state,root),1);
 assert.equal(await receiveOperatorObservations(structuredClone(state),root),0);
 assert.equal(state.operatorObservations[0].revision,7);
 assert.equal(state.verification.status,'FAIL');
});
