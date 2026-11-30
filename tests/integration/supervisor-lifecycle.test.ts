import {stageTestRuntime,stageAcceptanceLoop} from '../fixtures/test-runtime.js';
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {promises as fs} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {archivedVerificationRuntime,canonicalRuntime,diagnoseStoppedWorker} from '../../src/orchestration/supervisor-runtime.js';
import {planEnvironment} from '../../src/acceptance/plan-reuse.js';
import {digest,fileManifest} from '../../src/workspace/project.js';

import {canRetainCoverageVerification} from '../../src/orchestration/crash-recovery.js';

async function testDirectory(t:TestContext,prefix:string){
    const parent=path.join(canonicalRuntime,'.local');
    await fs.mkdir(parent,{recursive:true});
    const directory=await fs.mkdtemp(path.join(parent,prefix));
    t.after(()=>fs.rm(directory,{recursive:true,force:true}));
    return directory;
}

async function stagedSupervisor(base:string) {
    const host=await stageTestRuntime(path.join(base,'host'));
    const entry=pathToFileURL(path.join(host,'src/orchestration/supervisor.ts'));
    const {runSupervised}:typeof import('../../src/orchestration/supervisor.js')=await import(entry.href);
    return runSupervised;
}

test('repeated rejected runtime repair stops across resume until new evidence arrives',{timeout:25000},async t=>{
    const base=await testDirectory(t,'repeated-repair-'),data=path.join(base,'data'),runtime=path.join(base,'runtime');
    const runSupervised=await stagedSupervisor(base);
    for(const dir of ['src/orchestration','tests','scripts'])await fs.mkdir(path.join(runtime,dir),{recursive:true});
    for(const file of ['package-lock.json','tsconfig.json'])await fs.writeFile(path.join(runtime,file),'{}');
    await fs.writeFile(path.join(runtime,'package.json'),'{"type":"module"}');
    await fs.symlink(path.join(canonicalRuntime,'node_modules'),path.join(runtime,'node_modules'));
    await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),`
        import fs from 'node:fs/promises';import path from 'node:path';
        const dir=process.argv[2],input=JSON.parse(await fs.readFile(path.join(dir,'request.json'),'utf8'));
        const id=input.resumeId??input.runId,root=path.join(input.dataDir,'runs',id);
        const state=input.resumeId?JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8')):
            {id,root,originalRequest:input.prompt,history:[],calls:[],unlimited:true,deadline:Date.now()+60000,stopConfirmed:true};
        state.status=input.observationFile?'BUDGET_EXHAUSTED':'BLOCKED';state.error='same fixture failure';
        await fs.writeFile(path.join(root,'run.json'),JSON.stringify(state));
        await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({id,status:state.status,stopConfirmed:true}));
    `);
    const backend=path.join(base,'model.cjs');
    await fs.writeFile(backend,`#!/usr/bin/env node
        const fs=require('node:fs');
        if(process.argv.includes('--version')){console.log('fixture');process.exit(0);}
        if(process.argv.includes('mcp')){console.log('[]');process.exit(0);}
        const schema=JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--output-schema')+1],'utf8'));
        const result=schema.properties.summary?{summary:'no changes',evidencePaths:[]}:
          {action:'repair-runtime',diagnosis:'Runtime fixture failed',evidenceRefs:['../result.json'],nextRequest:'Repair runtime',retrySealedPlanId:'',repairSuccessMarkers:false};
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}));
        console.log(JSON.stringify({type:'turn.completed'}));`,{mode:0o700});
    const previous=process.env.AVENRAIL_CODEX_PATH;process.env.AVENRAIL_CODEX_PATH=backend;
    t.after(()=>{if(previous===undefined)delete process.env.AVENRAIL_CODEX_PATH;else process.env.AVENRAIL_CODEX_PATH=previous;});
    const options={runtimeRoot:runtime,pollMs:25},input={prompt:'Exercise recovery',dataDir:data,maxSeconds:60,unlimited:true};
    const first=await runSupervised(input,options),supervision=first.supervision;
    assert.equal(first.status,'NEEDS_ATTENTION',supervision.error);assert.equal(supervision.phase,'no-new-evidence',supervision.error);
    assert.equal(supervision.attempts,1);assert.equal(supervision.events.filter((e:any)=>e.action==='repair-runtime').length,2);
    const {previous:prior,current}=supervision.noProgress;
    assert.notEqual(prior,current);
    for(const file of [prior,current])assert.match(JSON.parse(await fs.readFile(file,'utf8')).failure,/did not change source/);
    const resume={...input,prompt:'',resumeId:first.id};
    const same=await runSupervised(resume,options);
    assert.deepEqual(same.supervision.noProgress,supervision.noProgress);assert.equal(same.supervision.attempts,1);
    const note=path.join(base,'external-observation');await fs.writeFile(note,'Observed a new fixture condition');
    const changed=await runSupervised({...resume,observationFile:note},options);
    assert.equal(changed.supervision.attempts,2);assert.equal(changed.status,'BUDGET_EXHAUSTED');
});

test('a twice rejected diagnosis only resumes from the actual host evidence',async t=>{
    const base=await testDirectory(t,'diagnosis-refs-');
    const diagnostic=path.join(base,'diagnostic.json');
    await fs.writeFile(diagnostic,'{}');
    const bad={action:'repair-runtime',diagnosis:'untrusted suggestion',evidenceRefs:['absent.json'],
        nextRequest:'change runtime',retrySealedPlanId:'',repairSuccessMarkers:false};
    const request={directory:base,work:base,readRoots:[base],prompt:'fixture',schema:{},backend:'codex' as const,
        deadline:Date.now()+10000,signal:new AbortController().signal};
    let calls=0;
    const ask=async()=>{calls++;return bad;};
    const {decision,fallback}=await diagnoseStoppedWorker(request,base,diagnostic,true,ask);
    assert.equal(calls,2);assert.equal(fallback,true);
    assert.equal(decision.action,'resume');assert.deepEqual(decision.evidenceRefs,[await fs.realpath(diagnostic)]);
    assert.equal(JSON.parse(await fs.readFile(path.join(base,'rejected-correction.json'),'utf8')).decision.action,'repair-runtime');
    await assert.rejects(diagnoseStoppedWorker(request,base,diagnostic,false,ask),/ENOENT/);
    await assert.rejects(diagnoseStoppedWorker(request,base,diagnostic,true,async()=>({...bad,evidenceRefs:[canonicalRuntime]})),/escaped/);
});

test('the host stops restarting a repeatedly crashed supervisor without new task facts',{timeout:16000},async t=>{
    const base=await testDirectory(t,'repeated-session-exit-'),data=path.join(base,'data'),runtime=path.join(base,'runtime');
    const runSupervised=await stagedSupervisor(base);
    await fs.mkdir(path.join(runtime,'src/orchestration'),{recursive:true});
    await fs.symlink(path.join(canonicalRuntime,'node_modules'),path.join(runtime,'node_modules'));
    await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),'setInterval(()=>{},1000);');
    const kills:Promise<void>[]=[];
    const interrupted=new Set<number>();
    const result=await runSupervised({prompt:'Exercise supervisor crash recovery',dataDir:data,maxSeconds:12,
        onProgress:event=>{
            if(event.phase!=='running'||event.action)return;
            kills.push((async()=>{
                const read=async(file:string)=>JSON.parse(await fs.readFile(file,'utf8'));
                const lock=await read(path.join(data,'supervisor-locks','active.lock'));
                const record=await read(path.join(data,'runs',event.runId,'supervision.json'));
                if(interrupted.has(lock.owner.pid)||interrupted.size>=2)return;
                assert.equal(record.id,lock.runId);assert.equal(record.ownerSession,lock.session);
                assert.equal((await read(path.join(lock.session,'session.json'))).owner.unique,lock.owner.unique);
                if(interrupted.has(lock.owner.pid))return;
                interrupted.add(lock.owner.pid);process.kill(lock.owner.pid,'SIGKILL');
            })());
        }},{runtimeRoot:runtime,pollMs:40,compactResult:true});
    await Promise.all(kills);
    assert.equal(interrupted.size,2);assert.equal(result.status,'STOP_UNCONFIRMED',JSON.stringify(result));
    assert.equal(result.stopConfirmed,false);assert.equal(result.phase,'no-new-evidence');
    const receipt=JSON.parse(await fs.readFile(result.evidence.failure,'utf8'));
    assert.equal(receipt.kind,'session');
    assert.equal(JSON.parse(await fs.readFile(receipt.previous,'utf8')).runId,result.id);
});

test('host replaces a killed Supervisor after a real worker checkpoint and completes the same verification', {timeout:60000},async t=>{
    const base=await testDirectory(t,'supervisor-restart-');
    const runSupervised=await stagedSupervisor(base);
    const runtime=path.join(base,'runtime'),data=path.join(base,'records');
    const worker=path.join(runtime,'src','orchestration');
    const fixture=await stageAcceptanceLoop(runtime);
    const original=process.env.AVENRAIL_CODEX_PATH;
    process.env.AVENRAIL_CODEX_PATH='/usr/bin/false';
    t.after(()=>{if(original===undefined)delete process.env.AVENRAIL_CODEX_PATH;else process.env.AVENRAIL_CODEX_PATH=original;});
    await fs.writeFile(path.join(worker,'supervisor-worker.ts'),`
        import fs from 'node:fs/promises';
        import path from 'node:path';
        const directory=process.argv[2],input=JSON.parse(await fs.readFile(path.join(directory,'request.json'),'utf8'));
        const {execFileSync}=await import('node:child_process');
        execFileSync(process.execPath,['--experimental-vm-modules',${JSON.stringify(fixture)},directory,'--schema-worker'],{stdio:'inherit'});
        if(!input.resumeId){
            await fs.writeFile(path.join(input.dataDir,'fixture-checkpoint'),input.runId);
            setInterval(()=>{},1000);
        }`);
    const runtimeId=digest(JSON.stringify(await fileManifest(path.join(runtime,'src'))));
    const start=runSupervised({prompt:'Return 2.',dataDir:data,maxSeconds:45},{runtimeRoot:runtime,pollMs:30});
    const checkpoint=(async()=>{
        let id='';
        for(let i=0;i<400&&!id;i++){
            id=await fs.readFile(path.join(data,'fixture-checkpoint'),'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return '';});
            if(!id)await delay(25);
        }
        assert.ok(id,'first worker must persist its coverage rejection');
        const run=path.join(data,'runs',id),read=async(file:string)=>JSON.parse(await fs.readFile(file,'utf8'));
        const before=await read(path.join(run,'run.json'));
        const sup=await read(path.join(run,'supervision.json'));
        const lock=await read(path.join(data,'supervisor-locks','active.lock'));
        const host=await read(path.join(data,'task-owners',id,'active.lock'));
        assert.equal(before.id,id);assert.equal(before.status,'BLOCKED');assert.equal(before.verification.status,'PASS');
        assert.equal(lock.status,'RUNNING');assert.equal(lock.runId,sup.id);assert.equal(lock.session,sup.ownerSession);
        assert.equal(lock.owner.parentUnique,host.owner.unique);assert.equal(lock.owner.ppid,host.owner.pid);
        assert.equal(lock.owner.pid,(await read(path.join(lock.session,'session.json'))).owner.pid);
        process.kill(lock.owner.pid,'SIGKILL'); // Only the supervisor of this unique test run.
        return before;
    })();
    const [result,before]=await Promise.all([start,checkpoint]);
    assert.equal(result.status,'SUCCESS',result.supervision?.error);
    assert.deepEqual(result.productVersions.map((v:{id:string})=>v.id),[runtimeId]);
    assert.equal(result.id,before.id);assert.equal(result.candidateId,before.candidateId);assert.equal(result.verificationId,before.verificationId);
    assert.equal(result.calls.filter((c:any)=>c.role==='executor').length,1);
    assert.equal(result.calls.filter((c:any)=>c.role==='verifier').length,1);
    assert.equal(result.calls.filter((c:any)=>c.role==='coverage').length,2);
    assert.ok(result.supervision.events.some((e:any)=>e.action==='supervisor-restarted'));
    assert.equal(result.deadline,before.deadline);
    const interrupted={...before,activity:{phase:'coverage'},pendingDecision:{kind:'finalize',candidateId:before.candidateId,verificationId:before.verificationId}};
    const mayKeep=(s:any)=>canRetainCoverageVerification(s,s.root,path.join(s.work,'project'));
    assert.equal(await mayKeep(interrupted),true);
    assert.equal(await mayKeep({...interrupted,activity:{phase:'executor'}}),false);
    assert.equal(await mayKeep({...interrupted,stopConfirmed:false}),false);
    assert.equal(await mayKeep({...interrupted,verification:{...interrupted.verification,observations:[]}}),false);
    assert.equal(await mayKeep({...interrupted,pendingDecision:{...interrupted.pendingDecision,verificationId:'old'}}),false);
    assert.equal(JSON.parse(await fs.readFile(path.join(result.delivery,'supervision.json'),'utf8')).candidateId,before.candidateId);
});

test('a waiting task survives loss of its host, consumes fresh input and honors the existing budget', {timeout:45000},async t=>{
    const base=await testDirectory(t,'supervisor-wait-');
    const runSupervised=await stagedSupervisor(base);
    const data=path.join(base,'records'),runtime=path.join(base,'runtime'),worker=path.join(runtime,'src','orchestration');
    await fs.mkdir(worker,{recursive:true});await fs.writeFile(path.join(runtime,'package.json'),'{"type":"module"}');
    await fs.symlink(path.join(canonicalRuntime,'node_modules'),path.join(runtime,'node_modules'));
    await fs.writeFile(path.join(worker,'supervisor-worker.ts'),`
        import fs from 'node:fs/promises';import path from 'node:path';
        const directory=process.argv[2],input=JSON.parse(await fs.readFile(path.join(directory,'request.json'),'utf8'));
        const id=input.resumeId??input.runId,root=path.join(input.dataDir,'runs',id);
        const state=input.resumeId?JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8')):
            {id,root,originalRequest:input.prompt,work:path.join(input.dataDir,'workspaces',id),calls:[],history:[],deadline:Date.now()+30000};
        state.status=input.resumeId?'BUDGET_EXHAUSTED':'NEEDS_INPUT';state.stopConfirmed=true;
        if(input.resumeId)state.deliveredNotes=await fs.readdir(path.join(root,'operator-observations','inbox'));
        await fs.writeFile(path.join(root,'run.json'),JSON.stringify(state));
        await fs.writeFile(path.join(directory,'result.json'),JSON.stringify({id,status:state.status,stopConfirmed:true}));
    `);
    const cli=path.join(base,'native-cli');
    await fs.writeFile(cli,`#!/usr/bin/env node
        if(process.argv.includes('--version')){console.log('fixture');process.exit(0);}
        if(process.argv.includes('mcp')){console.log('[]');process.exit(0);}
        const decision={action:'needs-input',diagnosis:'Waiting for the external fixture ticket',evidenceRefs:['../result.json'],
            nextRequest:'Provide the ticket number',retrySealedPlanId:'',repairSuccessMarkers:false};
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(decision)}}));
        console.log(JSON.stringify({type:'turn.completed'}));`,{mode:0o700});
    const original=process.env.AVENRAIL_CODEX_PATH;process.env.AVENRAIL_CODEX_PATH=cli;
    t.after(()=>{if(original===undefined)delete process.env.AVENRAIL_CODEX_PATH;else process.env.AVENRAIL_CODEX_PATH=original;});
    let waitingId='',waitingCount=0;
    const start=runSupervised({prompt:'Read the ticket',dataDir:data,maxSeconds:35,onProgress:e=>{
        if(e.phase==='waiting-input'){waitingId=e.runId;waitingCount++;}
    }},{runtimeRoot:runtime,pollMs:30});
    const wake=(async()=>{
        const read=async(file:string)=>JSON.parse(await fs.readFile(file,'utf8'));
        for(let i=0;i<400&&!waitingId;i++)await delay(25);
        assert.ok(waitingId,'supervisor must persist the waiting condition');
        const run=path.join(data,'runs',waitingId);
        const before=await read(path.join(run,'supervision.json'));
        assert.equal(before.waiting.reason,'Provide the ticket number');
        const direct=spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts','resume',waitingId,'--no-supervisor','--data-dir',data],
            {cwd:path.join(base,'host'),encoding:'utf8',timeout:5000});
        assert.equal(direct.status,4,direct.stderr);
        assert.match(direct.stderr,/EEXIST/);
        const lock=await read(path.join(data,'task-owners',waitingId,'active.lock'));
        assert.equal(lock.status,'RUNNING');assert.equal(lock.runId,waitingId);assert.equal(lock.owner.ppid,process.pid);
        assert.equal((await read(path.join(lock.session,'session.json'))).owner.unique,lock.owner.unique);
        process.kill(lock.owner.pid,'SIGKILL');
        for(let i=0;i<400&&waitingCount<2;i++)await delay(25);
        assert.ok(waitingCount>=2,'replacement supervisor must return to waiting');
        const resumed=await read(path.join(run,'supervision.json'));
        assert.equal(resumed.attempts,1);assert.equal(resumed.waiting.since,before.waiting.since);
        const note=path.join(base,'ticket.txt');await fs.writeFile(note,'Ticket 127 is ready for independent verification.');
        const {recordOperatorObservation}=await import('../../src/state/operator-observations.js');
        return recordOperatorObservation({revision:0},run,note,true);
    })();
    const [result,note]=await Promise.all([start,wake]);
    assert.equal(result.status,'BUDGET_EXHAUSTED');
    assert.deepEqual(result.deliveredNotes,[path.basename(note.rawRef)]);
    assert.equal(result.supervision.attempts,2);
    assert.ok(result.supervision.events.some((e:any)=>e.action==='input-received'));
    assert.equal(result.supervision.events.filter((e:any)=>e.action==='needs-input').length,1);
});

test('deadline is published after confirming the interrupted worker has stopped', {timeout:25000},async t=>{
    const base=await testDirectory(t,'supervisor-deadline-');
    const runSupervised=await stagedSupervisor(base);
    const runtime=path.join(base,'runtime'),data=path.join(base,'records'),worker=path.join(runtime,'src','orchestration');
    await stageTestRuntime(runtime);
    await fs.writeFile(path.join(worker,'supervisor-worker.ts'),`
        import fs from 'node:fs/promises';import path from 'node:path';
        import {acquireLease} from '../workspace/workspace.js';
        const dir=process.argv[2],input=JSON.parse(await fs.readFile(path.join(dir,'request.json'),'utf8'));
        const id=input.runId,root=path.join(input.dataDir,'runs',id),work=path.join(input.dataDir,'workspaces',id);
        const lease=await acquireLease(input.dataDir,id);
        await fs.mkdir(path.join(work,'project'),{recursive:true});
        await fs.writeFile(path.join(root,'run.json'),JSON.stringify({id,root,work,originalRequest:input.prompt,
            status:'RUNNING',stopConfirmed:false,processSession:lease.scope.directory,calls:[],history:[],revision:0}));
        await fs.writeFile(path.join(dir,'recorded.json'),JSON.stringify({id}));setInterval(()=>{},1000);
    `);
    const result=await runSupervised({prompt:'Hold the test checkpoint',dataDir:data,maxSeconds:4},{runtimeRoot:runtime,pollMs:25});
    assert.equal(result.status,'DEADLINE');assert.equal(result.stopConfirmed,true);
    const archived=JSON.parse(await fs.readFile(path.join(result.root,'run.json'),'utf8'));
    assert.equal(archived.status,'INTERRUPTED');assert.equal(archived.stopConfirmed,true);
    assert.equal(archived.crashRecoveries.length,1);
    const proof=JSON.parse(await fs.readFile(archived.crashRecoveries[0].cleanupProof,'utf8'));
    assert.equal(proof.status,'STOPPED');
});

test('unavailable recovery review returns its receipt without diagnosing the worker again',async t=>{
    const base=await testDirectory(t,'unavailable-review-'),runtime=path.join(base,'runtime'),data=path.join(base,'data');
    const runSupervised=await stagedSupervisor(base);
    const workerDir=path.join(runtime,'src/orchestration');
    await stageTestRuntime(runtime);
    await fs.writeFile(path.join(workerDir,'supervisor-worker.ts'),`
        import fs from 'node:fs/promises';
        import path from 'node:path';
        import {atomic} from '../state/atomic.js';
        import {liveHandoff,roleRecoveryIssue} from './supervisor-live.js';
        const attempt=process.argv[2],input=JSON.parse(await fs.readFile(path.join(attempt,'request.json'),'utf8'));
        const id=input.runId,root=path.join(input.dataDir,'runs',id);
        const call={dir:path.join(root,'calls','1-verifier'),role:'verifier',status:'DEADLINE',stopConfirmed:true};
        const state={id,root,originalRequest:input.prompt,status:'RUNNING',revision:2,calls:[call],
            pendingRoleReview:1,stopConfirmed:true,history:[],acceptanceContract:{requirements:[]}};
        call.recoveryIssue=roleRecoveryIssue(state,call,'ROLE_TIMEOUT','Review the stopped verifier.');
        const save=()=>atomic(path.join(root,'run.json'),state);
        await save();
        await fs.writeFile(path.join(attempt,'recorded.json'),JSON.stringify({id}));
        try{
            await liveHandoff(attempt)(state,'role-recovery',call.recoveryIssue,new AbortController().signal,Date.now()+10000,save);
        }catch(error){state.status='BLOCKED';state.error=String(error);await save();}
        await fs.writeFile(path.join(attempt,'result.json'),JSON.stringify({id,status:state.status}));
    `);
    const original=process.env.AVENRAIL_CODEX_PATH;
    process.env.AVENRAIL_CODEX_PATH='/usr/bin/false';
    t.after(()=>{if(original===undefined)delete process.env.AVENRAIL_CODEX_PATH;else process.env.AVENRAIL_CODEX_PATH=original;});
    const result=await runSupervised({prompt:'Review a stopped verifier',dataDir:data,maxSeconds:15},
        {runtimeRoot:runtime,pollMs:30,compactResult:true});
    assert.equal(result.status,'NEEDS_ATTENTION',result.error);
    assert.equal(result.phase,'role-review-unavailable');
    const receipt=JSON.parse(await fs.readFile(result.evidence.failure,'utf8'));
    assert.equal(receipt.request.runId,result.id);
    assert.deepEqual(receipt.request.issue.evidenceIds,['1-verifier']);
    const supervision=JSON.parse(await fs.readFile(result.evidence.supervision,'utf8'));
    assert.equal(supervision.roleReviewFailure.ref,result.evidence.failure);
    assert.equal(supervision.events.some((event:any)=>event.action==='diagnose'),false);
});


test('archived verification selects the exact historical runtime and rejects changed source',async t=>{
    const root=await testDirectory(t,'archive-selection-');
    const versions=path.join(root,'product-versions'),draft=path.join(versions,'draft');
    const file='src/orchestration/supervisor-worker.ts';
    await fs.mkdir(path.dirname(path.join(draft,file)),{recursive:true});
    await fs.writeFile(path.join(draft,file),'export {};');
    const manifest=await fileManifest(path.join(draft,'src'));
    const id=digest(JSON.stringify(manifest)),archive=path.join(versions,id);
    await fs.writeFile(path.join(draft,'manifest.json'),JSON.stringify(manifest));
    await fs.rename(draft,archive);
    const report={verificationId:'1-100',candidateId:'candidate',planDigest:'plan',contractDigest:'contract',
        observations:[{required:true,status:'FAIL'}]};
    const environmentDigest=digest('{}');
    const state={root,candidateId:report.candidateId,history:[{result:report}],productVersions:[{id}],
        planRecords:[{...report,environment:planEnvironment(id,'codex-native-v1','codex')+'-'+environmentDigest}]};
    assert.equal(await archivedVerificationRuntime(state,report.verificationId,'codex',null,environmentDigest),archive);
    await assert.rejects(archivedVerificationRuntime(state,report.verificationId,'codex',null,'wrong'),/matches the recorded/);
    await fs.appendFile(path.join(archive,file),'\n// changed');
    await assert.rejects(archivedVerificationRuntime(state,report.verificationId,'codex',null,environmentDigest),/differs from/);
});
