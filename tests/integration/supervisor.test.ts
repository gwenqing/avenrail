import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {runtimeRepairChanges,preserveSupervisorScope,supervisorFailureSignature,repairFailureSignature,supervisorDecision,supervisorEvidenceRefs,supervisorModelSelection} from '../../src/orchestration/supervisor-policy.js';
import {validateSupervisedDelivery,runSupervised,runSupervisedWorker} from '../../src/orchestration/supervisor.js';
import {canonicalRuntime,runRuntimeBaselineCheck,runtimeDependencies} from '../../src/orchestration/supervisor-runtime.js';
import {fileManifest,digest} from '../../src/workspace/project.js';
import {mergeContract,validatePlan,bindObservation} from '../../src/acceptance/acceptance.js';
import {atomic} from '../../src/orchestration/run.js';
import {writeCoverageInputs} from '../../src/acceptance/review-evidence.js';
import {coverageIdentity} from '../../src/acceptance/coverage.js';
import {validateScopeAudit} from '../../src/acceptance/scope-audit.js';
import {validateCandidateReadiness} from '../../src/agents/implementation-handoff.js';

test('runtime repair permits orchestration fixes but protects gates, existing tests, packages and supervision',()=>{
    const before={'src/orchestration/feedback.ts':'old','src/acceptance/coverage.ts':'gate','tests/existing.test.ts':'test','package.json':'dependencies'};
    assert.deepEqual(runtimeRepairChanges(before,{...before,'src/orchestration/feedback.ts':'new'}),['src/orchestration/feedback.ts']);
    for(const file of ['src/orchestration/next.ts','src/cli/cli.ts','src/verification/group-evidence.ts','src/orchestration/new.ts','src/acceptance/coverage.ts','src/state/run-store.ts','src/state/checkpoint.ts','src/runtime/permissions.ts','src/verification/verification-tools.ts',
        'src/orchestration/supervisor.ts','src/orchestration/supervisor-runtime.ts','src/acceptance/scope-audit.ts','src/agents/implementation-handoff.ts',
        'src/acceptance/plan-preflight.ts','tests/existing.test.ts','package.json']){
        assert.throws(()=>runtimeRepairChanges(before,{...before,[file]:'changed'}),/protected file/);
    }
    assert.throws(()=>runtimeRepairChanges(before,before),/did not change/);
    assert.throws(()=>runtimeRepairChanges(before,{'src/acceptance/coverage.ts':'gate','tests/existing.test.ts':'test','package.json':'dependencies'}),/protected/);
    assert.deepEqual(runtimeRepairChanges(before,{...before,'tests/integration/supervisor-regression-transport.test.ts':'regression'}),
        ['tests/integration/supervisor-regression-transport.test.ts']);
});

test('supervision keeps original scope and registered requirements across recovery',()=>{
    const record:any={};const first={originalRequest:'Deliver sum.',acceptanceContract:{requirements:[{id:'sum',text:'Sum',evidenceKind:'behavior'}]}};
    preserveSupervisorScope(record,first);
    preserveSupervisorScope(record,{...first,acceptanceContract:{requirements:[...first.acceptanceContract.requirements,{id:'empty',text:'Empty'}]}});
    assert.throws(()=>preserveSupervisorScope(record,{...first,originalRequest:'Another task.'}),/scope changed/);
    assert.throws(()=>preserveSupervisorScope(record,first),/requirement changed/);
});

test('supervisor model follows task changes unless explicitly selected for the same service',()=>{
    const inherited={model:'old',modelMode:'follow-task',backend:'codex'};
    assert.deepEqual(supervisorModelSelection(undefined,inherited,'codex','new'),{model:'new',modelMode:'follow-task'});
    const selected={...inherited,modelMode:'selected'};
    assert.equal(supervisorModelSelection(undefined,selected,'codex','new').model,'old');
    assert.equal(supervisorModelSelection(undefined,selected,'claude','sonnet').model,'sonnet');
    assert.equal(supervisorModelSelection(null,selected,'codex','new').model,'new');
    assert.equal(supervisorModelSelection('gpt-6-luna',selected,'codex','new').model,'gpt-6-luna');
});

test('new timestamps and log paths do not hide a repeated supervisor failure',()=>{
    const state={candidateId:'same',status:'BLOCKED',error:'Failed /a/log-1793997988431.txt at 1793997988431'};
    assert.equal(supervisorFailureSignature(state),supervisorFailureSignature({...state,error:'Failed /b/log-1794000289881.txt at 1794000289881'}));
    assert.notEqual(supervisorFailureSignature(state),supervisorFailureSignature({...state,candidateId:'new'}));
    assert.throws(()=>supervisorDecision({action:'resume',diagnosis:'try again',evidenceRefs:[],nextRequest:'continue',retrySealedPlanId:'',repairSuccessMarkers:false}),/Invalid/);
});

test('only new bound outcomes and external evidence reopen a stopped recovery',()=>{
    const state={root:'/data/runs/id',candidateId:'c',status:'BLOCKED',error:'verification failed',acceptanceContract:{digest:'d'},planEnvironment:'v1'};
    const check={candidateId:'c',contractDigest:'d',required:true,requirementIds:['r'],method:'http',evidenceKind:'behavior',status:'FAIL'};
    const observed=(status:number,extra={})=>({...check,...extra,observations:[{method:'GET',url:'http://localhost:1234/health',status}]});
    const sig=(outcomes:any[],operatorObservations:any[]=[])=>supervisorFailureSignature({...state,operatorObservations,verification:{observations:outcomes}});
    assert.equal(sig([observed(503)]),sig([observed(503),observed(503,{verificationId:'later',check:'renamed'})],
        [{source:'/data/supervisors/session/attempts/21/observation.json',sha256:'auto'}]));
    assert.notEqual(sig([observed(503)]),sig([observed(404)]));
    assert.equal(sig([]),sig([observed(503,{candidateId:'old'}),observed(503,{contractDigest:'old'})]));
    assert.notEqual(sig([]),sig([],[{source:'/operator.txt',sha256:'new'}]));
    assert.equal(sig([],[{sha256:'one'}]),sig([],[{sha256:'one'},{sha256:'one'}]));
    assert.notEqual(supervisorFailureSignature(state),supervisorFailureSignature({...state,planEnvironment:'v2'}));
    const refusal=(text:string)=>supervisorFailureSignature({...state,history:[{result:{rejected:[text],
        recovery:{kind:'repair-review',nextAction:'finalize',requirementIds:['r']}}}]});
    assert.equal(refusal('Semantic review lacks candidate evidence: A'),refusal('Semantic review lacks candidate evidence: reworded A'));
    const repair=(order:number,expected:string)=>repairFailureSignature('see new log',{argv:['node','--test'],exit:{code:1},
        stdout:{failures:[`not ok ${order} - fixed test\n  duration_ms: ${order}\n  expected: ${expected}`]}});
    assert.equal(repair(5,'ready'),repair(9,'ready'));assert.notEqual(repair(5,'ready'),repair(5,'stopped'));
});

test('supervisor citations resolve relative to the diagnosing agent while enforcing read roots',async()=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-citations-'));
    try{
        const attempt=path.join(root,'attempt'),work=path.join(attempt,'agent-work');
        await fs.mkdir(work,{recursive:true});await fs.writeFile(path.join(attempt,'result.json'),'{}');
        await fs.writeFile(path.join(root,'outside.txt'),'outside');
        await supervisorEvidenceRefs(['../result.json:1'],work,[attempt]);
        await assert.rejects(supervisorEvidenceRefs(['../../outside.txt'],work,[attempt]),/escaped/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('outer delivery gate rejects forged SUCCESS, source mutation and missing actual observations',async()=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-outer-gate-'));
    try{
        const project=path.join(root,'work/project'),delivery=path.join(root,'delivery');
        await fs.mkdir(project,{recursive:true});await fs.writeFile(path.join(project,'index.mjs'),'export const value=2;\n');
        const files=await fileManifest(project),candidateId=digest(JSON.stringify(files));
        await fs.mkdir(path.join(root,'candidates',candidateId),{recursive:true});
        await atomic(path.join(root,'candidates',candidateId,'manifest.json'),{files});
        await fs.mkdir(delivery);await fs.cp(project,path.join(delivery,'source'),{recursive:true});
        const original='Return 2.',contract=mergeContract(undefined,[{id:'value',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
        const check={id:'cli',requirement:original,sourceQuote:original,sourceRefs:['index.mjs'],required:true,method:'command',
            requirementIds:['value'],evidenceKind:'behavior',assertion:{subject:'index.mjs',exercise:'Run',expected:'2'},
            argv:[process.execPath,'index.mjs'],expectedExit:0,expectedStdout:'2',timeoutMs:1000,service:null,steps:[]};
        const definition={contractDigest:contract.digest,coverage:'value',checks:[check]};
        const planDigest=validatePlan(definition,contract,original),verificationId='1-1234567890000';
        const report={candidateId,verificationId,contractDigest:contract.digest,planDigest,status:'PASS',
            observations:[bindObservation({status:'PASS'},check,contract,planDigest,candidateId,verificationId)]};
        const review={complete:true,unverified:[],conflicts:[],corrections:[],requirements:[{requirementId:'value',text:original,
            sourceQuote:original,method:'machine',checkIds:['cli'],evidencePaths:[],verdict:'PASS',limitation:''}]};
        await fs.mkdir(path.join(root,'verifications',verificationId),{recursive:true});
        await atomic(path.join(root,'verifications',verificationId,'plan.json'),{...definition,candidateId,planDigest});
        await atomic(path.join(delivery,'report.json'),{verification:report,coverage:review});
        const deliverables=[{id:'library',kind:'implementation',description:original,sourceQuote:original,requirementIds:['value']}];
        const scopeAudit=validateScopeAudit({reviewedRequirementIds:['value'],missing:[],limitations:[],deliverables},contract,original);
        const readinessReview={contractProblems:[],deliverables:[{deliverableId:'library',present:true,artifactKind:'implementation',evidencePaths:['index.mjs'],reason:'Fixture source exports value'}]};
        const candidateReadiness=validateCandidateReadiness(readinessReview,{candidateId,contract,deliverables,original,files});
        const state={status:'SUCCESS',stopConfirmed:true,root,work:path.join(root,'work'),delivery,candidateId,verificationId,scopeAudit,candidateReadiness,
            originalRequest:original,acceptanceContract:contract,verification:report,history:[],calls:[]};
        // This fixture tests binding enforcement with synthetic evidence. Real execution is tested by the native smoke.
        await validateSupervisedDelivery(state);
        await assert.rejects(validateSupervisedDelivery({...state,scopeAudit:null}),/scope audit/);
        await assert.rejects(validateSupervisedDelivery({...state,candidateReadiness:null}),/implementation readiness/);
        await assert.rejects(validateSupervisedDelivery({...state,candidateReadiness:{...candidateReadiness,filesDigest:'stale'}}),/implementation readiness/);
        await assert.rejects(validateSupervisedDelivery({...state,candidateReadiness:{...candidateReadiness,accepted:true,review:{...readinessReview,contractProblems:['Only audit documents exist']}}}),/implementation readiness/);
        const verificationDir=path.join(root,'verifications',verificationId);
        const inputs=await writeCoverageInputs(verificationDir,definition,report);
        const readReview={...review,readReceipt:inputs.readReceipt,unreadInputs:[]};
        const currentState={...state,lastCoverageReview:{inputIndex:inputs.indexFile}};
        await atomic(path.join(delivery,'report.json'),{verification:report,coverage:readReview});
        await validateSupervisedDelivery(currentState);
        await atomic(path.join(delivery,'report.json'),{verification:report,coverage:{...readReview,readReceipt:'unread'}});
        await assert.rejects(validateSupervisedDelivery(currentState),/did not read/);
        await atomic(path.join(delivery,'report.json'),{verification:report,coverage:readReview});
        const identity=coverageIdentity(report);
        const oldId='0-1234567890000',old={...report,verificationId:oldId,status:'FAIL',
            observations:[{...report.observations[0],verificationId:oldId,status:'FAIL',error:'invalid old test fixture'}]};
        const correction={verificationId:oldId,checkId:'cli',failureExcerpt:'invalid old test fixture',replacementCheckIds:['cli'],
            sourceQuote:original,reason:'The old fixture supplied an invalid input for the original requirement.'};
        const reviewRef=path.join(verificationDir,'conflict-review-1-2.json'),callRef=path.join(root,'calls','2-checker-review');
        const assessment={corrections:[correction],finding:''};
        await atomic(reviewRef,{...identity,assessment,callRef});
        const receipt={...correction,current:identity,environment:'test',oldPlanDigest:old.planDigest,reviewRef};
        const adjudicated={...currentState,history:[{result:old}],planEnvironment:'test',calls:[
            {dir:callRef,role:'checker-review',stopConfirmed:true,status:'GENERATED',outputMessage:JSON.stringify(assessment)}],
            lastCoverageReview:{...currentState.lastCoverageReview,...identity,environment:'test',receipts:[receipt]}};
        await validateSupervisedDelivery(adjudicated);
        await assert.rejects(validateSupervisedDelivery({...adjudicated,calls:[{...adjudicated.calls[0],outputMessage:'{}'}]}),/reviewer output/);
        await atomic(path.join(delivery,'report.json'),{verification:{...report,observations:[]},coverage:review});
        await assert.rejects(validateSupervisedDelivery(state),/independent delivery gate/);
        await fs.writeFile(path.join(delivery,'source/index.mjs'),'changed');
        await assert.rejects(validateSupervisedDelivery(state),/source binding/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('supervised launch validates malformed input before starting a worker',async()=>{
    await assert.rejects(runSupervised({prompt:'',maxSeconds:60}),/Provide/);
    await assert.rejects(runSupervised({prompt:'Task',maxSeconds:Infinity}),/budget/);
});

test('a stalled worker is stopped as an owned process before returning its diagnostic',async()=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-stall-'));
    try{
        const runtime=path.join(root,'runtime'),directory=path.join(root,'attempt');
        await fs.mkdir(path.join(runtime,'src'),{recursive:true});await fs.mkdir(directory);
        await fs.symlink(await fs.realpath(path.join(canonicalRuntime,'node_modules')),path.join(runtime,'node_modules'),'dir');
        const pidFile=path.join(root,'worker.pid');
        await fs.mkdir(path.join(runtime,'src/orchestration'),{recursive:true});await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),
            "import fs from 'node:fs';fs.writeFileSync("+JSON.stringify(pidFile)+",String(process.pid));console.log('READY');setInterval(()=>{},1000);\n");
        const result=await runSupervisedWorker({runtime,directory,data:root,record:{},pollMs:20,stallMs:500,
            signal:new AbortController().signal,deadline:Date.now()+10000,onRecorded:async()=>assert.fail('Fixture does not create a task')});
        assert.equal(result.stalled,true);
        const pid=Number(await fs.readFile(pidFile,'utf8'));
        assert.throws(()=>process.kill(pid,0),/ESRCH/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('fixed platform test runner supports required loopback tests with a clean credential environment',async()=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-platform-test-'));
    const previous=process.env.AVENRAIL_TEST_CREDENTIAL;
    process.env.AVENRAIL_TEST_CREDENTIAL='fixture-secret';
    try{
        const checked=await runRuntimeBaselineCheck({runtime:root,work:root,log:path.join(root,'logs'),
            deadline:Date.now()+5000,signal:new AbortController().signal,
            argv:[process.execPath,'-e',"require('node:assert/strict').equal(process.env.AVENRAIL_TEST_CREDENTIAL,undefined);const server=require('node:http').createServer();server.listen(0,'127.0.0.1',()=>server.close(()=>console.log('HOST_CHECK_PASS')));"]});
        assert.equal(checked.status,'PASS');assert.equal(checked.stopConfirmed,true);
        assert.match(await fs.readFile(checked.stdoutFile,'utf8'),/HOST_CHECK_PASS/);
    }finally{
        if(previous===undefined)delete process.env.AVENRAIL_TEST_CREDENTIAL;else process.env.AVENRAIL_TEST_CREDENTIAL=previous;
        await fs.rm(root,{recursive:true,force:true});
    }
});

test('runtime repair cannot substitute a different compiler or dependency tree through its link',async()=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-dependencies-'));
    try{
        const original=path.join(root,'original'),replacement=path.join(root,'replacement'),runtime=path.join(root,'runtime');
        for(const dir of [original,replacement,runtime])await fs.mkdir(dir);
        const link=path.join(runtime,'node_modules');await fs.symlink(original,link,'dir');
        const trusted=await runtimeDependencies(runtime);
        await fs.unlink(link);await fs.symlink(replacement,link,'dir');
        await assert.rejects(runtimeDependencies(runtime,trusted),/dependency link changed/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('platform patch tests do not discover the enclosing Avenrail repository',async()=>{
    const parent=path.join(canonicalRuntime,'.local');await fs.mkdir(parent,{recursive:true});
    const root=await fs.mkdtemp(path.join(parent,'supervisor-git-'));
    try{
        const code=`import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
const root=process.env.TMPDIR;
for(const folder of ['baseline','project','apply'])await fs.mkdir(path.join(root,folder));
for(const folder of ['baseline','apply'])await fs.writeFile(path.join(root,folder,'value.txt'),'old\\n');
await fs.writeFile(path.join(root,'project/value.txt'),'new\\n');
const diff=spawnSync('git',['diff','--no-index','--','baseline','project'],{cwd:root,encoding:'utf8'});
assert.equal(diff.status,1,diff.stderr);await fs.writeFile(path.join(root,'change.patch'),diff.stdout);
const result=spawnSync('git',['apply','-p2',path.join(root,'change.patch')],{cwd:path.join(root,'apply'),encoding:'utf8'});
assert.equal(result.status,0,result.stderr);assert.equal(await fs.readFile(path.join(root,'apply/value.txt'),'utf8'),'new\\n');console.log('PATCH_ENV_PASS');`;
        const checked=await runRuntimeBaselineCheck({runtime:canonicalRuntime,work:root,log:path.join(root,'logs'),
            deadline:Date.now()+10000,signal:new AbortController().signal,argv:[process.execPath,'--input-type=module','-e',code]});
        assert.equal(checked.status,'PASS',await fs.readFile(checked.stderrFile,'utf8'));
        assert.match(await fs.readFile(checked.stdoutFile,'utf8'),/PATCH_ENV_PASS/);
    }finally{await fs.rm(root,{recursive:true,force:true});}
});
