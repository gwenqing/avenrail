import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('coverage reads actual staged attachments and publication rejects a changed attachment', () => {
    const fixture = fileURLToPath(new URL('../fixtures/acceptance-loop.mjs', import.meta.url));
    const run = spawnSync(process.execPath, ['--experimental-vm-modules', fixture, '--review-attachments'], {
        encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(run.status, 0, run.stderr);
    const results = JSON.parse(run.stdout);
    const valid = results['routing-success'];
    assert.equal(valid.status, 'SUCCESS', valid.error);
    assert.equal(valid.reviewedAttachments, valid.verificationId);
    assert.equal(valid.artifactExists, true);

    const changed = results['routing-attachment-tampered'];
    assert.ok(changed.reviewedAttachments);
    assert.notEqual(changed.status, 'SUCCESS');
    assert.equal(changed.artifactExists, false);
    const finalization = changed.history.find((entry: any) => entry.decision.kind === 'finalize');
    assert.ok(finalization.result.rejected.includes('Prepared acceptance attachments changed during final coverage review'));
});

test('deferred CLI artifacts allow real verification and require a valid patch before publication', () => {
    const fixture = fileURLToPath(new URL('../fixtures/acceptance-loop.mjs', import.meta.url));
    const run = spawnSync(process.execPath, ['--experimental-vm-modules', fixture, '--staged-delivery'], {
        encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    });
    assert.equal(run.status, 0, run.stderr);
    const results = JSON.parse(run.stdout);
    const valid = results['staged-delivery-valid'];
    assert.equal(valid.verifiers, 1);
    assert.equal(valid.history.find((entry: any) => entry.decision.kind === 'verify').result.status, 'PASS');
    assert.equal(valid.status, 'SUCCESS');
    assert.equal(valid.patchExists, true);
    assert.equal(valid.originalUnchanged, true);

    const invalidPatch = results['staged-delivery-bad-patch'];
    assert.equal(invalidPatch.history.find((entry: any) => entry.decision.kind === 'verify').result.status, 'PASS');
    assert.match(invalidPatch.history.find((entry: any) => entry.decision.kind === 'finalize').result.error, /verified input-baseline patch/);
    assert.equal(invalidPatch.artifactExists, false);

    const missingSource = results['staged-delivery-no-source'];
    assert.equal(missingSource.verifiers, 0);
    assert.match(missingSource.history[0].result.error, /IMPLEMENTATION_INCOMPLETE/);
    assert.equal(missingSource.artifactExists, false);
});
