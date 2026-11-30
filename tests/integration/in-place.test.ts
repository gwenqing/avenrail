import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const product=fileURLToPath(new URL('../../',import.meta.url));
test('in-place CLI runs in the supplied dirty tree and retains baseline, failure and patch',async t=>{
    const repo=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-local-project-')));
    const parent=path.join(product,'.local');
    await fs.mkdir(parent,{recursive:true});
    const data=await fs.mkdtemp(path.join(parent,'in-place-test-'));
    t.after(async()=>{await fs.rm(repo,{recursive:true,force:true});await fs.rm(data,{recursive:true,force:true});});
    const git=(...args:string[])=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'});
    git('init','-q');
    await fs.writeFile(path.join(repo,'.gitignore'),'node_modules/\n.env\n');
    await fs.writeFile(path.join(repo,'page'),'original\n');
    git('add','page','.gitignore');
    await fs.appendFile(path.join(repo,'page'),'user edit\n');
    await fs.writeFile(path.join(repo,'task.md'),'Update page.');
    await fs.mkdir(path.join(repo,'node_modules'));
    await fs.writeFile(path.join(repo,'node_modules','installed'),'present');
    const backend=path.join(data,'codex-fixture');
    await fs.writeFile(backend,`#!/bin/sh
case " $* " in
  *" mcp list "*) echo '[]' ;;
  *" --version "*) echo fixture ;;
  *" exec "*) cat >/dev/null; test -f node_modules/installed || exit 9; echo change >> page; echo '{"type":"turn.completed"}' ;;
  *) exit 1 ;;
esac
`,{mode:0o700});
    const run=(extra:string[]=[],executable=backend)=>spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts','run','--in-place',
        '--repo',repo,'--task',path.join(repo,'task.md'),'--data-dir',data,...extra],{cwd:product,encoding:'utf8',timeout:30000,
        env:{...process.env,AVENRAIL_CODEX_PATH:executable}});
    const first=run(['--service-url','http://127.0.0.1:3000']);
    assert.equal(first.status,2,first.stderr);
    const result=JSON.parse(first.stdout);
    assert.equal(result.status,'REVIEW_REQUIRED');assert.equal(result.stopConfirmed,true);
    assert.equal(await fs.readFile(path.join(result.root,'baseline','page'),'utf8'),'original\nuser edit\n');
    assert.equal(await fs.readFile(path.join(repo,'page'),'utf8'),'original\nuser edit\nchange\n');
    assert.match(await fs.readFile(path.join(result.root,'change.patch'),'utf8'),/\+change/);
    assert.equal(git('show',':page'),'original\n');
    const denied=run(['--write-dir','..']);assert.equal(denied.status,4);
    const failure=run([],'/usr/bin/false');assert.equal(failure.status,3,failure.stderr);
    assert.equal(JSON.parse(failure.stdout).status,'BLOCKED');
    assert.equal(await fs.readFile(path.join(repo,'page'),'utf8'),'original\nuser edit\nchange\n');
});

test('managed browser rejects foreign origins and symlinked plans before launching',async t=>{
    const {captureInPlaceBrowser}=await import('../../src/verification/in-place-browser.js');
    const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-browser-plan-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const file=path.join(dir,'plan');
    await fs.writeFile(file,JSON.stringify([{path:'//example.org/',viewport:'desktop'}]));
    const capture=(plan:string)=>captureInPlaceBrowser('http://127.0.0.1:3000',plan,path.join(dir,'browser'),new AbortController().signal,Date.now()+10000);
    await assert.rejects(capture(file),/outside service origin/);
    const link=path.join(dir,'link');await fs.symlink(file,link);
    await assert.rejects(capture(link),/Invalid browser capture plan file/);
    await assert.rejects(fs.stat(path.join(dir,'browser')),/ENOENT/);
});

test('capture rejects a mismatched session without logging cookie values',()=>{
    const result=spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts','capture','--service-url','http://localhost:3000',
        '--plan','unused','--out','unused','--session-stdin'],{cwd:product,encoding:'utf8',
        input:JSON.stringify({origin:'http://localhost:3001',cookies:[{name:'demo',value:'private-fixture',domain:'localhost'}]})});
    assert.equal(result.status,4);assert.match(result.stderr,/Session origin mismatch/);
    assert.doesNotMatch(result.stdout+result.stderr,/private-fixture/);
});
