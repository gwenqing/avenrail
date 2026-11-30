import {stageTestRuntime} from '../fixtures/test-runtime.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {fileManifest,digest} from '../../src/workspace/project.js';
import {recordBuild} from '../../src/workspace/build-identity.js';
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {taskResultSummary} from '../../src/state/task-result.js';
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
  const runtime=await stageTestRuntime(path.join(root,'runtime'));
  const temp = path.join(root, 'temp');
  const data = path.join(root, 'state');
  const backend = path.join(root, 'disabled-backend');
  await fs.mkdir(temp);
  await fs.writeFile(backend, '#!/bin/sh\nexit 7\n', {mode: 0o700});
  const run = (...args: string[]) => spawnSync(process.execPath, [
    '--import', path.join(productRoot, 'node_modules/tsx/dist/loader.mjs'),
    path.join(runtime, 'src/cli/cli.ts'), ...args, '--data-dir', 'state',
  ], {
    cwd: root, env: {PATH: process.env.PATH, TMPDIR: temp, AVENRAIL_CODEX_PATH: backend},
    encoding: 'utf8', timeout: 15000,
  });
  return {root, runtime, data, run};
}

test('direct resume uses the approved runtime entry and refuses changed files on retry',async t=>{
  const {data,run}=await isolatedCli(t);
  const id='next-2026-01-01T00-00-00-000Z',supervisorId='12345678-1234-1234-1234-123456789012';
  const root=path.join(data,'runs',id),control=path.join(data,'supervisors',supervisorId);
  const attempt=path.join(control,'attempts','1','runtime-repair-1'),runtime=path.join(attempt,'runtime');
  const approval=path.join(attempt,'approval.json');
  const source=path.join(runtime,'src/orchestration/next.ts'),compiled=path.join(runtime,'lib/orchestration/next.js');
  for(const dir of [root,path.dirname(source),path.dirname(compiled)])await fs.mkdir(dir,{recursive:true});
  const entry=(kind:string)=>"export async function runNext(input){return {id:input.resumeId,status:'STOPPED',runtime:"+JSON.stringify(kind)+",version:input.expectedProductVersion};}";
  await fs.writeFile(path.join(runtime,'package.json'),'{"type":"module"}');
  await fs.writeFile(source,entry('legacy-source'));
  await fs.writeFile(path.join(root,'supervision.json'),JSON.stringify({id:supervisorId,enabled:true,repairs:1}));
  await fs.writeFile(path.join(control,'supervisor.json'),JSON.stringify({id:supervisorId,runId:id,runtime,repairs:[{approval}]}));
  const approve=async()=>fs.writeFile(approval,JSON.stringify({runtime,manifest:await fileManifest(runtime)}));
  const resume=()=>run('resume',id,'--no-supervisor','--full-result');
  await approve();
  const legacy=resume();assert.equal(legacy.status,3,legacy.stderr);
  const version=digest(JSON.stringify(await fileManifest(path.join(runtime,'src'))));
  assert.equal(JSON.parse(legacy.stdout).runtime,'legacy-source');assert.equal(JSON.parse(legacy.stdout).version,version);
  await fs.writeFile(compiled,entry('compiled'));await recordBuild(runtime,version,'TSFILE: '+compiled);
  await approve();
  const built=resume();assert.equal(built.status,3,built.stderr);assert.equal(JSON.parse(built.stdout).runtime,'compiled');
  await fs.appendFile(source,'\n');const changed=resume();
  assert.equal(changed.status,4);assert.match(changed.stderr,/Approved supervisor runtime changed/);
});

test('the compiled CLI launches the compiled worker from the same build',async t=>{
  const {root,runtime,data}=await isolatedCli(t);
  await fs.copyFile(path.join(productRoot,'tsconfig.json'),path.join(runtime,'tsconfig.json'));
  const worker=path.join(runtime,'src/orchestration/supervisor-worker.ts');
  await fs.writeFile(worker,`
    import {promises as fs} from 'node:fs';import path from 'node:path';
    const dir=process.argv[2],input=JSON.parse(await fs.readFile(path.join(dir,'request.json'),'utf8'));
    const id=input.runId,root=path.join(input.dataDir,'runs',id),status='BUDGET_EXHAUSTED';
    await fs.writeFile(path.join(root,'run.json'),JSON.stringify({root,id,status,originalRequest:input.prompt,history:[],calls:[],
      worker:import.meta.url,version:input.expectedProductVersion,stopConfirmed:true}));
    await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({id,status,stopConfirmed:true}));
  `);
  const version=digest(JSON.stringify(await fileManifest(path.join(runtime,'src'))));
  const build=spawnSync(process.execPath,[path.join(runtime,'node_modules/typescript/bin/tsc'),'--listEmittedFiles'],
    {cwd:runtime,encoding:'utf8',timeout:30000});
  assert.equal(build.status,0,build.stdout+build.stderr);await recordBuild(runtime,version,build.stdout);
  const result=spawnSync(process.execPath,[path.join(runtime,'lib/cli/cli.js'),'run','--prompt','worker identity',
    '--data-dir',data,'--full-result'],{cwd:root,encoding:'utf8',timeout:20000});
  assert.equal(result.status,3,result.stderr);
  const state=JSON.parse(result.stdout);assert.equal(state.status,'BUDGET_EXHAUSTED',state.error);
  assert.equal(fileURLToPath(state.worker),path.join(runtime,'lib/orchestration/supervisor-worker.js'));
  assert.equal(state.version,version);
});

test('resume retries initialization from a fresh copy and preserves the partial workspace', async t => {
  const {root, run} = await isolatedCli(t);
  const input = path.join(root, 'input');
  await fs.writeFile(input, 'A file supplied instead of a source directory');
  const first = run('run', '--no-supervisor', '--prompt', 'Copy the fixture', '--repo', input);
  assert.equal(first.status, 3, first.stderr);
  const summary=JSON.parse(first.stdout);
  assert.equal(summary.status,'BLOCKED');assert.ok(first.stdout.length<2048);
  assert.equal(summary.calls,undefined);assert.match(summary.error,/ERR_FS_CP_NON_DIR_TO_DIR/);
  const failed=JSON.parse(await fs.readFile(summary.evidence.run,'utf8'));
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
  const resumedSummary=JSON.parse(second.stdout);
  assert.equal(resumedSummary.id,summary.id);assert.ok(second.stdout.length<2048);
  const resumed=JSON.parse(await fs.readFile(resumedSummary.evidence.run,'utf8'));
  assert.equal(resumed.id, failed.id);
  assert.equal(resumed.initializing, false);
  assert.equal(resumed.accessEvidence.method,'current-user');
  assert.match(resumed.error, /controller BLOCKED \[TOOL_CONFIGURATION\]/);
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
  assert.equal(task.runRoot, path.join(data, 'runs', task.id));
  const inspected = run('inspect', task.id);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.equal(JSON.parse(inspected.stdout).id, task.id);
  await assert.rejects(fs.stat(path.join(root, 'runtime-data')), {code: 'ENOENT'});
});

test('cancelling the supervised CLI returns one bounded JSON record with durable evidence',{timeout:20000},async t=>{
  const {root,runtime,data}=await isolatedCli(t);
  const child=spawn(process.execPath,['--import',path.join(productRoot,'node_modules/tsx/dist/loader.mjs'),
    path.join(runtime,'src/cli/cli.ts'),'run','--prompt','Cancellation fixture','--unlimited','--data-dir',data],
    {cwd:root,env:{PATH:process.env.PATH,TMPDIR:path.join(root,'temp'),AVENRAIL_CODEX_PATH:path.join(root,'disabled-backend')}});
  let stdout='',stderr='',cancelled=false;
  child.stdout.on('data',bytes=>stdout+=bytes);
  child.stderr.on('data',bytes=>{
    stderr+=bytes;
    if(!cancelled&&stderr.includes('"phase":"running"')){cancelled=true;child.kill('SIGTERM');}
  });
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  assert.equal(cancelled,true,stderr);assert.equal(code,3,stderr);
  assert.ok(Buffer.byteLength(stdout)<2048);assert.equal(stdout.trim().split('\n').length,1);
  const result=JSON.parse(stdout);
  assert.equal(result.status,'CANCELLED');assert.equal(result.supervision,undefined);
  const evidence=JSON.parse(await fs.readFile(result.evidence.supervision,'utf8'));
  assert.equal(evidence.status,result.status);assert.equal(result.runRoot,path.join(data,'runs',result.id));
  for(const file of Object.values(result.evidence))assert.ok((await fs.stat(file as string)).isFile());
});

test('full result is explicit and large failures remain bounded across host and CLI output',async t=>{
  const {root,run}=await isolatedCli(t),input=path.join(root,'invalid-repo');
  await fs.writeFile(input,'not a directory');
  const full=run('run','--no-supervisor','--prompt','Fixture','--repo',input,'--full-result');
  assert.equal(full.status,3,full.stderr);
  const state=JSON.parse(full.stdout);
  assert.ok(Array.isArray(state.history));assert.equal(state.status,'BLOCKED');
  for(const status of ['BLOCKED','CANCELLED']){
    const data=path.dirname(path.dirname(state.root)),message='failure'.repeat(100000);
    const record={...state,status,error:message,history:[message],supervision:{events:[message],phase:'stopped'}};
    const summary=taskResultSummary(record,data);
    assert.equal(taskResultSummary({...record,evidence:{failure:'current-exit'},lastRoleFailure:{rawRef:'previous-role'},
      supervision:{...record.supervision,roleReviewFailure:{ref:'previous-review'}}},data).evidence?.failure,'current-exit');
    assert.deepEqual(taskResultSummary(summary,data),summary);
    assert.ok(Buffer.byteLength(JSON.stringify(summary))<2048);
    assert.equal(summary.evidence?.run,path.join(state.root,'run.json'));
  }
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
