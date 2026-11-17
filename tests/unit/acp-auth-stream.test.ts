import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadAcpConfig,readAcpApiKey,type AcpConfig} from '../../src/backends/acp-config.js';
import {executeAcp} from '../../src/backends/acp.js';
import {SupervisorProgress} from '../../src/orchestration/supervisor-progress.js';

const fixture=fileURLToPath(new URL('../fixtures/acp-agent.mjs',import.meta.url));
const passthrough={id:'TEST-ONLY',launch:(input:any)=>({executable:input.argv[0],argv:input.argv.slice(1)})};
const token='fixture-operator-credential';
async function prepare(provider:'codex'|'claude',mode:string){
 const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-auth-')));
 const work=path.join(root,'work'),dir=path.join(root,'calls','1-executor'),secretFile=path.join(root,'private-key');
 await fs.mkdir(work);await fs.writeFile(secretFile,token,{mode:0o600});
 const config:AcpConfig={provider,argv:[process.execPath,fixture,mode],readRoots:[path.dirname(fixture)],network:'model',adapterVersion:'fixture-v1',auth:{kind:'api-key-file',file:secretFile}};
 const options={work,dir,prompt:'fixture',scoped:true as const,sandbox:'workspace-write' as const,deadline:Date.now()+7000,signal:new AbortController().signal};
 return {root,work,dir,secretFile,config,options};
}
test('operator ACP key file enforces private ownership, symlink denial, work separation and rotation identity',async()=>{
 const p=await prepare('codex','auth-codex');
 try{
  const file=path.join(p.root,'config.json');await fs.writeFile(file,JSON.stringify(p.config));
  const one=await loadAcpConfig(file,'codex');
  assert.equal(await readAcpApiKey(p.config.auth!,p.work),token);
  await assert.rejects(readAcpApiKey(p.config.auth!,p.work,p.root),/outside/);
  assert.ok(one.identity.startsWith('acp-v1:'));
  await fs.writeFile(p.secretFile,token+'-rotated');
  const two=await loadAcpConfig(file,'codex');
  assert.notEqual(one.identity,two.identity,'credential rotation invalidates previous verification identity');
  await fs.chmod(p.secretFile,0o644);
  await assert.rejects(readAcpApiKey(p.config.auth!,p.work),/private/);
  await fs.chmod(p.secretFile,0o600);
  const link=path.join(p.root,'alias');await fs.symlink(p.secretFile,link);
  await assert.rejects(readAcpApiKey({kind:'api-key-file',file:link},p.work));
  const inside=path.join(p.work,'secret');await fs.writeFile(inside,token,{mode:0o600});
  await assert.rejects(readAcpApiKey({kind:'api-key-file',file:inside},p.work),/outside/);
  await fs.writeFile(file,JSON.stringify({...p.config,network:'none'}));
  await assert.rejects(loadAcpConfig(file,'codex'),/Invalid ACP config/);
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});
test('Codex ACP requires explicit advertised api-key auth; key never appears in command arguments or durable summary',async()=>{
 const p=await prepare('codex','auth-codex');
 try{
  const result=await executeAcp(p.options,p.config,{isolation:passthrough});
  assert.equal(result.status,'GENERATED',result.error);
  assert.equal(result.stopConfirmed,true);
  assert.equal(result.authentication,'operator-api-key-file');
  assert.equal(result.threadId,undefined);
  const records=await Promise.all(['summary.json','acp-events.json','acp-events.jsonl'].map(n=>fs.readFile(path.join(p.dir,n),'utf8')));
  for(const record of records)assert.equal(record.includes(token),false,'credential must not be persisted');
  assert.equal(JSON.stringify(result.processEvidence).includes(token),false,'credential must not be passed as argv');
  const noKey=await executeAcp({...p.options,dir:path.join(p.root,'without-key')},{...p.config,auth:undefined},{isolation:passthrough});
  assert.equal(noKey.status,'BLOCKED');
  assert.equal(noKey.failure?.category,'AUTH');
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});
test('Claude ACP accepts provider-scoped environment API key without an unauthorized authenticate RPC',async()=>{
 const p=await prepare('claude','auth-claude');
 try{
  const result=await executeAcp(p.options,p.config,{isolation:passthrough});
  assert.equal(result.status,'GENERATED',result.error);
  assert.equal(result.stopConfirmed,true);
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});
test('ACP progress is appended before end_turn and a completed tool update advances supervisor progress',async()=>{
 const p=await prepare('codex','auth-stream');
 try{
  let completed=false;
  const running=executeAcp(p.options,p.config,{isolation:passthrough}).then(result=>{completed=true;return result;});
  const eventFile=path.join(p.dir,'acp-events.jsonl');
  let observed='';
  for(let i=0;i<120;i++){
   observed=await fs.readFile(eventFile,'utf8').catch(()=>'');
   if(observed.includes('early update'))break;
   await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.match(observed,/early update/,'first update must be readable while adapter runs');
  assert.equal(completed,false,'progress should be visible before the role finishes');
  const result=await running;
  assert.equal(result.status,'GENERATED',result.error);
  assert.equal(result.eventCount,2);
  const events=(await fs.readFile(eventFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.map(e=>e.seq),[1,2]);
  assert.equal(events[1].update.status,'completed');
  const progress=new SupervisorProgress();
  progress.activeCall('1-executor');
  for(const event of events)progress.event(event);
  assert.equal(progress.snapshot(10000).lastProgressKind,'acp-tool-complete');
  assert.equal((await fs.readFile(eventFile,'utf8')).includes(token),false);
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});

test('explicit ACP sandboxed-once policy approves only one-time tool permission; deny remains default',async()=>{
 const p=await prepare('codex','permission-safe');
 try{
  const safe:AcpConfig={...p.config,auth:undefined,network:'none',permissionPolicy:'sandboxed-once'};
  const approved=await executeAcp(p.options,safe,{isolation:passthrough});
  assert.equal(approved.status,'GENERATED',approved.error);
  assert.equal(approved.approvedPermissions,1);
  assert.equal(await fs.readFile(path.join(p.work,'artifact.txt'),'utf8'),'permission approved');
  const denied=await executeAcp({...p.options,dir:path.join(p.root,'denied')},{...safe,permissionPolicy:'deny'},{isolation:passthrough});
  assert.equal(denied.status,'BLOCKED');
  assert.equal(denied.approvedPermissions,0);
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});

test('ACP adapter uses dedicated work-scoped TMPDIR disjoint from CODEX_HOME for Linux helper aliases',async()=>{
 const p=await prepare('codex','auth-codex');
 try{
  const {startCommand}=await import('../../src/runtime/command-runner.js');
  let checked=false;
  const wrapped:typeof startCommand=(context,request,transport)=>{
   assert.ok(context.adapterTempDir);
   const home=String(context.taskEnvironment?.CODEX_HOME);
   assert.ok(path.relative(p.work,context.adapterTempDir).startsWith('.acp-runtime-'));
   assert.equal(home.startsWith(context.adapterTempDir+path.sep),false);
   assert.ok(path.relative(p.work,home).startsWith('.acp-runtime-'));
   checked=true;
   return startCommand(context,request,transport);
  };
  const result=await executeAcp(p.options,p.config,{start:wrapped,isolation:passthrough});
  assert.equal(result.status,'GENERATED',result.error);
  assert.equal(checked,true);
  const temp=path.join(p.work,'actual-tmp');await fs.mkdir(temp);
  const proc=startCommand({work:p.work,adapterTempDir:temp,signal:new AbortController().signal,
    deadline:()=>Date.now()+10000,onStop:()=>{},isolation:passthrough},
    {argv:[process.execPath,'-p','process.env.TMPDIR'],cwd:p.work,timeoutMs:5000});
  await proc.owned.close;const evidence=await proc.finish();
  assert.equal(evidence.stdout.trim(),await fs.realpath(temp));
  await assert.rejects(async()=>startCommand({work:p.work,adapterTempDir:p.root,signal:new AbortController().signal,
    deadline:()=>Date.now()+10000,onStop:()=>{},isolation:passthrough},
    {argv:[process.execPath,'--version'],cwd:p.work,timeoutMs:5000}),/escaped authorized work root/);
 }finally{await fs.rm(p.root,{recursive:true,force:true});}
});
