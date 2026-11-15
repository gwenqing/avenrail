import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const cli=(args:string[])=>spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts',...args],{encoding:'utf8',timeout:10000});
test('CLI exposes machine-readable help and version, rejects removed management server',()=>{
 const help=cli(['--help']);assert.equal(help.status,0,help.stderr);assert.deepEqual(JSON.parse(help.stdout).commands,['version','doctor','run','resume','inspect','verify','preview']);
 const version=cli(['version']);assert.equal(version.status,0,version.stderr);assert.equal(typeof JSON.parse(version.stdout).version,'string');
 const web=cli(['web','--port','0']);assert.equal(web.status,4);assert.equal(web.stdout,'');assert.equal(JSON.parse(web.stderr).status,'ERROR');
});

const productRoot = fileURLToPath(new URL('../../', import.meta.url));
async function isolatedCli(t: import('node:test').TestContext) {
  const parent = path.join(productRoot, '.local');
  await fs.mkdir(parent, {recursive: true});
  const root = await fs.mkdtemp(path.join(parent, 'cli-interface-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const temp = path.join(root, 'temp');
  const data = path.join(root, 'state');
  const backend = path.join(root, 'disabled-backend');
  await fs.mkdir(temp);
  await fs.writeFile(backend, '#!/bin/sh\nexit 7\n', {mode: 0o700});
  const run = (...args: string[]) => spawnSync(process.execPath, [
    '--import', path.join(productRoot, 'node_modules/tsx/dist/loader.mjs'),
    path.join(productRoot, 'src/cli/cli.ts'), ...args, '--data-dir', 'state',
  ], {
    cwd: root, env: {PATH: process.env.PATH, TMPDIR: temp, AVENRAIL_CODEX_PATH: backend},
    encoding: 'utf8', timeout: 15000,
  });
  return {root, data, run};
}

test('resume retries initialization from a fresh copy and preserves the partial workspace', async t => {
  const {root, run} = await isolatedCli(t);
  const input = path.join(root, 'input');
  await fs.writeFile(input, 'A file supplied instead of a source directory');
  const first = run('run', '--no-supervisor', '--prompt', 'Copy the fixture', '--repo', input);
  assert.equal(first.status, 3, first.stderr);
  const failed = JSON.parse(first.stdout);
  assert.equal(failed.status, 'BLOCKED');
  assert.equal(failed.initializing, true);
  assert.equal(failed.stopConfirmed, true);
  assert.match(failed.error, /ERR_FS_CP_NON_DIR_TO_DIR/);
  await fs.writeFile(path.join(failed.work, 'project', 'partial.txt'), 'partially imported file');

  await fs.unlink(input);
  await fs.mkdir(input);
  await fs.writeFile(path.join(input, 'README.md'), '# Corrected input\n');
  const second = run('resume', failed.id, '--no-supervisor', '--additional-seconds', '20');
  assert.equal(second.status, 3, second.stderr);
  const resumed = JSON.parse(second.stdout);
  assert.equal(resumed.id, failed.id);
  assert.equal(resumed.initializing, false);
  assert.match(resumed.error, /native sandbox canary failed/);
  assert.deepEqual(await fs.readdir(path.join(resumed.work, 'project')), ['README.md']);
  const archive = (await fs.readdir(resumed.root)).find(name => name.startsWith('initialization-retry-'));
  assert.ok(archive);
  assert.equal(await fs.readFile(path.join(resumed.root, archive, 'initial-work/project/partial.txt'), 'utf8'), 'partially imported file');
});

test('legacy run and inspect use the same explicit data directory', async t => {
  const {root, data, run} = await isolatedCli(t);
  await fs.writeFile(path.join(root, 'task.md'), 'Local deadline fixture');
  const result = run('run', '--legacy-profile', 'web-counter', '--task', 'task.md', '--max-seconds', '0.001');
  assert.equal(result.status, 2, result.stderr);
  const task = JSON.parse(result.stdout);
  assert.equal(task.root, path.join(data, 'runs', task.id));
  const inspected = run('inspect', task.id);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.equal(JSON.parse(inspected.stdout).id, task.id);
  await assert.rejects(fs.stat(path.join(root, 'runtime-data')), {code: 'ENOENT'});
});

test('preview returns a failing exit code if the service exits before readiness', async t => {
  const {data, run} = await isolatedCli(t);
  const root = path.join(data, 'runs', 'fixture');
  const delivery = path.join(root, 'delivery-1');
  const source = path.join(delivery, 'source');
  const candidate = path.join(root, 'candidates', 'candidate');
  const verification = path.join(root, 'verifications', '1');
  await Promise.all([source, candidate, verification].map(dir => fs.mkdir(dir, {recursive: true})));
  const server = 'process.exit(7);\n';
  await fs.writeFile(path.join(source, 'server.cjs'), server);
  await fs.writeFile(path.join(candidate, 'manifest.json'), JSON.stringify({
    files: {'server.cjs': createHash('sha256').update(server).digest('hex')},
  }));
  await fs.writeFile(path.join(root, 'run.json'), JSON.stringify({
    mode: 'next', status: 'SUCCESS', stopConfirmed: true, delivery, candidateId: 'candidate', verificationId: '1',
  }));
  await fs.writeFile(path.join(verification, 'plan.json'), JSON.stringify({
    checks: [{method: 'http', service: {argv: [process.execPath, 'server.cjs'], readyPath: '/', readyStatus: 200, timeoutMs: 1000}}],
  }));
  const result = run('preview', 'fixture', '--max-seconds', '2');
  assert.equal(result.status, 4, result.stderr);
  const preview = JSON.parse(result.stdout);
  assert.equal(preview.closed, true);
  assert.match(preview.error, /Service exited before readiness/);
});
