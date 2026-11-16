/** Explicit no-model ACP probe: uses the real OS isolation provider and synthetic protocol agent. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {executeAcp} from '../../src/backends/acp.js';
const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-native-')));
const work=path.join(root,'work'),outside=path.join(root,'forbidden');await fs.mkdir(work);
try{
 const fixture=fileURLToPath(new URL('../fixtures/acp-agent.mjs',import.meta.url));
 const r=await executeAcp({work,dir:path.join(root,'call'),prompt:outside,deadline:Date.now()+20000,signal:new AbortController().signal,scoped:true,sandbox:'workspace-write'},
 {provider:'codex',argv:[process.execPath,fixture,'sandbox'],readRoots:[path.dirname(fixture)],network:'none',adapterVersion:'fixture-1'});
 assert.equal(r.status,'GENERATED',JSON.stringify(r));assert.equal(r.stopConfirmed,true);
 assert.equal(await fs.readFile(path.join(work,'artifact.txt'),'utf8'),'fixture artifact');
 assert.equal(await fs.stat(outside).then(()=>true,()=>false),false);
 console.log(JSON.stringify({status:'PASS',scope:'real OS sandbox + ACP protocol fixture, no vendor/model',stopConfirmed:r.stopConfirmed}));
}finally{await fs.rm(root,{recursive:true,force:true});}
