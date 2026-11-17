/** Explicit no-model ACP probe: uses the real OS isolation provider and synthetic protocol agent. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {executeAcp} from '../../src/backends/acp.js';
import {inProcessScope} from '../../src/runtime/process-scope.js';
import {acquireLease} from '../../src/workspace/workspace.js';
const testRoot=process.env.AVENRAIL_TEST_ROOT??tmpdir();
const root=await fs.realpath(await fs.mkdtemp(path.join(testRoot,'avenrail-acp-native-')));
const work=path.join(root,'work'),outside=path.join(root,'forbidden');await fs.mkdir(work);
const lease=await acquireLease(path.join(root,'state'),'acp-native-smoke');
try{
 const fixture=fileURLToPath(new URL('../fixtures/acp-agent.mjs',import.meta.url));
 const r=await inProcessScope(lease.scope,()=>executeAcp({work,dir:path.join(root,'call'),prompt:outside,deadline:Date.now()+20000,signal:new AbortController().signal,scoped:true,sandbox:'workspace-write'},
 {provider:'codex',argv:[process.execPath,fixture,'sandbox'],readRoots:[path.dirname(fixture)],network:'none',adapterVersion:'fixture-1'}));
 if(r.status!=='GENERATED'||!r.stopConfirmed){
   // Docker --rm removes the filesystem: print bounded raw failure evidence first.
   const dir=path.join(root,'call','process');
   for(const id of await fs.readdir(dir).catch(()=>[])){
     const file=path.join(dir,id,'stderr.log');
     const stderr=await fs.readFile(file,'utf8').catch(()=>null);
     if(stderr!==null)console.error(JSON.stringify({kind:'ACP_SANDBOX_STDERR',file,stderr:stderr.slice(-12000)}));
   }
   console.error(JSON.stringify({kind:'ACP_RESULT',status:r.status,error:r.error,stopConfirmed:r.stopConfirmed,pid:r.pid,processEvidence:r.processEvidence??null}));
   const received=await fs.readFile(path.join(work,'fixture-protocol-received.log'),'utf8').catch(()=>null);
   console.error(JSON.stringify({kind:'ACP_FIXTURE_RECEIVED_METHODS',received}));
 }
 assert.equal(r.status,'GENERATED',JSON.stringify(r));assert.equal(r.stopConfirmed,true);
 assert.equal(await fs.readFile(path.join(work,'artifact.txt'),'utf8'),'fixture artifact');
 assert.equal(await fs.stat(outside).then(()=>true,()=>false),false);
 console.log(JSON.stringify({status:'PASS',scope:'real OS sandbox + ACP protocol fixture, no vendor/model',stopConfirmed:r.stopConfirmed}));
}finally{try{await lease.release();}finally{await fs.rm(root,{recursive:true,force:true});}}
