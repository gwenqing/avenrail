import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('inspect summary follows supervision and only exposes verification for the current candidate', async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'avenrail-inspect-'));
  t.after(() => rm(data, {recursive: true, force: true}));
  const root = path.join(data, 'runs', 'sample');
  await mkdir(root, {recursive: true});
  function inspect(summary = true, expectedCode = 0) {
    const result = spawnSync(process.execPath, ['--import','tsx','src/cli/cli.ts','inspect','sample',
      '--data-dir', data, ...(summary ? ['--summary'] : [])], {encoding: 'utf8'});
    assert.equal(result.status, expectedCode, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.equal(inspect(true, 1).status, 'NOT_STARTED');
  const verification = {candidateId:'previous', verificationId:'v1', status:'PASS'};
  const state = {status:'SUCCESS', candidateId:'current', verificationId:'v1', verification, delivery:'output', history:[]};
  await writeFile(path.join(root,'run.json'), JSON.stringify(state));
  await writeFile(path.join(root,'supervision.json'), JSON.stringify({enabled:true, status:'RUNNING', phase:'review'}));
  const active = inspect();
  assert.equal(active.status, 'RUNNING');
  assert.equal(active.phase, 'review');
  assert.equal(active.delivery, null);
  assert.equal(active.verification, null);
  assert.equal(active.crashRecoveryReady, null);
  assert.deepEqual(inspect(false).history, []);
  await rm(path.join(root,'supervision.json'));
  verification.candidateId = state.candidateId;
  await writeFile(path.join(root,'run.json'), JSON.stringify(state));
  const completed = inspect();
  assert.equal(completed.delivery, state.delivery);
  assert.equal(completed.verification.status, 'PASS');
  assert.equal(completed.verification.report, path.join(root,'verifications','v1','report.json'));
});
