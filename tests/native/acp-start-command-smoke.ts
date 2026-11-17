/** Reproduce the Avenrail startCommand stdio path without the ACP peer state machine. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {startCommand} from '../../src/runtime/command-runner.js';
import {inProcessScope} from '../../src/runtime/process-scope.js';
import {acquireLease} from '../../src/workspace/workspace.js';
import {acpIsolation} from '../../src/backends/acp.js';
import {browserCacheRoot} from '../../src/verification/browser.js';

const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-start-command-')));
const work=path.join(root,'work'),call=path.join(root,'call'),runtime=path.join(work,'.acp-runtime-fixture');
const codexHome=path.join(runtime,'codex'),claudeHome=path.join(runtime,'claude'),temp=path.join(runtime,'tmp');
await Promise.all([work,call,codexHome,claudeHome,temp].map(p=>fs.mkdir(p,{recursive:true})));
const fixture=fileURLToPath(new URL('../fixtures/acp-agent.mjs',import.meta.url));
const config={provider:'codex' as const,argv:[process.execPath,fixture,'sandbox'],readRoots:[path.dirname(fixture)],network:'none' as const,adapterVersion:'fixture-1'};
const signal=new AbortController();
let output='',stderr='',writeReturn:boolean|undefined,writeCallback:string|undefined,received=false,finishError:string|undefined,evidence:any;
let resolveResponse:(value:string)=>void=()=>{};
const response=new Promise<string>(resolve=>{resolveResponse=resolve;});
const line=JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1}})+'\n';
const launch=acpIsolation(config).launch({cwd:work,work,argv:config.argv,network:'none',readRoots:config.readRoots,writeRoots:[work],denyRoots:[call]});
const directEnv={CODEX_HOME:codexHome,CLAUDE_CONFIG_DIR:claudeHome,HOME:work,TMPDIR:temp,PATH:process.env.PATH,LANG:'en_US.UTF-8',PLAYWRIGHT_BROWSERS_PATH:browserCacheRoot()};
async function directSpawn(detached:boolean){
 let output='',stderr='',got=false,writeCallback:string|undefined,resolve:(v:string)=>void=()=>{};
 const response=new Promise<string>(r=>{resolve=r;});
 const child=spawn(launch.executable,launch.argv,{cwd:work,env:directEnv,shell:false,detached,stdio:['pipe','pipe','pipe']});
 child.stdout.on('data',b=>{output+=b.toString();for(const line of output.split('\n')){try{const m=JSON.parse(line);if(m.id===1&&m.result?.protocolVersion===1){got=true;resolve(line);}}catch{}}});
 child.stderr.on('data',b=>{stderr+=b.toString();});
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1}})+'\n',e=>{writeCallback=e?String(e):'OK';});
 const result=await Promise.race([response,new Promise<string>(r=>setTimeout(()=>r('TIMEOUT'),5000))]);
 const fixtureState=await fs.readFile(path.join(work,'fixture-protocol-received.log'),'utf8').catch(()=>null);
 const parentFd=child.stdin?await fs.readlink('/proc/self/fd/'+(child.stdin as any)._handle.fd).catch(()=>null):null;
 const codexFd=child.pid?await fs.readlink('/proc/'+child.pid+'/fd/0').catch(()=>null):null;
 try{if(detached&&child.pid)process.kill(-child.pid,'SIGTERM');else child.kill('SIGTERM');}catch{}
 await Promise.race([new Promise<void>(r=>child.once('close',()=>r())),new Promise<void>(r=>setTimeout(r,1500))]);
 return {detached,result,got,writeCallback,parentFd,codexFd,fixtureState,stdout:output.slice(-2000),stderr:stderr.slice(-2000)};
}
const directNonDetached=await directSpawn(false);
console.log(JSON.stringify({directSpawn:directNonDetached},null,2));
const directDetached=await directSpawn(true);
console.log(JSON.stringify({directSpawn:directDetached},null,2));
const lease=await acquireLease(path.join(root,'state'),'acp-start-command-smoke');
try{
 await inProcessScope(lease.scope,async()=>{
 // First isolate the Python process guardian from Codex/Bubblewrap.
 let echo='';
 const passthrough={id:'test-passthrough',launch(input:any){return {executable:input.argv[0],argv:input.argv.slice(1)};}};
 let resolveEcho:(value:string)=>void=()=>{};
 const echoPromise=new Promise<string>(resolve=>{resolveEcho=resolve;});
 const echoProc=startCommand({
  work,readRoots:[],writeRoots:[work],denyRoots:[call],adapterTempDir:temp,
  deadline:()=>Date.now()+8000,signal:signal.signal,onStop:()=>{},isolation:passthrough
 },{argv:[process.execPath,'-e',"process.stdin.once('data',b=>{process.stdout.write('GUARD_ECHO:'+b.toString());process.exit(0)})"],cwd:work,timeoutMs:5000},{
  connect(stream){stream.write('GUARD_PING\n');},
  stdout(bytes){echo+=bytes.toString();if(echo.includes('GUARD_ECHO:'))resolveEcho(echo);}
 });
 const echoText=await Promise.race([echoPromise,new Promise<string>(resolve=>setTimeout(()=>resolve('TIMEOUT'),2500))]);
 const echoEvidence=await echoProc.finish();
 console.log(JSON.stringify({processSupervisorStdin:echoText,stopConfirmed:echoEvidence.confirmed,exit:echoEvidence.exit}));
 assert.match(echoText,/GUARD_ECHO:GUARD_PING/);
 assert.equal(echoEvidence.confirmed,true);
 const proc=startCommand({
  work,readRoots:config.readRoots,writeRoots:[work],denyRoots:[call],
  taskEnvironment:{CODEX_HOME:codexHome,CLAUDE_CONFIG_DIR:claudeHome},
  adapterTempDir:temp,logDir:path.join(call,'process'),
  deadline:()=>Date.now()+15000,signal:signal.signal,onStop:()=>{},
  isolation:acpIsolation(config)
 },{argv:config.argv,cwd:work,timeoutMs:12000,maxOutputBytes:1024*1024},{
  connect(stream){
   stream.on('error',e=>{writeCallback='ERROR:'+String(e);});
   writeReturn=stream.write(line,e=>{writeCallback=e?'ERROR:'+String(e):'OK';});
  },
  stdout(bytes){
   output+=bytes.toString();
   for(const raw of output.split('\n')){
    if(!raw.trim())continue;
    try{const m=JSON.parse(raw);if(m.id===1&&m.result?.protocolVersion===1){received=true;resolveResponse(raw);}}catch{}
   }
  }
 });
 proc.owned.close.catch(()=>{});
 const responseText=await Promise.race([response,new Promise<string>(resolve=>setTimeout(()=>resolve('TIMEOUT'),7000))]);
 try{evidence=await proc.finish();}catch(e){finishError=String(e);}
 const methods=await fs.readFile(path.join(work,'fixture-protocol-received.log'),'utf8').catch(()=>null);
 const report={response:responseText,received,writeReturn,writeCallback,stdout:output.slice(-4000),stderr:stderr.slice(-4000),methods,stopConfirmed:evidence?.confirmed,exit:evidence?.exit,finishError};
 console.log(JSON.stringify(report,null,2));
 assert.equal(received,true,JSON.stringify(report));
 assert.equal(evidence?.confirmed,true,JSON.stringify(report));
 });
}finally{try{await lease.release();}finally{await fs.rm(root,{recursive:true,force:true});}}
