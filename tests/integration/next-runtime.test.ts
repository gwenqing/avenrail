import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {coverageGate,finalizationBinding,observedEvidenceExists} from '../../src/acceptance/coverage.js';
import {mergeContract,validatePlan,bindObservation} from '../../src/acceptance/acceptance.js';
import {copyInput,fileManifest,writePatch} from '../../src/workspace/project.js';
test('coverage cannot turn a missing or contradictory machine observation into success',()=>{
 const review={complete:true,unverified:[],conflicts:[],corrections:[],requirements:[{requirementId:'R1',text:'CLI works',sourceQuote:'CLI',method:'machine',checkIds:['cli'],evidencePaths:[],verdict:'PASS'}]};
 const contract=mergeContract(undefined,[{id:'R1',text:'CLI works',sourceQuote:'CLI',evidenceKind:'behavior'}],'CLI');
 const check={id:'cli',requirementIds:['R1'],evidenceKind:'behavior',required:true,method:'command',sourceRefs:['app.js'],sourceQuote:'CLI',timeoutMs:1000,argv:['node','app.js'],expectedExit:0,expectedStdout:'OK',assertion:{subject:'app.js',exercise:'Run CLI',expected:'OK'}};
 const plan={contractDigest:contract.digest,coverage:'CLI',checks:[check]},planDigest=validatePlan(plan,contract,'CLI');
 const observation=bindObservation({status:'PASS'},check,contract,planDigest,'candidate','verification');
 const input={contract,plan,review,original:'CLI',report:{candidateId:'candidate',verificationId:'verification',contractDigest:contract.digest,planDigest,status:'PASS',observations:[observation]},files:{},priorReports:[]};assert.equal(coverageGate(input).accepted,true);assert.equal(coverageGate({...input,review:{...review,unverified:[{text:'optional future capability',sourceQuote:'',required:false}]}}).accepted,true);assert.equal(coverageGate({...input,review:{...review,unverified:[{text:'CLI',sourceQuote:'CLI',required:true}]}}).accepted,false);
 assert.equal(coverageGate({...input,report:{...input.report,observations:[]}}).accepted,false);
 assert.equal(coverageGate({...input,report:{...input.report,observations:[{...observation,method:'semantic'}]}}).accepted,false);
 assert.equal(coverageGate({...input,priorReports:[{verificationId:'old',observations:[{check:'cli',status:'FAIL'}]}]}).accepted,false);
});
test('dirty snapshot and patch preserve source plus untracked input without copying credentials',async()=>{
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-patch-'));try{
  const source=path.join(work,'original');await fs.mkdir(source);await fs.writeFile(path.join(source,'a.txt'),'dirty input\n');await fs.writeFile(path.join(source,'untracked.txt'),'keep\n');await fs.writeFile(path.join(source,'.env'),'DO_NOT_COPY');
  const input=await copyInput(source,path.join(work,'baseline'));await fs.cp(path.join(work,'baseline'),path.join(work,'project'),{recursive:true});await fs.writeFile(path.join(work,'project','a.txt'),'changed\n');await fs.writeFile(path.join(work,'project','new.txt'),'new\n');await writePatch(work,path.join(work,'change.patch'),(async (request:import('../../src/runtime/command-runner.js').CommandInput)=>{const r=spawnSync(request.argv[0],request.argv.slice(1),{cwd:request.cwd});const stdoutFile=path.join(work,'raw-diff');await fs.writeFile(stdoutFile,r.stdout);return {exit:{code:r.status},stdoutFile,stderr:r.stderr.toString()};}) as any);
  assert.deepEqual(Object.keys(input.files),['a.txt','untracked.txt']);assert.ok(input.omissions.includes('.env'));
  const apply=path.join(work,'apply');await fs.cp(path.join(work,'baseline'),apply,{recursive:true});const result=spawnSync('git',['apply','-p2',path.join(work,'change.patch')],{cwd:apply,encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.deepEqual(await fileManifest(apply),await fileManifest(path.join(work,'project')));assert.equal(await fs.readFile(path.join(source,'a.txt'),'utf8'),'dirty input\n');
 }finally{await fs.rm(work,{recursive:true,force:true});}
});

test('finalization rejects stale passing checks, changed source and an unconfirmed writer',()=>{
 const acceptanceContract=mergeContract(undefined,[{id:'R1',text:'CLI works',sourceQuote:'CLI',evidenceKind:'behavior'}],'CLI');
 const files={'app.js':'digest'},state={originalRequest:'CLI',acceptanceContract,stopConfirmed:true,candidateId:'new',verificationId:'v2',verification:{verificationId:'v2',candidateId:'new',status:'PASS',contractDigest:acceptanceContract.digest,planDigest:'sealed-plan'}},decision={candidateId:'new',verificationId:'v2'};
 assert.equal(finalizationBinding(state,decision,files,files).accepted,true);
 assert.equal(finalizationBinding({...state,verificationId:'',verification:{verificationId:'v1',candidateId:'old',status:'PASS'}},{candidateId:'new',verificationId:''},files,files).accepted,false);
 assert.equal(finalizationBinding(state,decision,{'app.js':'changed'},files).accepted,false);
 assert.equal(finalizationBinding({...state,stopConfirmed:false},decision,files,files).accepted,false);
});

test('semantic evidence accepts real preceding observation references without manufacturing a pass',()=>{
 const observations=[{check:'actual-command',status:'PASS'},{check:'checker-diagnostic',status:'FAIL'}];
 assert.equal(observedEvidenceExists({},'observation:actual-command',observations),true);
 assert.equal(observedEvidenceExists({},'observation:checker-diagnostic',observations),true);
 assert.equal(observedEvidenceExists({},'observation:invented',observations),false);
 assert.equal(observations[1].status,'FAIL');
});
test('semantic native-log references must resolve to known recorded evidence, not arbitrary external files',()=>{
 const root='/records/run/inputs/6/project',log='/records/run/calls/2-executor/stdout.jsonl';
 assert.equal(observedEvidenceExists({},log+':12',[],[root],[log]),true);
 assert.equal(observedEvidenceExists({},'../../../calls/2-executor/stdout.jsonl',[],[root],[log]),true);
 assert.equal(observedEvidenceExists({},'/home/user/.codex/auth.json',[],[root],[log]),false);
 assert.equal(observedEvidenceExists({},'../../../../other-run/calls/2-executor/stdout.jsonl',[],[root],[log]),false);
 assert.equal(observedEvidenceExists({},'/records/run/command-logs/id/stdout.log', [{check:'actual',status:'FAIL',stdoutFile:'/records/run/command-logs/id/stdout.log'}]),true);
});
