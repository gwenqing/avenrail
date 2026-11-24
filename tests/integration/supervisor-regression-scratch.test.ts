import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';
import {fileManifest} from '../../src/workspace/project.js';

test('supervisor tool HOME and TMPDIR use excluded scratch within the existing role boundary',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-scratch-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const work=path.join(root,'runtime');await fs.mkdir(path.join(work,'src'),{recursive:true});
 await fs.writeFile(path.join(work,'src/probe.ts'),'const n:number=7;console.log(n);');
 const before=await fileManifest(work),fake=path.join(root,'fake-codex');
 await fs.writeFile(fake,`#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
const args=process.argv.slice(2);
if(args.includes('mcp')){console.log('[]');process.exit(0);}
if(args.includes('--version')){console.log('fixture');process.exit(0);}
const policy=args.find(a=>a.startsWith('shell_environment_policy.set='));
const get=name=>JSON.parse(policy.match(new RegExp('"'+name+'"=("[^" ]*")'))[1]);
const scratch=get('HOME');if(get('TMPDIR')!==scratch)throw Error('scratch mismatch');
const result=spawnSync(process.execPath,['--import',${JSON.stringify(path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'))},'src/probe.ts'],{cwd:process.cwd(),env:{PATH:process.env.PATH,HOME:scratch,TMPDIR:scratch},encoding:'utf8'});
if(result.status!==0)throw Error(result.stderr);
const pycache=path.join(scratch,'Library/Caches/python');fs.mkdirSync(pycache,{recursive:true});fs.writeFileSync(path.join(pycache,'fixture.pyc'),'fixture cache');
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({scratch,toolOutput:result.stdout})}}));
console.log(JSON.stringify({type:'turn.completed'}));
`,{mode:0o700});
 await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
 const driver=path.join(root,'driver.mjs');
 await fs.writeFile(driver,`
import {supervisorAgent} from ${JSON.stringify(new URL('../../src/orchestration/supervisor-runtime.ts',import.meta.url).href)};
const result=await supervisorAgent({directory:${JSON.stringify(path.join(root,'call'))},work:${JSON.stringify(work)},readRoots:[],prompt:'fixture',schema:{type:'object'},backend:'codex',write:true,deadline:Date.now()+10000,signal:new AbortController().signal});
console.log(JSON.stringify(result));
`);
 const result=spawnSync(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),driver],{cwd:root,env:{...process.env,AVENRAIL_CODEX_PATH:fake},encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);
 const output=JSON.parse(result.stdout);assert.equal(output.scratch,path.join(work,'.local/supervisor-scratch'));assert.equal(output.toolOutput.trim(),'7');
 assert.deepEqual(await fileManifest(work),before);
 assert.equal(await fs.readFile(path.join(output.scratch,'Library/Caches/python/fixture.pyc'),'utf8'),'fixture cache');
});

test('CLI emits lifecycle progress on stderr and keeps stdout as one final JSON result',async t=>{
 const parent=path.join(canonicalRuntime,'.local');await fs.mkdir(parent,{recursive:true});
 const root=await fs.mkdtemp(path.join(parent,'cli-progress-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const fake=path.join(root,'disabled-model');await fs.writeFile(fake,'#!/bin/sh\nexit 1\n',{mode:0o700});
 const result=spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts','run','--prompt','Local deadline fixture','--data-dir',path.join(root,'data'),'--max-seconds','0.05'],{
  cwd:canonicalRuntime,env:{...process.env,AVENRAIL_CODEX_PATH:fake},encoding:'utf8',timeout:15000});
 assert.equal(result.status,3,result.stderr);
 const output=JSON.parse(result.stdout);assert.equal(output.status,'DEADLINE');
 const events=result.stderr.trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(events.length>=2);assert.ok(events.every(e=>e.type==='progress'));
 assert.equal(events.at(-1).status,'DEADLINE');assert.equal(events.at(-1).phase,'stopped');
 assert.ok(events.every(e=>e.runId===output.id));
 assert.equal(JSON.parse(await fs.readFile(output.evidence.supervision,'utf8')).status,'DEADLINE');
});
