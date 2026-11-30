import {stageTestRuntime} from '../fixtures/test-runtime.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';

test('outer recovery takes the lock after worker and lease-daemon death, cleans a live writer and preserves a long task', {timeout:60000}, async()=>{
    const data=await fs.mkdtemp(path.join(tmpdir(),'avenrail-supervisor-recovery-'));
    const id='fixture',root=path.join(data,'runs',id),work=path.join(data,'workspaces',id);
    const runtime=await stageTestRuntime(path.join(data,'runtime'));
    const {recoverSupervisedWorker}:typeof import('../../src/orchestration/supervisor.js')=
        await import(pathToFileURL(path.join(runtime,'src/orchestration/supervisor.ts')).href);
    const {crashRecoveryReady}:typeof import('../../src/orchestration/crash-recovery.js')=
        await import(pathToFileURL(path.join(runtime,'src/orchestration/crash-recovery.ts')).href);
    const module=(name:string)=>JSON.stringify(pathToFileURL(path.join(runtime,'src',({'workspace':'workspace/workspace','process-scope':'runtime/process-scope','process':'runtime/process'}[name]??name)+'.ts')).href);
    const script=path.join(data,'owner.mjs'),ready=path.join(data,'ready.json');
    await fs.writeFile(script,`
import fs from 'node:fs/promises';import path from 'node:path';
import {acquireLease} from ${module('workspace')};
import {inProcessScope,spawnSupervised} from ${module('process-scope')};
import {monitorOwned} from ${module('process')};
const data=${JSON.stringify(data)},root=${JSON.stringify(root)},work=${JSON.stringify(work)};
await fs.mkdir(path.join(work,'project'),{recursive:true});
await fs.writeFile(path.join(work,'project/app.txt'),'retained partial implementation');
const lease=await acquireLease(data,'fixture');
await inProcessScope(lease.scope,async()=>{
 const done=monitorOwned(spawnSupervised(process.execPath,['-e',''],{detached:true,stdio:['ignore','ignore','ignore']}));
 await done.close;await done.stop();
 const resources=path.join(lease.scope.directory,'resources');
 const original=JSON.parse(await fs.readFile(path.join(resources,(await fs.readdir(resources))[0]),'utf8'));
 if(original.status!=='STOPPED'||original.stopConfirmed!==true)throw Error('Seed resource did not stop');
 for(let i=1;i<1102;i++)await fs.writeFile(path.join(resources,'history-'+i+'.json'),JSON.stringify(original));
 spawnSupervised(process.execPath,['-e',"const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync('writer.pid',String(process.pid));setInterval(()=>fs.appendFileSync('side-effect.txt','x'),10);"],{cwd:path.join(work,'project'),detached:true,stdio:['ignore','ignore','ignore']});
 while(!await fs.stat(path.join(work,'project/side-effect.txt')).catch(()=>null))await new Promise(r=>setTimeout(r,20));
 const call=path.join(root,'calls','74-coverage');await fs.mkdir(call,{recursive:true});
 await fs.writeFile(path.join(call,'intent.json'),JSON.stringify({status:'RUNNING',work}));
 const state={id:'fixture',root,work,originalRequest:'Keep the entire original scope.',status:'RUNNING',stopConfirmed:false,
  processSession:lease.scope.directory,revision:21,activity:{phase:'coverage',call:74},calls:[],history:[],candidateId:'old',
  verification:{status:'PASS'},verificationId:'old-acceptance',pendingDecision:{kind:'verify'},executorSession:{id:'old'}};
 await fs.writeFile(path.join(root,'run.json'),JSON.stringify(state));
 const session=JSON.parse(await fs.readFile(path.join(lease.scope.directory,'session.json'),'utf8'));
 await fs.writeFile(${JSON.stringify(ready)},JSON.stringify({session:lease.scope.directory,daemon:session.supervisor.pid}));
});
setInterval(()=>{},1000);
`);
    const child=spawn(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),script],{stdio:['ignore','ignore','pipe']});
    let errors='';child.stderr!.on('data',chunk=>{errors+=chunk;});
    const closed=once(child,'close');let metadata:any;
    try{
        const until=Date.now()+15000;
        while(!await fs.stat(ready).catch(()=>null)){
            assert.equal(child.exitCode,null,errors);assert.ok(Date.now()<until,'Fixture failed to become ready: '+errors);
            await new Promise(r=>setTimeout(r,20));
        }
        metadata=JSON.parse(await fs.readFile(ready,'utf8'));
        const before=await fs.readFile(path.join(root,'run.json'),'utf8');
        await assert.rejects(recoverSupervisedWorker(data,id),/EEXIST/,'Never acquire a second writer while the task owner is alive');
        assert.equal(await fs.readFile(path.join(root,'run.json'),'utf8'),before);
        // Kill the session finalizer as well as the worker, reproducing the missing
        // terminal session receipt. Resource flags alone must not grant recovery.
        process.kill(metadata.daemon,'SIGKILL');child.kill('SIGKILL');await closed;
        assert.equal(await crashRecoveryReady(JSON.parse(before),root),false);
        const state=await recoverSupervisedWorker(data,id);
        assert.equal(state.status,'INTERRUPTED');assert.equal(state.stopConfirmed,true);
        assert.equal(state.originalRequest,'Keep the entire original scope.');
        assert.equal(state.verification,null);assert.equal(state.verificationId,'');
        assert.equal(state.executorSession,undefined);assert.equal(state.pendingDecision,undefined);
        assert.equal(state.calls[0].status,'INTERRUPTED');const result=state.history[0].result;assert.ok(result && typeof result==='object' && 'status' in result);assert.equal(result.status,'INTERRUPTED');
        assert.equal(state.revision,22);assert.ok(state.crashRecoveries);assert.equal(state.crashRecoveries.length,1);
        const proof=JSON.parse(await fs.readFile(path.join(metadata.session,'session.json'),'utf8'));
        assert.equal(proof.status,'STOPPED');assert.equal(proof.resources.length,1103);
        assert.ok(proof.resources.every((r:any)=>r.stopConfirmed===true));
        const source=path.join(root,'candidates',state.candidateId,'source');
        assert.equal(await fs.readFile(path.join(source,'app.txt'),'utf8'),'retained partial implementation');
        const effects=await fs.readFile(path.join(work,'project/side-effect.txt'),'utf8');
        await new Promise(r=>setTimeout(r,100));
        assert.equal(await fs.readFile(path.join(work,'project/side-effect.txt'),'utf8'),effects,'Old writer must be stopped before checkpointing');
        assert.equal(await fs.readFile(path.join(source,'side-effect.txt'),'utf8'),effects);
        assert.equal(JSON.parse(await fs.readFile(state.crashRecoveries[0].rawState,'utf8')).status,'RUNNING');
        const repeated=await recoverSupervisedWorker(data,id);
        assert.equal(repeated.crashRecoveries?.length,1,'Reconciliation must not replay interrupted work');
    }finally{
        if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}
        if(metadata)await recoverSupervisedWorker(data,id).catch(()=>{});
        await fs.rm(data,{recursive:true,force:true});
    }
});
