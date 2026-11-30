import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeContract, validatePlan } from '../../src/acceptance/acceptance.js';
import { commandRunner } from '../../src/runtime/command-runner.js';
import { recentFailedSteps } from '../../src/acceptance/review-evidence.js';
import { digest, fileManifest } from '../../src/workspace/project.js';
import { createRuntimeMetrics } from '../../src/state/runtime-metrics.js';
import { executeVerification } from '../../src/verification/verification.js';
import { groupReceiptFile, verifyGroupEvidence } from '../../src/verification/group-evidence.js';
import { readVerificationFailures } from '../../src/verification/verification-recovery.js';

const original = 'Verify the service workflow.';
const contract = mergeContract(undefined, [{
    id: 'workflow', text: original, sourceQuote: original, evidenceKind: 'behavior',
}], original);
const candidateId = 'candidate';

function check(id: string, extras: object = {}) {
    return {
        id, method: 'command', phase: undefined, required: true, requirementIds: ['workflow'],
        evidenceKind: 'behavior', requirement: original, sourceQuote: original, sourceRefs: ['app.txt'],
        assertion: {subject: 'service workflow', exercise: id, expected: 'OK'},
        argv: ['fixture-command', id], timeoutMs: 1000, expectedExit: 0, expectedStdout: 'OK',
        service: null, steps: [], ...extras,
    };
}
const checks = [
    check('prepare', {phase: 'preparation'}),
    check('dependent', {dependsOn: ['prepare']}),
    check('independent'),
];
const plan = {contractDigest: contract.digest, coverage: original, reuseGuards: [], checks};

test('an unfinished attempt persists preparation failure, skips its dependent and repairs on the next verification', async t => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'avenrail-recovery-'));
    t.after(() => fs.rm(root, {recursive:true, force:true}));
    const project = path.join(root, 'project');
    await fs.mkdir(project);
    await fs.writeFile(path.join(project, 'app.txt'), 'fixture');
    const before = await fileManifest(project);
    const invoked: string[] = [];
    const modelPrompts: string[] = [];
    const state = {
        candidateId, acceptanceContract: contract, revision: 1, deadline: Date.now() + 10_000,
        inputManifest: null, trustedVerificationEvidence: [], planRecords: [], planEnvironment: 'fixture',
    };
    const options = {
        root, work: root, project, productRoot: root, prompt: original, before,
        d: {request: original}, prepared: {platformObservations: []},
        model: async (_role: string, prompt: string) => {
            modelPrompts.push(prompt);
            return JSON.stringify(plan);
        },
        verificationContext: () => ({}), lastModelWork: () => project, knownRawRefs: () => [],
        onStop: () => {}, isStopped: () => true, metrics: createRuntimeMetrics(undefined),
    };
    const stop = new AbortController();
    await assert.rejects(executeVerification({
        ...options, state, signal: stop.signal,
        command: async ([, id]) => {
            invoked.push(id);
            if (id === 'prepare') return {exit: {code: 1}, stdout: '', stderr: 'missing fixture'};
            const recorded = await readVerificationFailures(root, candidateId, contract.digest);
            assert.deepEqual(recorded?.failures.map(f => [f.check, f.failureKind]), [['prepare', 'PREPARATION_FAILED']]);
            assert.deepEqual(recorded?.blockedOrInterrupted.map(f => [f.check, f.blockedBy]), [['dependent', ['prepare']]]);
            stop.abort(new Error('Verification deadline reached'));
            stop.signal.throwIfAborted();
        },
    }), /Verification deadline reached/);
    assert.deepEqual(invoked, ['prepare', 'independent']);
    const [attempt] = await fs.readdir(path.join(root, 'verifications'));
    await assert.rejects(fs.access(path.join(root, 'verifications', attempt, 'report.json')), {code:'ENOENT'});
    assert.equal(await readVerificationFailures(root, 'different-candidate', contract.digest), null);

    const result = await executeVerification({
        ...options, state: {...state, revision: 2, deadline: Date.now() + 10_000},
        signal: new AbortController().signal,
        command: async ([, id]) => {
            invoked.push(id);
            return {exit: {code: 0}, stdout: 'OK'};
        },
    });
    assert.equal(result.kind, 'verification');
    assert.equal(result.report?.status, 'PASS');
    assert.deepEqual(invoked, ['prepare', 'independent', 'prepare', 'dependent', 'independent']);
    assert.equal(modelPrompts.length, 2, 'the cached failed group must be regenerated');
    assert.match(modelPrompts[1], /PREPARATION_FAILED/);
    assert.match(modelPrompts[1], /PREREQUISITE_FAILED/);
    assert.equal(await readVerificationFailures(root, candidateId, contract.digest), null);
});

test('scoped checks run with prerequisites and separate evidence while full acceptance still covers every ID', async t => {
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-diagnostic-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const project=path.join(root,'project');
    await fs.mkdir(project);
    await fs.writeFile(path.join(project,'app.txt'),'fixture');
    await fs.writeFile(path.join(project,'check.cjs'),"const fs=require('node:fs'); const value=fs.readFileSync('app.txt','utf8'); if(value!==process.argv[2])process.exit(1); console.log(value);");
    const before=await fileManifest(project);
    const acceptanceContract=mergeContract(contract,[{id:'output',text:'service',sourceQuote:'service',evidenceKind:'behavior'}],original);
    const stop=new AbortController();
    const state={candidateId,acceptanceContract,revision:1,deadline:Date.now()+60_000,inputManifest:null,
        trustedVerificationEvidence:[],planRecords:[],planEnvironment:'fixture'};
    const metrics=createRuntimeMetrics(undefined);
    const run=commandRunner({work:root,deadline:()=>state.deadline,signal:stop.signal,onStop:()=>{},logDir:path.join(root,'command-logs')});
    const executed:string[][]=[],groups:string[][]=[],requests:string[]=[];
    const submittedPlans:{candidateId:string;contractDigest:string;environment:string;ref:string;sha256:string;intentDigest?:string}[]=[];
    const options={root,work:root,project,productRoot:root,prompt:original,before,state,signal:stop.signal,submittedPlans,
        prepared:{platformObservations:[]},metrics,verificationContext:()=>({}),lastModelWork:()=>project,
        knownRawRefs:()=>[],onStop:()=>{},isStopped:()=>true,
        command:(argv:string[],cwd:string,timeoutMs:number)=>{executed.push(argv);return run({argv,cwd,timeoutMs,network:'none'});},
        model:async(role:string,request:string)=>{
            assert.equal(role,'verifier');
            requests.push(request);
            const context=JSON.parse(request.split('Independent runtime context:\n')[1].split('\n')[0]);
            const ids:string[]=context.requirements.map((r:{id:string})=>r.id);
            groups.push(ids);
            const checks=ids.flatMap<Record<string,unknown>>(id=>{
                const argv=[process.execPath,'check.cjs',id==='output'?'wrong':'fixture'];
                const exercise=check(id,{requirementIds:[id],argv,expectedStdout:'fixture',timeoutMs:6000});
                return id==='output'?[{...exercise,id:'prepare',phase:'preparation'},{...exercise,dependsOn:['prepare']}]:[exercise];
            });
            return JSON.stringify({contractDigest:context.contractDigest,coverage:'Observed public service output',reuseGuards:[],checks});
        }};
    const attempt=(ids:string[])=>executeVerification({...options,d:{request:original,expectedObservation:'Read the actual candidate output',verificationRequirementIds:ids}});
    for(const invalid of [['missing'],['workflow','workflow'],['workflow','output']]){
        await assert.rejects(attempt(invalid),/scope/);
    }
    await assert.rejects(executeVerification({...options,d:{request:original,verificationRequirementIds:['workflow'],reuseVerificationId:'1-1'}}),/cannot be combined/);
    assert.deepEqual(groups,[]);

    const success=await attempt(['workflow']);
    assert.equal(success.kind,'diagnostic');
    const diagnostic=success.diagnostic;
    assert.equal(diagnostic.status,'PASS');
    assert.equal(diagnostic.purpose,'DIAGNOSTIC');
    assert.deepEqual(diagnostic.unassessedRequirementIds,['output']);
    assert.deepEqual(JSON.parse(await fs.readFile(diagnostic.reportRef,'utf8')),JSON.parse(JSON.stringify(diagnostic)));
    assert.equal(path.dirname(diagnostic.reportRef),path.join(root,'diagnostics',diagnostic.diagnosticId));
    assert.equal('reusablePlan' in success,false);
    assert.equal('verificationId' in diagnostic,false);
    const sealed=JSON.parse(await fs.readFile(diagnostic.planRef,'utf8'));
    assert.throws(()=>validatePlan(sealed,acceptanceContract,original),/Diagnostic plan/);
    const observation=diagnostic.observations[0];
    assert.equal(observation.diagnosticId,diagnostic.diagnosticId);
    assert.equal(observation.attemptId,diagnostic.diagnosticId);
    assert.equal(observation.contractDigest,acceptanceContract.digest);
    assert.equal(observation.candidateId,candidateId);
    assert.equal(observation.planDigest,diagnostic.planDigest);
    assert.match(path.relative(root,observation.stdoutFile),/^command-logs\/[^/]+\/stdout\.log$/);
    assert.equal(await fs.readFile(observation.stdoutFile,'utf8'),observation.stdout);
    assert.equal(await fs.readFile(observation.stderrFile,'utf8'),observation.stderr);
    assert.equal(observation.stdout.trim(),'fixture');
    assert.equal('verificationId' in observation,false);
    const failure=await attempt(['output']);
    assert.equal(failure.kind,'diagnostic');
    assert.equal(failure.diagnostic.status,'FAIL');
    assert.deepEqual(failure.diagnostic.observations.map(o=>[o.check,o.failureKind]),
        [['prepare','PREPARATION_FAILED'],['output','PREREQUISITE_FAILED']]);
    assert.deepEqual(failure.diagnostic.observations[1].blockedBy,['prepare']);
    assert.equal(executed.length,2);
    assert.equal(await readVerificationFailures(root,candidateId,acceptanceContract.digest),null);
    await assert.rejects(fs.access(path.join(root,'verifications')),{code:'ENOENT'});
    const raw=JSON.parse(await fs.readFile(failure.diagnostic.planRef,'utf8'));
    const bytes=JSON.stringify({contractDigest:raw.contractDigest,coverage:raw.coverage,reuseGuards:raw.reuseGuards,checks:raw.checks});
    const callDir=path.join(root,'calls','1-verifier');await fs.mkdir(callDir,{recursive:true});
    const ref=path.join(callDir,'plan-artifact.json');await fs.writeFile(ref,bytes);
    submittedPlans.push({candidateId,contractDigest:acceptanceContract.digest,environment:state.planEnvironment,ref,sha256:digest(bytes),intentDigest:failure.diagnostic.intentDigest});
    const retried=await attempt(['output']);
    assert.equal(retried.kind,'diagnostic');
    assert.equal(retried.diagnostic.status,'FAIL','an explicitly reconfirmed product failure remains observable');
    assert.equal(retried.diagnostic.submittedPlan,null,'a prior failed submission must be reconfirmed');
    assert.equal(retried.diagnostic.planDigest,failure.diagnostic.planDigest);
    assert.notEqual(retried.diagnostic.attemptId,failure.diagnostic.attemptId);
    assert.ok(requests.at(-1)?.includes(failure.diagnostic.reportRef));
    assert.ok(requests.at(-1)?.includes('explicitly resubmit the same checks'));
    const full=await attempt([]);
    assert.equal(full.kind,'verification');
    assert.equal(full.report.status,'FAIL');
    assert.equal(full.report.attemptId,full.report.verificationId);
    assert.equal(full.reusablePlan.verificationId,full.report.verificationId);
    assert.deepEqual(groups,[['workflow'],['output'],['output'],['workflow','output']]);
    assert.equal((await readVerificationFailures(root,candidateId,acceptanceContract.digest))?.failures[0].evidenceRef,path.join(root,'verifications',full.report.verificationId,'report.json'));
    const timing=metrics.summary().groups.find(g=>g.name==='diagnostic-verification');
    assert.deepEqual(timing?.statuses,{PASS:1,FAIL:2});
});

test('prerequisites must refer to earlier checks and preparation cannot be declared on a browser check', () => {
    for (const invalid of [
        [check('one', {dependsOn: ['missing']})],
        [check('one', {dependsOn: ['two']}), check('two')],
        [check('one'), check('two', {dependsOn: ['one', 'one']})],
        [check('one', {method:'browser', phase:'preparation'})],
    ]) {
        assert.throws(() => validatePlan({...plan, checks: invalid}, contract, original), /prerequisites|phase preparation/);
    }
});

test('a confirmed group executes before the next group is planned, with full instructions confined to its assignment',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-group-execution-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const project=path.join(root,'project');
    await fs.mkdir(project);
    await fs.writeFile(path.join(project,'probe.cjs'),'process.stdout.write(process.argv[2])');
    const original='Observe output alpha. Observe output beta.';
    const requirements=['alpha','beta'].map(id=>({id,text:'Observe output '+id+'.',sourceQuote:'Observe output '+id+'.',evidenceKind:'behavior' as const}));
    const acceptanceContract=mergeContract(undefined,requirements,original);
    const before=await fileManifest(project);
    const state={candidateId:digest(JSON.stringify(before)),acceptanceContract,revision:1,deadline:Date.now()+30_000,
        inputManifest:null,trustedVerificationEvidence:[],planRecords:[],planEnvironment:'fixture',planGroupSize:1};
    const signal=new AbortController().signal;
    const run=commandRunner({work:root,deadline:()=>state.deadline,signal,onStop:()=>{},logDir:path.join(root,'command-logs')});
    const trace:string[]=[];
    let blockSecond=true;
    const options={root,work:root,project,productRoot:root,prompt:original,before,state,signal,prepared:{platformObservations:[]},
        d:{request:'All-groups Controller directive',expectedObservation:'All-groups Controller expectation'},
        metrics:createRuntimeMetrics(undefined),verificationContext:()=>({}),lastModelWork:()=>project,
        knownRawRefs:()=>[],onStop:()=>{},isStopped:()=>true,
        command:(argv:string[],cwd:string,timeoutMs:number)=>{
            trace.push('execute:'+argv[2]);
            return run({argv,cwd,timeoutMs,network:'none'});
        },
        model:async(role:string,input:string)=>{
            assert.equal(role,'verifier');
            const context=JSON.parse(input.split('Independent runtime context:\n')[1].split('\n')[0]);
            assert.equal(context.requirements.length,1);
            const [requirement]=context.requirements;
            const id=requirement.id;
            assert.ok(!input.includes('All-groups Controller'));
            assert.ok(!input.includes(requirements.find(r=>r.id!==id)!.sourceQuote));
            trace.push('plan:'+id);
            if(id==='beta'){
                assert.equal(trace.at(-2),'execute:alpha');
                const base=path.join(root,'verifications');
                const folders=(await fs.readdir(base)).sort();
                const attempt=path.join(base,folders.at(-1)!);
                await assert.rejects(fs.access(path.join(attempt,'report.json')),{code:'ENOENT'});
                const [folder]=await fs.readdir(path.join(attempt,'groups'));
                const report=JSON.parse(await fs.readFile(groupReceiptFile(attempt,folder),'utf8'));
                assert.equal(report.verificationId,folders.at(-1));
                assert.equal(report.observations[0].stdout,'alpha');
                assert.deepEqual(report.requirementIds,['alpha']);
                if(blockSecond)throw Error('Second group blocked');
            }
            return JSON.stringify({contractDigest:acceptanceContract.digest,coverage:id,reuseGuards:[],checks:[
                check(id,{requirementIds:[id],requirement:requirement.text,sourceQuote:requirement.sourceQuote,
                    sourceRefs:['probe.cjs'],argv:[process.execPath,'probe.cjs',id],expectedStdout:id,timeoutMs:5000}),
            ]});
        }};
    await assert.rejects(executeVerification(options),/Second group blocked/);
    assert.deepEqual(trace,['plan:alpha','execute:alpha','plan:beta']);
    blockSecond=false;
    const complete=await executeVerification(options);
    assert.equal(complete.kind,'verification');
    assert.equal(complete.report.status,'PASS');
    assert.deepEqual(complete.report.observations.map(o=>[o.stdout,o.verificationId]),
        [['alpha',complete.report.verificationId],['beta',complete.report.verificationId]]);
    assert.deepEqual(trace,['plan:alpha','execute:alpha','plan:beta','execute:alpha','plan:beta','execute:beta']);
    const report=JSON.parse(JSON.stringify(complete.report));
    const sealed=JSON.parse(await fs.readFile(report.planRef,'utf8'));
    const dir=path.dirname(report.planRef);
    const verify={dir,plan:sealed,report,environment:state.planEnvironment,contract:acceptanceContract,original};
    assert.equal(report.executionGroups.length,2);
    await verifyGroupEvidence(verify);
    await assert.rejects(verifyGroupEvidence({...verify,environment:'other-runtime'}),/group binding differs/);
    await assert.rejects(verifyGroupEvidence({...verify,report:{...report,candidateId:'other-candidate'}}),/group binding differs/);
    await assert.rejects(verifyGroupEvidence({...verify,report:{...report,executionGroups:report.executionGroups.slice(1)}}),
        /index differs/);
    const edited=structuredClone(report);
    edited.observations[0].stdout='different';
    await assert.rejects(verifyGroupEvidence({...verify,report:edited}),/differs from confirmed execution groups/);
    await fs.appendFile(groupReceiptFile(dir,report.executionGroups[0].id),' ');
    await assert.rejects(verifyGroupEvidence(verify),/receipt changed/);
});

test('retry context preserves recorded failures for each check method and candidate',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-browser-retry-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const verificationId='1-100';
    const dir=path.join(root,'verifications',verificationId);
    await fs.mkdir(dir,{recursive:true});
    const binding={candidateId,contractDigest:contract.digest,planDigest:'plan',verificationId};
    await fs.writeFile(path.join(dir,'plan.json'),JSON.stringify({...binding,checks:[{id:'play'}]}));
    const target='http://127.0.0.1:{PORT}/index.html';
    const navigation={action:'goto',selector:'body',value:target,url:'about:blank',status:'FAIL',error:'TypeError: Invalid URL'};
    const assertion={status:'ERROR',stage:'decode',actual:{format:'unexpected'},details:'x'.repeat(3100)};
    for(const [method,entry] of [['browser',navigation],['command',assertion]] as const){
        const failure={...binding,check:'play',method,status:'FAIL',requirementIds:['workflow'],observations:[entry]};
        await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...binding,status:'FAIL',observations:[failure]}));
        const retry=await readVerificationFailures(root,candidateId,contract.digest);
        assert.deepEqual(retry?.failures[0].failedObservations,[entry]);
        assert.deepEqual(retry?.failures[0].affectedRequirementIds,['workflow']);
    }
    assert.equal(await readVerificationFailures(root,'other',contract.digest),null);
});


test('retry context retains distinct failed steps on this candidate and identifies their position', () => {
    function attempt(id: string, expected: string, candidate = candidateId) {
        const binding = {verificationId: id, candidateId: candidate, planDigest: id, contractDigest: contract.digest};
        return {result: {...binding, planRef: id, observations: [{...binding, status: 'FAIL', check: 'flow',
            observations: [{action: 'click', selector: 'button'}, {action: 'assertText', selector: 'output',
                expected, status: 'FAIL', error: 'observed a different result'}]}]}};
    }
    const history = [attempt('1','first'), attempt('2','second'), attempt('3','first'), attempt('4','foreign','elsewhere')];
    const failures = recentFailedSteps(history, candidateId, contract.digest);
    assert.deepEqual(failures.map(item => item.verificationId), ['3','2']);
    assert.equal(failures[0].step, 2);
    assert.equal(failures[0].precedingActions[0].selector, 'button');
    assert.deepEqual(recentFailedSteps(history, candidateId, 'different-contract'), []);
});

test('a checker pointing inside a planning snapshot is regenerated before execution',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-snapshot-check-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const project=path.join(root,'project');
    await fs.mkdir(project);
    await fs.writeFile(path.join(project,'app.txt'),'OK');
    const before=await fileManifest(project);
    const snapshotFile=path.join(root,'inputs','7','project','app.txt');
    const prompts:string[]=[],executed:string[][]=[];
    const result=await executeVerification({
        root,work:root,project,productRoot:root,prompt:original,before,d:{request:original},
        state:{candidateId,acceptanceContract:contract,revision:1,deadline:Date.now()+10000,planRecords:[],
            inputManifest:null,trustedVerificationEvidence:[],planEnvironment:'fixture'},
        signal:new AbortController().signal,prepared:{platformObservations:[]},
        model:async (_role,prompt)=>{
            prompts.push(prompt);
            const file=prompts.length===1?snapshotFile:'app.txt';
            return JSON.stringify({...plan,checks:[check('read',{argv:[process.execPath,'-e',
                'process.stdout.write(require("fs").readFileSync('+JSON.stringify(file)+'))']})]});
        },
        command:async argv=>{executed.push(argv);return {exit:{code:0},stdout:'OK'};},
        verificationContext:()=>({}),lastModelWork:()=>project,knownRawRefs:()=>[],
        onStop:()=>{},isStopped:()=>true,metrics:createRuntimeMetrics(undefined),
    });
    assert.equal(result.report?.status,'PASS');
    assert.equal(prompts.length,2);
    assert.match(prompts[1],/uses a planning snapshot path/);
    assert.equal(executed.filter(argv=>argv.includes('-e')&&argv.some(arg=>arg.includes('readFileSync("app.txt")'))).length,1);
    assert.ok(executed.every(argv=>!argv.join(' ').includes(snapshotFile)));
});

test('retry context distinguishes diagnostic failures at the same assertion using the actual input and receipt', () => {
    const receipt = {purpose:'DIAGNOSTIC', candidateId, contractDigest:contract.digest, environment:'env', planDigest:'sealed'};
    function attempt(id:string, key:string, observationId=id) {
        const binding = {...receipt, diagnosticId:id};
        const observations = [{action:'press',value:key}, {action:'assertText',selector:'#output',expected:'ready',actual:'waiting',status:'FAIL'}];
        return {result:{...binding, planRef:'plan', reportRef:'report', observations:[
            {...binding,diagnosticId:observationId,check:'flow',status:'FAIL',observations}
        ]}};
    }
    const history = [attempt('older','a'),attempt('latest','b'),attempt('foreign','c','different')];
    const steps = recentFailedSteps(history,candidateId,contract.digest,'env');
    assert.deepEqual(steps.map(row=>[row.diagnosticId,row.precedingActions[0].value]),[['latest','b'],['older','a']]);
    assert.deepEqual(recentFailedSteps(history,candidateId,contract.digest,'another environment'),[]);
});
