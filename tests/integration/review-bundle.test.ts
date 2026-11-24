import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mergeContract,validatePlan,bindObservation} from '../../src/acceptance/acceptance.js';
import {fileManifest,digest} from '../../src/workspace/project.js';
import {writeReviewBundle,readDeliveryReport,loadReview} from '../../src/delivery/review-bundle.js';
import {exportAcceptanceReport} from '../../src/cli/acceptance-report.js';
import {VerificationRetryProgress} from '../../src/orchestration/recovery.js';

test('portable review survives relocation and shards large observations, detects tampering',async t=>{
  const temp=await fs.mkdtemp(path.join(tmpdir(),'review-package-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'original'),delivery=path.join(root,'delivery-v1'),source=path.join(delivery,'source');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'index.html'),'Fixture');
  const candidateId=digest(JSON.stringify(await fileManifest(source))),verificationId='v1';
  const request='Save after reload';
  const contract=mergeContract(undefined,[{id:'R1',text:request,sourceQuote:request,evidenceKind:'behavior'}],request);
  const check={id:'save',requirementIds:['R1'],evidenceKind:'behavior',sourceQuote:request,sourceRefs:['index.html'],required:true,
    method:'command',argv:['node','-v'],timeoutMs:5000,expectedExit:0,expectedStdout:'v',assertion:{subject:'page',exercise:'reload',expected:'saved'}};
  const plan={contractDigest:contract.digest,candidateId,checks:[check],coverage:'R1'};
  const planDigest=validatePlan(plan,contract,request);
  const log=path.join(root,'command-logs','test','stdout.log');
  await fs.mkdir(path.dirname(log),{recursive:true});await fs.writeFile(log,'saved');
  const observed=bindObservation({status:'PASS',stdoutFile:log,observations:[{action:'reload',actual:'X'.repeat(2_000_000)}]},
    check,contract,planDigest,candidateId,verificationId);
  const verification={candidateId,verificationId,contractDigest:contract.digest,planDigest,observations:[observed],status:'PASS'};
  const coverage={requirements:[{requirementId:'R1',verdict:'PASS',evidencePaths:[]}],unverified:[]};
  await writeReviewBundle(delivery,root,{candidateId,verification,coverage,acceptanceContract:contract,originalRequest:request},plan,[],[]);
  const exported=path.join(temp,'导出.html');
  await exportAcceptanceReport(root,{mode:'next',status:'SUCCESS',delivery,verification,candidateId,verificationId,acceptanceContract:contract},exported);
  assert.ok((await fs.stat(exported)).size<8192);
  assert.ok((await fs.stat(exported+'.assets/checks/1/1.json')).size>2_000_000);
  const moved=path.join(temp,'moved');await fs.rename(delivery,moved);await fs.rm(root,{recursive:true});
  for(const name of ['report.json','review.html','review/checks/1.html','review/checks/1.json'])
    assert.ok((await fs.stat(path.join(moved,name))).size<8192,name);
  assert.deepEqual((await readDeliveryReport(moved)).verification,verification);
  assert.equal(await fs.readFile(path.join(moved,'review/evidence/1-stdout.log'),'utf8'),'saved');
  const entry=path.join(moved,'source/index.html'),mode=(await fs.stat(entry)).mode&0o777;
  await fs.chmod(entry,mode^0o100);
  await assert.rejects(loadReview(moved),/Candidate source changed: index.html/);
  await fs.chmod(entry,mode);
  await loadReview(moved);
  for(const name of ['source/index.html','review/plan.json','review/evidence/1-stdout.log']){
    const file=path.join(moved,name),before=await fs.readFile(file);
    await fs.appendFile(file,'changed');await assert.rejects(loadReview(moved));await fs.writeFile(file,before);
  }
});

test('retry progress distinguishes a later failing browser assertion on the same requirement',()=>{
  const progress=new VerificationRetryProgress();
  const result=(selector:string)=>({status:'FAIL',observations:[{candidateId:'c',contractDigest:'d',required:true,requirementIds:['r'],
    method:'browser',status:'FAIL',failureKind:'ASSERTION_FAILED',observations:[{action:'assertText',selector,expected:'saved',status:'FAIL'}]}]});
  assert.equal(progress.observe('c','d','verify',result('#save')),0);
  assert.equal(progress.observe('c','d','verify',result('#reload')),0);
  assert.equal(progress.observe('c','d','verify',result('#reload')),1);
});
