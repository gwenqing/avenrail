import {stageTestRuntime} from '../fixtures/test-runtime.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {copySupervisorRuntime,stageRuntimeRepair} from '../../src/orchestration/supervisor-runtime.js';
import {fileManifest} from '../../src/workspace/project.js';

test('only accepted source enters the reviewed runtime, including when the agent built its own lib',async t=>{
 const base=await fs.mkdtemp(path.join(tmpdir(),'avenrail-staging-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const source=path.join(base,'source'),draft=path.join(base,'draft');
 for(const dir of ['src/orchestration','tests','scripts','node_modules'])await fs.mkdir(path.join(source,dir),{recursive:true});
 for(const file of ['package.json','package-lock.json','tsconfig.json'])await fs.writeFile(path.join(source,file),'{}');
 await fs.writeFile(path.join(source,'src/orchestration','feedback.ts'),'export const value=1;');
 await copySupervisorRuntime(source,draft);
 const before=await fileManifest(draft);
 await fs.mkdir(path.join(draft,'lib'),{recursive:true});await fs.writeFile(path.join(draft,'lib','example.js'),'throw Error("unreviewed JS");');
 await assert.rejects(stageRuntimeRepair(source,draft,path.join(base,'no-source'),before),/did not change source/);
 await fs.writeFile(path.join(draft,'src/orchestration','feedback.ts'),'export const value=2;');
 await fs.writeFile(path.join(draft,'package.json'),'{"scripts":{}}');
 await assert.rejects(stageRuntimeRepair(source,draft,path.join(base,'protected'),before),/protected file/);
 await fs.writeFile(path.join(draft,'package.json'),'{}');
 const runtime=path.join(base,'accepted');
 const staged=await stageRuntimeRepair(source,draft,runtime,before);
 assert.deepEqual(staged.changed,['src/orchestration/feedback.ts']);
 assert.equal(await fs.readFile(path.join(runtime,'src/orchestration/feedback.ts'),'utf8'),'export const value=2;');
 await assert.rejects(fs.stat(path.join(runtime,'lib')),{code:'ENOENT'});
 assert.deepEqual(staged.after,await fileManifest(runtime));
});

test('the repair and review entry points publish only the CLI built and exercised by platform tests', {timeout:45000}, async t=>{
 const {execFile}=await import('node:child_process');
 const {promisify}=await import('node:util');
 const {pathToFileURL,fileURLToPath}=await import('node:url');
 const installed=fileURLToPath(new URL('../../',import.meta.url));
 const base=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-repair-pipeline-')));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const host=await stageTestRuntime(path.join(base,'host'));
 const source=path.join(base,'source'),attempt=path.join(base,'attempt');
 for(const dir of ['src/cli','src/orchestration','tests/unit','scripts'])await fs.mkdir(path.join(source,dir),{recursive:true});
 await fs.symlink(await fs.realpath(path.join(installed,'node_modules')),path.join(source,'node_modules'),'dir');
 await fs.writeFile(path.join(source,'package.json'),'{"type":"module","private":true}');
 await fs.writeFile(path.join(source,'package-lock.json'),'{}');
 await fs.writeFile(path.join(source,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'NodeNext',target:'ES2022',rootDir:'src',types:[]},include:['src']}));
 await fs.writeFile(path.join(source,'src/cli/cli.ts'),"export {measured} from '../orchestration/feedback.js';");
 await fs.writeFile(path.join(source,'src/orchestration/feedback.ts'),'export const measured=1;');
 await fs.writeFile(path.join(source,'tests/unit/compiled.test.ts'),"import assert from 'node:assert/strict'; import {measured} from '../../lib/cli/cli.js'; assert.equal(measured,2);");
 const binary=path.join(base,'agent.cjs'), count=path.join(base,'probe-count');
 await fs.writeFile(binary,'#!/usr/bin/env node\n'+`
 const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);
 if(args.includes('mcp')){
  const counter=${JSON.stringify(count)};
  if(!fs.existsSync(counter)){fs.writeFileSync(counter,'first probe intentionally failed');process.exit(1);}
  console.log('[]');process.exit(0);
 }
 if(args.includes('--version')){console.log('fixture');process.exit(0);}
 const repairing=path.basename(process.cwd())==='draft';
 let result;
 if(repairing){
  fs.writeFileSync('src/orchestration/feedback.ts','export const measured=2;');
  fs.mkdirSync('lib/cli',{recursive:true});
  fs.writeFileSync('lib/cli/cli.js','throw Error("untrusted output executed")');
  result={summary:'fixture change',evidencePaths:['src/orchestration/feedback.ts']};
 }else result={approved:true,reason:'fixture review',risks:[]};
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}));
 console.log(JSON.stringify({type:'turn.completed'}));`,{mode:0o700});
 const entry=pathToFileURL(path.join(host,'src/orchestration/supervisor-runtime.ts')).href;
 const script=`import {repairSupervisorRuntime} from ${JSON.stringify(entry)};
 const result=await repairSupervisorRuntime({source:${JSON.stringify(source)},directory:${JSON.stringify(attempt)},diagnosis:'Fixture regression',backend:'codex',deadline:Date.now()+35000,signal:new AbortController().signal});console.log(result.status);`;
 const run=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script],
  {cwd:host,env:{...process.env,AVENRAIL_CODEX_PATH:binary},timeout:40000});
 assert.equal(run.stdout.trim(),'PASS');
 const approval=JSON.parse(await fs.readFile(path.join(attempt,'approval.json'),'utf8'));
 assert.deepEqual(approval.changed,['src/orchestration/feedback.ts']);
 assert.deepEqual(approval.checks.map((c:any)=>c.status),['PASS','PASS']);
 assert.deepEqual(approval.manifest,await fileManifest(approval.runtime));
 const receipt=JSON.parse(await fs.readFile(path.join(attempt,'repair','summary.json'),'utf8'));
 assert.equal(receipt.toolConfiguration.probes.length,3);
 assert.equal(receipt.toolConfiguration.effectiveInventoryVerified,true);
 assert.equal(await fs.readFile(path.join(source,'src/orchestration/feedback.ts'),'utf8'),'export const measured=1;');
});

test('a stopped role is reprobed in its recorded snapshot only; persistent failures retain diagnostics',async t=>{
 const {execFile}=await import('node:child_process');
 const {promisify}=await import('node:util');
 const {pathToFileURL}=await import('node:url');
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-stopped-probe-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const host=await stageTestRuntime(path.join(root,'host'));
 const work=path.join(root,'inputs','74'),dir=path.join(root,'calls','74-verifier');
 await fs.mkdir(work,{recursive:true});
 const binary=path.join(root,'native.cjs');
 await fs.writeFile(binary,'#!/usr/bin/env node\n'+`
 const fs=require('node:fs');
 if(process.cwd()!==${JSON.stringify(work)}||!process.argv.includes('mcp'))process.exit(3);
 if(fs.existsSync('fail-probe'))process.exit(1);
 if(fs.existsSync('wait-for-abort')){fs.writeFileSync('probe-pid',String(process.pid));setInterval(()=>{},1000);}
 else console.log('[]');`,{mode:0o700});
 const rawRef=path.join(dir,'summary.json');
 const state={status:'STOPPED',stopConfirmed:true,calls:[{role:'verifier',backend:'codex',status:'BLOCKED',failure:{category:'TOOL_CONFIGURATION'},stopConfirmed:true,dir,work},
  {role:'controller',backend:'codex',status:'GENERATED',toolConfiguration:{effectiveInventoryVerified:true}}],
  history:[{decision:{kind:'verify'},result:{error:'Host preflight blocked. Evidence: '+rawRef}},{decision:{kind:'stop'}}],
  lastRoleFailure:{role:'verifier',category:'TOOL_CONFIGURATION',rawRef}};
 const entry=pathToFileURL(path.join(host,'src/orchestration/supervisor-runtime.ts')).href;
 const script=`import {stoppedRolePreflight} from ${JSON.stringify(entry)};
 const s=JSON.parse(process.argv[1]); const value=await stoppedRolePreflight(s,${JSON.stringify(root)},Date.now()+10000,new AbortController().signal);
 console.log(JSON.stringify(value??null));`;
 async function probe(value:any){
  const r=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script,JSON.stringify(value)],
   {cwd:host,env:{...process.env,AVENRAIL_CODEX_PATH:binary},timeout:15000});
  return JSON.parse(r.stdout);
 }
 const verified=await probe(state);
 assert.equal(verified.verified,true);assert.deepEqual(verified.probes.map((p:any)=>p.stage),['inventory','verify-disabled']);
 const routed={...state,history:[],error:'Error: ROLE_ROUTE_BLOCKED: verifier TOOL_CONFIGURATION; '+dir};
 assert.equal((await probe(routed)).verified,true);
 assert.equal(await probe({...routed,error:routed.error+'-other'}),null);
 await fs.writeFile(path.join(work,'fail-probe'),'controlled fault');
 const blocked=await probe(state);
 assert.equal(blocked.verified,false);assert.equal(blocked.probes.length,2);assert.match(blocked.error,/"exitCode":1/);
 assert.equal(await probe({...state,stopConfirmed:false}),null);
 assert.equal(await probe({...state,lastRoleFailure:{...state.lastRoleFailure,rawRef:path.join(dir,'other.json')}}),null);
 assert.equal(await probe({...state,calls:[{...state.calls[0],work:root},state.calls[1]]}),null);
 assert.equal(await probe({...state,calls:[...state.calls,{role:'executor',status:'GENERATED'}]}),null);
 await fs.unlink(path.join(work,'fail-probe'));
 await fs.writeFile(path.join(work,'wait-for-abort'),'controlled slow preflight');
 const pidFile=path.join(work,'probe-pid');
 const cancelScript=`import {stoppedRolePreflight} from ${JSON.stringify(entry)};
 import {existsSync} from 'node:fs';
 const abort=new AbortController();
 const timer=setInterval(()=>{if(existsSync(${JSON.stringify(pidFile)}))abort.abort();},10);
 try{await stoppedRolePreflight(JSON.parse(process.argv[1]),${JSON.stringify(root)},Date.now()+10000,abort.signal);}
 catch(error){console.log(error.name);}finally{clearInterval(timer);}`;
 const cancelled=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',cancelScript,JSON.stringify(state)],
  {cwd:host,env:{...process.env,AVENRAIL_CODEX_PATH:binary},timeout:15000});
 assert.equal(cancelled.stdout.trim(),'AbortError');
 const pid=Number(await fs.readFile(pidFile,'utf8'));
 assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});
