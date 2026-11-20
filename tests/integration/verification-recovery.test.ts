import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeContract, validatePlan } from '../../src/acceptance/acceptance.js';
import { recentFailedSteps } from '../../src/acceptance/review-evidence.js';
import { fileManifest } from '../../src/workspace/project.js';
import { createRuntimeMetrics } from '../../src/state/runtime-metrics.js';
import { executeVerification } from '../../src/verification/verification.js';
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
    assert.equal(result.report.status, 'PASS');
    assert.deepEqual(invoked, ['prepare', 'independent', 'prepare', 'dependent', 'independent']);
    assert.equal(modelPrompts.length, 2, 'the cached failed group must be regenerated');
    assert.match(modelPrompts[1], /PREPARATION_FAILED/);
    assert.match(modelPrompts[1], /PREREQUISITE_FAILED/);
    assert.equal(await readVerificationFailures(root, candidateId, contract.digest), null);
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
