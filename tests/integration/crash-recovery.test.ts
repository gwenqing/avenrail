import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {recoverInterruptedRun,crashRecoveryReady} from '../../src/orchestration/crash-recovery.js';

test('confirmed crash recovery preserves partial source and orphan call, invalidates acceptance and records ambiguous action',async()=>{
 const data=await fs.mkdtemp(path.join(tmpdir(),'avenrail-crash-state-'));const id='fixture',root=path.join(data,'runs',id),work=path.join(data,'workspaces',id),session=path.join(root,'process-sessions','prior');
 try{
  await fs.mkdir(path.join(work,'project'),{recursive:true});await fs.mkdir(session,{recursive:true});await fs.writeFile(path.join(work,'project','app.txt'),'latest partial source');
  const dir=path.join(root,'calls','1-executor');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'intent.json'),JSON.stringify({status:'RUNNING',work}));
  const state:any={id,root,work,status:'RUNNING',stopConfirmed:false,processSession:session,activity:{phase:'executor'},calls:[],history:[],revision:2,candidateId:'old',verification:{status:'PASS'},verificationId:'stale',pendingDecision:{kind:'delegate'},pendingFollowUp:{kind:'finalize'},executorSession:{id:'stale'}};
  await fs.writeFile(path.join(session,'session.json'),JSON.stringify({status:'RUNNING',resources:[]}));assert.equal(await crashRecoveryReady(state,root),false);await assert.rejects(recoverInterruptedRun(state,root),/cleanup must/);
  await fs.writeFile(path.join(session,'session.json'),JSON.stringify({status:'STOPPED',resources:[{stopConfirmed:true}]}));assert.equal(await crashRecoveryReady(state,root),true);
  await recoverInterruptedRun(state,root);
  assert.equal(state.status,'INTERRUPTED');assert.equal(state.stopConfirmed,true);assert.equal(state.calls[0].status,'INTERRUPTED');assert.equal(state.verification,null);assert.equal(state.pendingFollowUp,undefined);assert.equal(state.executorSession,undefined);
  assert.equal(state.history[0].result.status,'INTERRUPTED');assert.equal(state.revision,3);assert.equal(state.crashRecoveries.length,1);
  assert.equal(await fs.readFile(path.join(root,'candidates',state.candidateId,'source/app.txt'),'utf8'),'latest partial source');
  assert.equal(JSON.parse(await fs.readFile(state.crashRecoveries[0].rawState,'utf8')).status,'RUNNING');
 }finally{await fs.rm(data,{recursive:true,force:true});}
});
