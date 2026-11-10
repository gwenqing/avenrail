import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Next acceptance wiring with stubbed model and platform, not native end-to-end',async t=>{
 const file=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--experimental-vm-modules',file],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert.equal(run.status,0,run.stderr+'\n'+run.stdout);
 const results=JSON.parse(run.stdout.trim());
 for(const name of ['happy','design'])await t.test(name+' completes and persists delivery',()=>{
  assert.equal(results[name].status,'SUCCESS');assert.equal(results[name].savedStatus,'SUCCESS');
  assert.equal(results[name].artifactExists,true);assert.ok(results[name].contractDigest);
 });
 await t.test('omitted coverage cannot sign SUCCESS',()=>{
  assert.notEqual(results.omission.status,'SUCCESS');
  assert.match(JSON.stringify(results.omission.history),/Missing registered requirement: R2/);
 });
 await t.test('no implementation before requirement registration',()=>{
  assert.equal(results['no-contract'].executors,0);assert.notEqual(results['no-contract'].status,'SUCCESS');
 });
 await t.test('interrupted or invalid re-verification cannot reuse previous PASS',()=>{
  assert.notEqual(results.stale.status,'SUCCESS');assert.equal(results.stale.verificationId,'');
  assert.match(JSON.stringify(results.stale.history),/Missing current verification/);
 });
 await t.test('failed behavior cannot be redefined as semantic success',()=>{
  assert.equal(results.downgrade.executors,1);assert.notEqual(results.downgrade.status,'SUCCESS');
  assert.match(JSON.stringify(results.downgrade.history),/Cannot rewrite or downgrade/);
 });
});
