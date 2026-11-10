import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeContract, validatePlan } from '../../src/acceptance/acceptance.js';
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
