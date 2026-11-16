import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {AcpPeer} from '../../src/backends/acp-protocol.js';
import {loadAcpConfig,selectTransportState,usesAcp} from '../../src/backends/acp-config.js';
import {executeAcp,acpIsolation} from '../../src/backends/acp.js';
import type {AcpConfig} from '../../src/backends/acp-config.js';
const fixture=fileURLToPath(new URL('../fixtures/acp-agent.mjs',import.meta.url));
const config=(mode='happy'):AcpConfig=>({provider:'codex',argv:[process.execPath,fixture,mode],adapterVersion:'fixture-1',readRoots:[path.dirname(fixture)],network:'none'});
// TEST ONLY. Process/JSON-RPC tests do not claim OS sandbox coverage.
const passthrough={id:'TEST-ONLY',launch:(i:any)=>({executable:i.argv[0],argv:i.argv.slice(1)})};
async function run(mode:string,extra:any={}){
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-'))),work=path.join(root,'work'),dir=path.join(root,'call');await fs.mkdir(work);
 const controller=new AbortController();let timer:NodeJS.Timeout|undefined;if(mode==='cancel')timer=setTimeout(()=>controller.abort(),400);
 try{
  const result=await executeAcp({work,dir,prompt:'fixture',scoped:true,sandbox:'workspace-write',deadline:Date.now()+5000,signal:controller.signal,...extra},config(mode==='cancel'?'hang':mode),{isolation:passthrough});
  if(result.pid)assert.throws(()=>process.kill(result.pid,0));
  if(mode==='child'){const before=await fs.readFile(path.join(work,'child-writes'),'utf8').catch(()=> '');await new Promise(r=>setTimeout(r,150));assert.equal(await fs.readFile(path.join(work,'child-writes'),'utf8').catch(()=>''),before);}
  return result;
 }finally{if(timer)clearTimeout(timer);await fs.rm(root,{recursive:true,force:true});}
}
test('ACP subprocess end_turn is GENERATED only after adapter and descendants stop',async()=>{
 for(const mode of ['happy','child']){const r=await run(mode);assert.equal(r.status,'GENERATED',r.error);assert.equal(r.stopConfirmed,true);assert.equal(r.threadId,undefined);assert.equal(r.outputMessage,'fixture completed');}
});
test('ACP failures cannot silently fall back or sign success',async()=>{
 for(const mode of ['version','malformed','truncated','wrong-session','unknown','permission']){const r=await run(mode);assert.equal(r.status,'BLOCKED',mode+': '+r.error);assert.equal(r.stopConfirmed,true);}
});
test('ACP cancellation and deadline clean up a hanging agent',async()=>{
 assert.equal((await run('cancel')).status,'CANCELLED');assert.equal((await run('hang',{deadline:Date.now()+350})).status,'DEADLINE');
});
test('ACP schema, resumed session, unscoped and explicit model requests fail before spawn',async()=>{
 for(const extra of [{schema:'x'},{threadId:'native-session'},{scoped:false},{model:'gpt-5'}]){const r=await run('happy',extra);assert.equal(r.status,'BLOCKED');assert.equal(r.pid,undefined);}
});
test('transport identity switches invalidate verification and sessions only after stop',()=>{
 const s:any={stopConfirmed:true,executorSession:{backend:'codex',id:'native'},executorThread:'old'};let count=0;
 selectTransportState(s,'acp-v1:one',true,()=>count++);assert.equal(count,1);assert.equal(s.executorSession,undefined);assert.equal(s.executorThread,undefined);
 selectTransportState(s,'acp-v1:two',true,()=>count++);assert.equal(count,2);
 assert.throws(()=>selectTransportState({...s,stopConfirmed:false},'native',true,()=>{}));
 for(const role of ['controller','verifier','coverage','review'])assert.equal(usesAcp(role,'acp'),false);assert.equal(usesAcp('executor','acp'),true);
});
test('bounded peer rejects unknown response IDs and oversized output',async()=>{
 const p=new AcpPeer(()=>{},20);assert.throws(()=>p.receive(Buffer.from('x'.repeat(21))));
 const q=new AcpPeer(()=>{});assert.throws(()=>q.receive(Buffer.from('{"jsonrpc":"2.0","id":99,"result":{}}\n')));
});
test('ACP uses outer sandbox and fixed model domains, never unrestricted network',()=>{
 const i={cwd:'/tmp',work:'/tmp',argv:['/bin/true'],writeRoots:['/tmp']};
 const none=acpIsolation(config()).launch(i);assert.ok(none.argv.includes('permissions.avenrail-command.network.enabled=false'));
 const model=acpIsolation({...config(),network:'model'}).launch(i);assert.ok(model.argv.includes('permissions.avenrail-command.network.allow_local_binding=false'));assert.ok(model.argv.some(s=>s.includes('api.openai.com')));assert.equal(model.argv.some(s=>s.includes('"*"')),false);
});
test('ACP config requires explicit provider and pinned adapter identity',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-config-'));try{const file=path.join(root,'config.json');await fs.writeFile(file,JSON.stringify(config()));const a=await loadAcpConfig(file,'codex');assert.ok(a.identity.startsWith('acp-v1:'));await assert.rejects(loadAcpConfig(file,'claude'));await fs.writeFile(file,JSON.stringify({...config(),argv:['relative']}));await assert.rejects(loadAcpConfig(file,'codex'));}finally{await fs.rm(root,{recursive:true,force:true});}
});

test('ACP independent deadline returns STOP_UNCONFIRMED even when process close never arrives',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-stuck-'));
 try{
  const {Writable}=await import('node:stream');let finished=false;
  const start:any=(context:any,_request:any,transport:any)=>{
   context.onStop(false);transport.connect(new Writable({write(_chunk,_encoding,callback){callback();}}));
   return {owned:{close:new Promise(()=>{})},finish:async()=>{finished=true;return {confirmed:false};}};
  };
  const r=await executeAcp({work:root,dir:path.join(root,'call'),prompt:'x',scoped:true,sandbox:'workspace-write',deadline:Date.now()+50,signal:new AbortController().signal},config(),{start});
  assert.equal(r.status,'STOP_UNCONFIRMED');assert.equal(finished,true);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('CLI forwards ACP transport and config for run/resume and rejects invalid transport',async()=>{
 const {spawnSync}=await import('node:child_process');const cli=fileURLToPath(new URL('../fixtures/role-cli.mjs',import.meta.url));
 const run=(args:string[])=>{const p=spawnSync(process.execPath,['--no-warnings','--experimental-vm-modules',cli,...args],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);return JSON.parse(p.stdout);};
 for(const args of [['run','--prompt','task'],['resume','fixture-run']]){
  const r=run([...args,'--executor-transport','acp','--acp-config','/absolute/acp.json']);assert.equal(r.captures[0].executorTransport,'acp');assert.equal(r.captures[0].acpConfig,'/absolute/acp.json');
 }
 const bad=run(['run','--prompt','task','--executor-transport','bad']);assert.equal(bad.exitCode,4);assert.deepEqual(bad.captures,[]);
});
test('automatic runtime repair cannot rewrite ACP safety enforcement',async()=>{
 const {runtimeRepairChanges}=await import('../../src/orchestration/supervisor-policy.js');
 for(const file of ['src/backends/acp.ts','src/backends/acp-config.ts','src/backends/acp-protocol.ts'])assert.throws(()=>runtimeRepairChanges({[file]:'before'},{[file]:'after'}),/protected file/);
});

test('optional Claude auth status notification cannot complete or authorize a request',()=>{
 const peer=new AcpPeer(()=>{});for(const method of ['_auth/status_update','auth/status_update'])peer.receive(Buffer.from(JSON.stringify({jsonrpc:'2.0',method,params:{authenticated:true}})+'\n'));
 assert.equal(peer.output,'');assert.equal(peer.permissionDenied,false);assert.equal(peer.error,undefined);
});

test('real command runner does not hang on stderr held by an escaped fixture descendant',async()=>{
 const {startCommand}=await import('../../src/runtime/command-runner.js');
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-held-pipe-')));let escaped:number|undefined;let stopped=true;
 try{
  const marker=path.join(root,'escaped.pid');
  const script=`const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:['ignore','ignore',2]});require('fs').writeFileSync(${JSON.stringify(marker)},String(c.pid));c.unref();process.exit(0);`;
  const proc=startCommand({work:root,deadline:()=>Date.now()+20000,signal:new AbortController().signal,onStop:v=>stopped=v,isolation:passthrough,logDir:path.join(root,'logs')},{argv:[process.execPath,'-e',script],cwd:root,timeoutMs:20000});
  for(let i=0;i<100;i++){const raw=await fs.readFile(marker,'utf8').catch(()=>null);if(raw){escaped=Number(raw);break;}await new Promise(r=>setTimeout(r,20));}
  assert.ok(escaped);const start=Date.now();
  await assert.rejects(proc.finish(),/STOP_UNCONFIRMED/);
  assert.equal(stopped,false);assert.ok(Date.now()-start<11000,'bounded cleanup must not await a never-ending log stream');
 }finally{if(escaped)try{process.kill(-escaped,'SIGKILL');}catch{}await fs.rm(root,{recursive:true,force:true});}
});

test('session/new response and ready-state update in one chunk establish session synchronously',async()=>{
 const lines:string[]=[];const peer=new AcpPeer(line=>lines.push(line));const created=peer.request('session/new',{cwd:'/tmp',mcpServers:[]});
 peer.receive(Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,result:{sessionId:'s'}})+'\n'+JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'available_commands_update',availableCommands:[]}}})+'\n'));
 assert.equal((await created).sessionId,'s');assert.equal(peer.events.length,1);assert.equal(peer.output,'');
 assert.throws(()=>peer.receive(Buffer.from(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'premature'}}}})+'\n')),/before prompt/);
});

test('observed nonzero process exit evidence after end_turn cannot sign generation',async()=>{
 const {Writable}=await import('node:stream');const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-exit-'));
 try{
  const start:any=(context:any,_request:any,transport:any)=>{
   context.onStop(false);transport.connect(new Writable({write(chunk,_encoding,done){
    const m=JSON.parse(String(chunk));const result=m.method==='initialize'?{protocolVersion:1}:m.method==='session/new'?{sessionId:'s'}:{stopReason:'end_turn'};
    transport.stdout(Buffer.from(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\n'));done();
   }}));
   return {owned:{close:new Promise(()=>{})},finish:async()=>({confirmed:true,exit:{code:2,signal:null}})};
  };
  const r=await executeAcp({work:root,dir:path.join(root,'call'),prompt:'x',scoped:true,sandbox:'workspace-write',deadline:Date.now()+1000,signal:new AbortController().signal},config(),{start});
  assert.equal(r.status,'BLOCKED');assert.match(r.error,/process failed/);assert.equal(r.stopConfirmed,true);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
