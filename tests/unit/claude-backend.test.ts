import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {openToolBroker,type BrokerRunner} from '../../src/backends/tool-broker.js';
import {executeClaude,claudeArguments,supportedClaudeVersion} from '../../src/backends/claude.js';
import {monitorOwned} from '../../src/runtime/process.js';

async function withBroker(fn:(b:any,rpc:any,count:()=>number)=>Promise<void>){
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-broker-'));let count=0;
 const signal=new AbortController();
 const b=await openToolBroker({work,deadline:Date.now()+15000,signal:signal.signal,logFile:path.join(work,'tools.jsonl'),createRunner:(signal,onStop)=>async request=>{
  count++;onStop(false);await new Promise(r=>setTimeout(r,80));onStop(true);
  return {argv:request.argv,exit:{code:0},stdout:'fixture',stderr:'',timedOut:false};
 }});
 const rpc=async(id:number,method:string,params:any={},headers:any={})=>{
  const response=await fetch(b.config.url,{method:'POST',headers:{...b.config.headers,'Content-Type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  return {status:response.status,json:await response.text().then(t=>t?JSON.parse(t):null)};
 };
 try{await fn(b,rpc,()=>count);}finally{await b.close();await fs.rm(work,{recursive:true,force:true});}
}
const command={name:'run',arguments:{argv:['fixture'],cwd:'.',timeoutMs:1000}};
test('broker authenticates before parsing and rejects cross-origin requests',()=>withBroker(async(b,rpc,count)=>{
 assert.equal((await rpc(1,'initialize',{}, {Authorization:'bad'})).status,401);
 assert.equal((await rpc(1,'initialize',{}, {Origin:'https://evil.invalid'})).status,403);
 assert.equal((await rpc(1,'tools/list')).json.error.code,-32002);assert.equal(count(),0);
 assert.equal((await rpc(2,'initialize',{protocolVersion:'2025-03-26'})).json.result.protocolVersion,'2025-03-26');
 assert.equal((await fetch(b.config.url,{headers:b.config.headers})).status,405);
}));
test('broker only exposes its restricted run tool; rejects tool/env/cwd escalation',()=>withBroker(async(b,rpc,count)=>{
 await rpc(1,'initialize');assert.deepEqual((await rpc(2,'tools/list')).json.result.tools.map((t:any)=>t.name),['run']);
 assert.ok((await rpc(3,'tools/call',{name:'shell'})).json.error);
 for(const [id,args] of [[4,{...command.arguments,cwd:'../'}],[5,{...command.arguments,cwd:'/tmp'}],[6,{...command.arguments,env:{SECRET:'x'}}],[7,{...command.arguments,network:'all'}],[8,{...command.arguments,timeoutMs:0}]] as const){
  assert.equal((await rpc(id,'tools/call',{name:'run',arguments:args})).json.result.isError,true);
 }
 assert.equal(count(),0);
}));
test('duplicate MCP request ID does not execute twice; parallel writers are refused',()=>withBroker(async(b,rpc,count)=>{
 await rpc(1,'initialize');const first=rpc(2,'tools/call',command);await new Promise(r=>setTimeout(r,20));
 const duplicate=rpc(2,'tools/call',command);
 assert.ok((await rpc(3,'tools/call',command)).json.result.isError);
 const [a,z]=await Promise.all([first,duplicate]);assert.deepEqual(a.json,z.json);assert.equal(count(),1);
 assert.ok((await rpc(2,'tools/call',{...command,arguments:{...command.arguments,argv:['changed']}})).json.error);
 const closed=await b.close();assert.equal(closed.confirmed,true);assert.equal(closed.toolCalls,1);assert.equal(closed.cancelled,false);
}));
test('broker refuses false stdout ownership and reports unconfirmed stop',async()=>{
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-broker-stop-'));
 const b=await openToolBroker({work,deadline:Date.now()+15000,signal:new AbortController().signal,logFile:path.join(work,'log'),createRunner:(_signal,onStop)=>async()=>{onStop(false);return {exit:{code:0},stdout:'{"stopConfirmed":true}'};}});
 const rpc=async(id:number,method:string,params:any={})=>(await fetch(b.config.url,{method:'POST',headers:{...b.config.headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})})).json();
 try{await rpc(1,'initialize');assert.equal((await rpc(2,'tools/call',command)).result.isError,true);assert.equal((await b.close()).confirmed,false);}
 finally{await b.close();await fs.rm(work,{recursive:true,force:true});}
});

// Real child processes and HTTP protocol; this runner has NO native sandbox and is TEST-ONLY.
const fixtureRunner:BrokerRunner=(signal,onStop)=>async request=>{
 assert.equal(request.argv[0],process.execPath);assert.equal(request.argv[1],'-e');
 const child=spawn(request.argv[0],request.argv.slice(1),{cwd:request.cwd,detached:true,stdio:['ignore','pipe','pipe']});
 const owned=monitorOwned(child);onStop(false);let stdout='',stderr='',timedOut=false;
 child.stdout!.on('data',b=>stdout+=b);child.stderr!.on('data',b=>stderr+=b);
 const stop=()=>{void owned.stop();};signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
 const timer=setTimeout(()=>{timedOut=true;stop();},request.timeoutMs);
 try{await owned.close;const result=await owned.stop();onStop(result.confirmed);return {...result,stdout,stderr,timedOut};}
 finally{clearTimeout(timer);signal.removeEventListener('abort',stop);}
};
test('a preflight failure cannot consume an earlier Claude transcript or broker file',async t=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-claude-stale-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.writeFile(path.join(dir,'stdout.jsonl'),JSON.stringify({type:'result',session_id:'old-session',
  subtype:'success',is_error:false,result:'previous response',total_cost_usd:3})+'\n');
 await fs.writeFile(path.join(dir,'stderr.log'),'401 Unauthorized');
 const config=path.join(dir,'mcp-private.json');await fs.writeFile(config,'previous invocation');
 const result=await executeClaude({dir,work:dir,prompt:'fixture',scoped:true,sandbox:'read-only',
  deadline:Date.now()+5000,signal:new AbortController().signal},{executable:path.join(dir,'missing-cli')});
 assert.equal(result.status,'BLOCKED');assert.notEqual(result.threadId,'old-session');
 assert.notEqual(result.reportedCostUsd,3);assert.notEqual(result.outputMessage,'previous response');
 assert.notEqual((result.failure as {category:string}).category,'AUTH');
 assert.equal(await fs.readFile(config,'utf8'),'previous invocation');
});
async function adapterCase(name:string,extra:any={}){
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-claude-'));const work=path.join(root,'work'),dir=path.join(root,'call');await fs.mkdir(work);
 const signal=new AbortController();let timer:NodeJS.Timeout|undefined;
 if(name==='cancel')timer=setTimeout(()=>signal.abort(),700);
 if(extra.schema){await fs.writeFile(path.join(root,'schema.json'),JSON.stringify({type:'object',properties:{ok:{type:'boolean'}},required:['ok']}));extra.schema=path.join(root,'schema.json');}
 const fixture=fileURLToPath(new URL('../fixtures/claude-cli.mjs',import.meta.url));
 // Pin the test CLI to the runner's Node, not whichever node happens to be on PATH.
 // This wrapper is test-only; production has no environment-variable bypass.
 const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
 const executable=path.join(root,'fixture-cli');
 await fs.writeFile(executable,'#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(fixture)+' "$@"\n',{mode:0o700});
 try{
  const result=await executeClaude({work,dir,prompt:name==='cancel'?'FIXTURE_CANCEL':name==='malformed'?'FIXTURE_MALFORMED':name==='session-mismatch'?'FIXTURE_SESSION_MISMATCH':'fixture',scoped:true,sandbox:'workspace-write',deadline:Date.now()+8000,signal:signal.signal,...extra},{executable,createRunner:fixtureRunner});
  const exists=await fs.stat(path.join(work,'artifact.txt')).then(()=>true,()=>false);
  assert.equal(await fs.stat(path.join(dir,'mcp-private.json')).then(()=>true,()=>false),false);
  if(result.pid)assert.throws(()=>process.kill(result.pid,0));
  return {result,exists};
 }finally{if(timer)clearTimeout(timer);await fs.rm(root,{recursive:true,force:true});}
}
test('Claude CLI adapter performs actual HTTP tool call and child-process cleanup (protocol fixture)',async()=>{
 const {result,exists}=await adapterCase('happy');assert.equal(result.status,'GENERATED');assert.equal(result.stopConfirmed,true);assert.equal(exists,true);
 assert.equal(result.outputMessage,'fixture completed');assert.equal(result.tools.toolCalls,1);assert.equal(result.tools.cancelled,false);
});
test('Claude structured result and same-backend session resume are normalized',async()=>{
 const {result}=await adapterCase('structured',{schema:true,threadId:'known-fixture-session'});
 assert.equal(result.status,'GENERATED');assert.equal(result.outputMessage,'{"ok":true}');assert.equal(result.threadId,'known-fixture-session');
});
test('Claude malformed output cannot yield generation success',async()=>{
 const {result,exists}=await adapterCase('malformed');assert.equal(result.status,'BLOCKED');assert.equal(result.stopConfirmed,true);assert.equal(exists,false);
});
test('Claude wrong resumed session is rejected',async()=>{
 const {result}=await adapterCase('session-mismatch',{threadId:'expected-session'});assert.equal(result.status,'BLOCKED');assert.ok(result.nativeDiagnostics.includes('SESSION_MISMATCH'));
});
test('Claude cancellation closes model process and active tool process',async()=>{
 const {result}=await adapterCase('cancel');assert.equal(result.status,'CANCELLED');assert.equal(result.stopConfirmed,true);assert.equal(result.tools.confirmed,true);
});
test('missing CLI and unscoped requests fail closed without running a fallback',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-missing-'));
 try{
 const r=await executeClaude({work:root,dir:path.join(root,'call'),prompt:'x',scoped:true,sandbox:'workspace-write',deadline:Date.now()+5000,signal:new AbortController().signal},{executable:'/does-not-exist'});
 assert.equal(r.status,'BLOCKED');assert.equal(r.stopConfirmed,true);assert.equal(r.pid,undefined);
 const unscoped=await executeClaude({work:root,dir:path.join(root,'no-scope'),prompt:'x',deadline:Date.now()+5000,signal:new AbortController().signal});
 assert.equal(unscoped.status,'BLOCKED');assert.equal(unscoped.pid,undefined);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('Claude flag construction has no host tool or permission bypass path',()=>{
 const args=claudeArguments({configFile:'config',settingsFile:'settings',model:'sonnet'});
 assert.equal(args[args.indexOf('--model')+1],'sonnet');
 assert.equal(args[args.indexOf('--tools')+1],'');assert.equal(args[args.indexOf('--permission-mode')+1],'dontAsk');
 assert.ok(args.includes('--restricted'));assert.ok(args.includes('--strict-mcp-config'));
 assert.equal(args.some(a=>/dangerously|bypassPermissions/.test(a)),false);
});


test('recognized stable Claude versions enforce the restricted-mode floor numerically',()=>{
 for(const version of ['2.1.248','2.1.248 (Claude Code)','2.1.300','2.2.0','3.0.0'])assert.equal(supportedClaudeVersion(version),true,version);
 for(const version of ['2.1.247','2.1.99','2.0.999','1.9.999','garbage','2.1.248-beta.1','2.1.248-extra','02.1.248','2.1.248\n3.0.0'])assert.equal(supportedClaudeVersion(version),false,version);
});
test('old, unknown, missing safety flag and failed preflight never start model or tools',async()=>{
 for(const scenario of ['old','unknown','restricted','strict-mcp','timeout','failed-version']){
  const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-probe-'));
  try{
   const executable=path.join(root,'cli.mjs'),marker=path.join(root,'model-started');
   await fs.writeFile(executable,`#!/usr/bin/env node
import fs from 'node:fs';
const args=process.argv.slice(2);
if(args.includes('--version')){console.log(${JSON.stringify(scenario==='old'?'2.1.247':scenario==='unknown'?'custom 2.1.248':'2.1.248 (Claude Code)')});process.exit(${scenario==='failed-version'?1:0});}
if(args.includes('--help')){
 ${scenario==='timeout'?'setTimeout(()=>{},30000);':scenario==='restricted'||scenario==='strict-mcp'?`if(args.includes('${scenario==='restricted'?'--restricted':'--strict-mcp-config'}'))process.exit(1);`:'process.exit(1);'}
}else{fs.writeFileSync(${JSON.stringify(marker)},'unexpected model start');process.exit(1);}
`,{mode:0o755});
   let calls=0;
   const result=await executeClaude({work:root,dir:path.join(root,'call'),prompt:'never sent',scoped:true,sandbox:'workspace-write',deadline:Date.now()+(scenario==='timeout'?700:5000),signal:new AbortController().signal},{executable,createRunner:()=>async()=>{calls++;throw Error('must not run');}});
   assert.ok(['BLOCKED','DEADLINE'].includes(result.status));assert.equal(result.pid,undefined);assert.equal(calls,0);assert.equal(result.stopConfirmed,true);
   assert.equal(await fs.stat(marker).then(()=>true,()=>false),false);
   assert.equal(await fs.stat(path.join(root,'call','mcp-private.json')).then(()=>true,()=>false),false);
  }finally{await fs.rm(root,{recursive:true,force:true});}
 }
});
