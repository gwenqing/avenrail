import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {currentCandidateObservations,readableObservationReports} from '../../src/orchestration/decision-context.js';
import {recoverySignature} from '../../src/orchestration/recovery.js';

test('model observation excerpts and file grants follow the current candidate, contract and environment',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-observed-ref-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const observationId='observation-'+ 'a'.repeat(64)+'-00000000-0000-4000-8000-000000000001';
 const dir=path.join(root,'observations',observationId),rawRef=path.join(dir,'report.json');
 await fs.mkdir(dir,{recursive:true});
 const facts={kind:'file',text:'a'.repeat(3000)};
 const result={purpose:'OBSERVATION',state:'OBSERVED',candidateId:'c',contractDigest:'d',environment:'e',
  observationId,rawRef,spec:{kind:'file',path:'task.txt'},requirementIds:['r1'],facts};
 const state={root,candidateId:'c',acceptanceContract:{digest:'d'},planEnvironment:'e',
  history:[{result},{result},{result:{...result,candidateId:'old'}},{result:{...result,contractDigest:'old'}},
   {result:{...result,environment:'old'}},{result:{...result,rawRef:path.join(root,'private.json')}}]};
 await fs.writeFile(rawRef,JSON.stringify(result));
 const current=currentCandidateObservations(state);
 assert.equal(current.length,1);
 assert.ok(current[0].factsExcerpt!.length<1400);
 assert.deepEqual(await readableObservationReports(root,current),[rawRef]);
 await fs.unlink(rawRef);
 const elsewhere=path.join(root,'elsewhere');
 await fs.writeFile(elsewhere,'outside observations');
 await fs.symlink(elsewhere,rawRef);
 assert.deepEqual(await readableObservationReports(root,current),[]);
 await fs.unlink(rawRef);
 await fs.link(elsewhere,rawRef);
 assert.deepEqual(await readableObservationReports(root,current),[]);
});

test('new report paths and screenshot filenames do not make an identical candidate observation progress',()=>{
 const base={purpose:'OBSERVATION',state:'OBSERVED',contractDigest:'d',environment:'e',requirementIds:['r1'],spec:{kind:'offline-page',path:'app.html'}};
 const signature=(text:string,attempt:number)=>recoverySignature('observe','c',{...base,observationId:'attempt-'+attempt,
  rawRef:'/runtime/'+attempt+'/report.json',facts:{text,screenshot:'screen-'+attempt+'.png'}});
 assert.equal(signature('same',1),signature('same',2));
 assert.notEqual(signature('same',1),signature('changed',2));
});
