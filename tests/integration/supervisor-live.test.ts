import {stageTestRuntime} from '../fixtures/test-runtime.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runSupervisedWorker} from '../../src/orchestration/supervisor.js';
import {canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';
import {checkLiveAdvice,delegationAdvice,currentVerificationDirective,recordSupervisorOrder,supervisorVerificationDecision,type LiveAdvice} from '../../src/orchestration/supervisor-live.js';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const direction:LiveAdvice={
    action:'replan',owner:'verifier',target:'size',guidance:'derive the expectation from the selected list before inserting a row',
    nextAction:'Record the row IDs immediately before and after inserting one item.',
    expectedObservation:'The second list contains all prior IDs and one new ID.',
    ifContradicted:'Compare the insert response with the rendered list to isolate storage from rendering.',
    evidenceRefs:['report.json']
};

test('a live opinion binds distinct actionable fields to a known target',()=>{
    assert.deepEqual(checkLiveAdvice(direction,['size']),direction);
    assert.throws(()=>checkLiveAdvice({action:'replan',guidance:'please check again',evidenceRefs:['report.json']},['size']));
    assert.throws(()=>checkLiveAdvice({...direction,target:'invented'},['size']));
    assert.throws(()=>checkLiveAdvice({...direction,owner:'coverage'},['size']));
    assert.throws(()=>checkLiveAdvice({...direction,expectedObservation:direction.nextAction},['size']));
    assert.throws(()=>checkLiveAdvice({...direction,ifContradicted:' '},['size']));
    assert.throws(()=>checkLiveAdvice({...direction,guidance:'See [source](invented)'},['size']));
});

test('an approved write goes to the executor and a blocked write cannot authorize verification of its candidate',()=>{
    const {action,owner,...fields}=direction;
    const targets=['size'];
    const approved=delegationAdvice({...fields,blockingDiscrepancy:null},targets);
    assert.deepEqual([approved.action,approved.owner],['continue','executor']);
    const blocker='The proposed edit removes a required input.';
    const held=delegationAdvice({...fields,blockingDiscrepancy:blocker},targets);
    assert.deepEqual([held.action,held.owner,held.guidance],['replan','controller',blocker]);
    assert.throws(()=>delegationAdvice({...fields,blockingDiscrepancy:null,verificationRequirementIds:['size']},targets));
    assert.throws(()=>delegationAdvice(fields,targets));
    const request={stage:'action:delegate',runId:'run',revision:3,candidateId:'fixed',contractDigest:'contract',environment:'env',verificationId:'',issue:{kind:'proposed-write'}};
    const legacy={request,advice:{...direction,verificationRequirementIds:['size']},ref:'stored-review'};
    const state:any={id:'run',status:'RUNNING',stopConfirmed:true,revision:4,candidateId:'fixed',planEnvironment:'env',
        acceptanceContract:{digest:'contract',requirements:[{id:'size'},{id:'input'}]},history:[{revision:3,result:{error:'held Evidence: stored-review'}}],
        liveReviews:[{result:legacy}]};
    recordSupervisorOrder(state,legacy as any);
    assert.equal(state.supervisorOrder,undefined);
    state.supervisorOrder=legacy;
    assert.equal(supervisorVerificationDecision(state),undefined);
    assert.equal(currentVerificationDirective(state),undefined);
});

for(const mode of ['boundary','timer','authorized-write','failure-priority'] as const)test('live supervisor consults before worker exit: '+mode,{timeout:20000},async t=>{
    const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-live-')));
    t.after(()=>fs.rm(base,{recursive:true,force:true}));
    const attempt=path.join(base,'attempt'),runtime=path.join(base,'runtime');
    const id='next-2026-01-01T00-00-00-000Z',root=path.join(base,'runs',id);
    for(const dir of [attempt,path.join(root,'verifications/1-100'),path.join(runtime,'src/orchestration')])await fs.mkdir(dir,{recursive:true});
    const evidence=path.join(root,'verifications/1-100/report.json');
    await fs.writeFile(evidence,JSON.stringify({check:'size',status:'FAIL'}));
    await stageTestRuntime(runtime);
    const worker=`
import {liveHandoff} from './supervisor-live.js';
import {atomic} from '../state/atomic.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
const dir=process.argv[2],root=${JSON.stringify(root)};
async function main(){
 const s={id:${JSON.stringify(id)},root,revision:2,planEnvironment:'env',candidateId:'fixed',verificationId:'1-100',
     acceptanceContract:{digest:'contract',requirements:[{id:'size'}]},history:[],status:'RUNNING',stopConfirmed:true};
 const save=()=>atomic(path.join(root,'run.json'),s);
 await save();await atomic(path.join(dir,'recorded.json'),{id:s.id});
 const observe=liveHandoff(dir),call=(stage,issue)=>observe(s,stage,issue,new AbortController().signal,Date.now()+10000,save);
 if(${JSON.stringify(mode)}==='boundary'){
   s.pendingDecision={kind:'delegate',request:'Change the product after the checker failed'};
   s.history.push({revision:1,decision:{kind:'verify',candidateId:'fixed'},result:{status:'FAIL',candidateId:'fixed',
    verificationId:'1-100',contractDigest:'contract',observations:[{required:true,status:'FAIL',verificationId:'1-100',check:'size',method:'browser'}]}});
   await save();
   let hold;
   try{await call('action:delegate');await fs.writeFile(path.join(dir,'writer-started'),'wrong');}catch(e){hold=String(e);if(!hold.includes('SUPERVISOR_REPLAN')||!hold.includes('one new ID'))throw e;}
   const advice=await call('controller');
   const again=await call('verifier');
   if(!advice.includes('derive the expectation')||!again.includes('derive the expectation'))throw Error('Advice was lost');
   if(!again.includes('Compare the insert response')||!again.includes('one new ID'))throw Error('Verifier lacks the decision fork');
   if(await call('executor'))throw Error('Verifier advice leaked into executor instructions');
   const independent=await call('coverage');
   if(independent.includes('derive the expectation')||independent.includes('one new ID')||independent.includes('run.json')||
      !independent.includes('report.json')||!independent.includes('navigation references'))throw Error('Review was not independent');
   s.pendingDecision={kind:'verify'};s.verificationId='';s.revision++;
   if(!(await call('verifier')).includes('one new ID'))throw Error('Verifier lost the instruction while opening a new plan');
   s.verificationId='1-100';s.history.push({revision:2,decision:{kind:'delegate',candidateId:'fixed'},result:{status:'ERROR',error:hold}});
   if(!(await call('controller')).includes('Record the row IDs'))throw Error('Controller lost the recorded reason for the hold');
   await call('action:verify');s.verificationId='';
   if(!(await call('verifier')).includes('one new ID'))throw Error('The replanned verification lost its actionable instruction');
 }else if(${JSON.stringify(mode)}==='authorized-write'){
   s.pendingDecision={kind:'delegate',request:'Correct duplicate IDs at the insertion boundary'};
   s.history.push({revision:0,decision:{kind:'delegate',candidateId:'fixed'},result:{status:'ERROR',error:'Error: SUPERVISOR_REPLAN: inspect the insertion boundary'}},
      {revision:1,decision:{kind:'inspect',candidateId:'fixed'},result:{files:{},contents:{}}});
   await call('controller');
   await call('action:delegate');
   const work=await call('executor');
   if(!work.includes('Attach the new ID once in the insert handler')||!work.includes('one new ID'))throw Error('Executor lacks the specific remedy');
   if(await call('verifier'))throw Error('Implementation advice leaked into the verifier plan');
 }else if(${JSON.stringify(mode)}==='failure-priority'){
   const source=path.join(root,'calls','1-executor');await fs.mkdir(source,{recursive:true});
   s.stopConfirmed=false;s.activity={phase:'executor',call:1,startedAt:Date.now(),deadline:Date.now()+1000};await save();
   for(let i=0;;i++){try{await fs.access(path.join(dir,'poll-started'));break;}catch{}if(i>140)throw Error('Missing running-call warning');await pause(50);}
   const issue={kind:'role-failure',detail:'Recorded stopped call',evidenceIds:['1-executor']};
   s.stopConfirmed=true;s.activity={phase:'processing-result',role:'executor'};
   s.calls=[{dir:source,role:'executor',status:'BLOCKED',stopConfirmed:true,recoveryIssue:issue}];s.pendingRoleReview=1;
   await save();await call('role-recovery',issue);
   const receipt=s.liveReviews.at(-1).result;
   if(receipt.request.issue.kind!=='role-failure'||receipt.advice.action!=='replan')throw Error('Failure decision missing');
 }else{
   s.stopConfirmed=false;await save();
   for(let i=0;;i++){try{await fs.access(path.join(dir,'live-notice.json'));break;}catch{}if(i>160)throw Error('No early inspection');await pause(50);}
   s.stopConfirmed=true;await save();
   const next=await call('controller');
   if(!next.includes('derive the expectation'))throw Error('Polling diagnosis was not delivered');
   if(!(await call('verifier')).includes('Record the row IDs'))throw Error('Polling advice missed its intended owner');
   s.verificationId='2-101';
   if(await call('verifier'))throw Error('Stale advice on a new verification');
   s.verificationId='1-100';
   s.candidateId='other';
   if(await call('executor')||await call('verifier'))throw Error('Stale advice on a different candidate');
 }
 await atomic(path.join(dir,'result.json'),{id:s.id,status:'FIXTURE_COMPLETE'});
}
main().catch(e=>{console.error(e);process.exitCode=1;});
`;
    await fs.writeFile(path.join(runtime,'src/orchestration/supervisor-worker.ts'),worker);
    const stages:string[]=[],published:string[]=[];
    const result=await runSupervisedWorker({data:base,runtime,directory:attempt,record:{runId:id},pollMs:20,
        stallMs:mode==='timer'?1500:4000,signal:new AbortController().signal,deadline:Date.now()+14000,onRecorded:async()=>{},
        reviewLive:async(r,state,_directory,signal)=>{
            if(mode==='failure-priority'&&r.stage==='poll'){
                assert.equal(r.issue.kind,'role-outcome-delay');
                stages.push('poll');await fs.writeFile(path.join(attempt,'poll-started'),'waiting');
                await new Promise<void>(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',()=>resolve(),{once:true});});
                throw Error('Speculative diagnosis cancelled after the stopped call was reported');
            }
            assert.equal(state.status,'RUNNING');assert.equal(r.runId,id);stages.push(r.stage);
            if(r.stage==='poll')assert.equal(state.stopConfirmed,false);
            if(mode==='authorized-write'){
                assert.equal(r.issue.kind,'proposed-write');
                return {...direction,action:'continue',owner:'executor',nextAction:'Attach the new ID once in the insert handler.',evidenceRefs:[evidence]};
            }
            return {...direction,evidenceRefs:[evidence,path.join(root,'run.json')]};
        },onLiveAdvice:async receipt=>{
            const saved=JSON.parse(await fs.readFile(receipt.ref,'utf8'));
            assert.deepEqual(saved.advice,receipt.advice);assert.equal(saved.advice.expectedObservation,direction.expectedObservation);
            published.push(receipt.request.stage);
        }});
    assert.equal(result.error,undefined,await fs.readFile(path.join(attempt,'worker.log'),'utf8'));
    assert.equal(result.stalled,false);await assert.rejects(fs.access(path.join(attempt,'writer-started')));
    assert.deepEqual(stages,mode==='failure-priority'?['poll','role-recovery']:mode==='timer'?['poll']:mode==='authorized-write'?['action:delegate']:['action:delegate','controller']);
    assert.deepEqual(published,mode==='failure-priority'?['role-recovery']:stages);
    assert.equal(JSON.parse(await fs.readFile(path.join(attempt,'result.json'),'utf8')).status,'FIXTURE_COMPLETE');
});


test('the normal task loop returns a held write to its Controller before starting an executor',()=>{
    const script=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
    const run=spawnSync(process.execPath,['--experimental-vm-modules',script,'--live-supervisor'],{encoding:'utf8',timeout:20000});
    assert.equal(run.status,0,run.stderr);
    const s=JSON.parse(run.stdout)['live-return-to-controller'];
    assert.match(s.history[0].result.error,/SUPERVISOR_REPLAN/);
    assert.equal(s.executors,1);
    assert.equal(s.status,'SUCCESS');
    const held=s.handoffs.indexOf('action:delegate'),replanned=s.handoffs.indexOf('controller',held+1);
    assert.ok(held>=0&&replanned>held&&replanned<s.handoffs.indexOf('executor'));
    for(const stage of ['action:verify','verifier','action:finalize','coverage'])assert.ok(s.handoffs.includes(stage));
});

test('the ACP diagnosis corrects a bare flag once and requires citations to the relevant verification or stopped call',async t=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-live-correction-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const checkpoint='aaaa0000-1234-5678-9012-000000000001';
    const manifest=path.join(root,'checkpoints',checkpoint,'manifest.json');
    await fs.mkdir(path.dirname(manifest),{recursive:true});await fs.writeFile(manifest,'{"files":{}}');
    for(const id of ['1-100','2-200']){
        const dir=path.join(root,'verifications',id);await fs.mkdir(dir,{recursive:true});
        await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({status:'FAIL',verificationId:id}));
    }
    const diagnosticId='diagnostic-7a909ba0-71b8-4fdf-a4d9-f4a50d26c4dc';
    const diagnosticRef=path.join(root,'diagnostics',diagnosticId,'report.json');
    const diagnostic={purpose:'DIAGNOSTIC',diagnosticId,candidateId:'fixture-candidate',contractDigest:'contract',environment:'env',status:'PASS'};
    await fs.mkdir(path.dirname(diagnosticRef),{recursive:true});await fs.writeFile(diagnosticRef,JSON.stringify(diagnostic));
    const executable=path.join(root,'fixture-codex');
    await fs.writeFile(executable,`#!/usr/bin/env node
const fs=require('node:fs');
if(process.argv.includes('--version')){console.log('fixture');process.exit(0);}
if(process.argv.includes('mcp')){console.log('[]');process.exit(0);}
let prompt='';
process.stdin.setEncoding('utf8').on('data',chunk=>prompt+=chunk).on('end',()=>{
 const corrected=prompt.includes('previous advice failed validation');
 const report=process.env.AVENRAIL_FIXTURE_REPORT;
 const value=corrected?{...${JSON.stringify(direction)},evidenceRefs:[report]}:{action:'replan',guidance:'check again',evidenceRefs:[report]};
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}}));
 console.log(JSON.stringify({type:'turn.completed'}));
});`,{mode:0o700});
    const host=await stageTestRuntime(path.join(root,'host'));
    const script=path.join(root,'diagnose.mjs');
    await fs.writeFile(script,`
import {diagnoseLiveHandoff} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor-runtime.ts')).href)};
import {roleRecoveryIssue} from ${JSON.stringify(pathToFileURL(path.join(host,'src/orchestration/supervisor-live.ts')).href)};
const request={id:'fixture',runId:'run',candidateId:'',contractDigest:'contract',environment:'env',verificationId:'1-100',
 revision:1,stage:'controller',issue:{kind:'failed-check',detail:'size mismatch',evidenceIds:['1-100']},proposal:'inspect size'};
const observed={originalRequest:'Insert one row',acceptanceContract:{requirements:[{id:'size'}]},stopConfirmed:true,
   durableCheckpoint:{id:${JSON.stringify(checkpoint)},files:{}},history:[{revision:0,decision:{kind:'inspect',request:'inspect inputs/3/project'},
   result:{files:{},contents:{}}}]};
if(process.argv[3]==='diagnostic'||process.argv[3]==='stale-diagnostic'){
 const sealed=${JSON.stringify(diagnostic)};
 Object.assign(request,{candidateId:sealed.candidateId,issue:{kind:'proposed-write',detail:'current product result',evidenceIds:['size']}});
 Object.assign(observed,{candidateId:sealed.candidateId,planEnvironment:process.argv[3]==='diagnostic'?'env':'new-environment'});
 observed.acceptanceContract.digest='contract';
 observed.history.push({revision:0,decision:{kind:'verify'},result:{...sealed,status:'DIAGNOSTIC_PASS',reportRef:${JSON.stringify(diagnosticRef)}}});
}
if(process.argv[3]==='stopped-call'){
 const call={role:'coverage',dir:${JSON.stringify(path.join(root,'calls','1-coverage'))},status:'BLOCKED',stopConfirmed:true,limitSeconds:5};
 request.stage='role-recovery';request.issue=roleRecoveryIssue(observed,call,'NETWORK','Retry the stopped read-only call.');
 observed.pendingRoleReview=1;observed.lastRoleFailure={category:'PROCESS_CRASH'};
 observed.calls=[{...call,recoveryIssue:request.issue}];
}
try{
 const advice=await diagnoseLiveHandoff(process.argv[2],${JSON.stringify(root)},request,observed,
  {backend:'codex',model:'fixture',deadline:Date.now()+10000,signal:new AbortController().signal});
 console.log(JSON.stringify({advice}));
}catch(error){console.log(JSON.stringify({error:String(error)}));}`);
    for(const report of ['1-100','2-200','role-receipt','wrong-role-citation','diagnostic','stale-diagnostic']){
        const roleFailure=report==='role-receipt'||report==='wrong-role-citation';
        const directory=path.join(root,'case-'+report);
        const scoped=report.endsWith('diagnostic');
        const ref=scoped?diagnosticRef:report==='role-receipt'?path.join(directory,'context.json'):path.join(root,'verifications',roleFailure?'1-100':report,'report.json');
        const response=spawnSync(process.execPath,['--import',path.join(canonicalRuntime,'node_modules/tsx/dist/loader.mjs'),script,directory,scoped?report:roleFailure?'stopped-call':'failed-check'],
            {cwd:root,encoding:'utf8',timeout:15000,env:{...process.env,AVENRAIL_CODEX_PATH:executable,AVENRAIL_FIXTURE_REPORT:ref}});
        assert.equal(response.status,0,response.stderr);
        const context=JSON.parse(await fs.readFile(path.join(directory,'context.json'),'utf8'));
        assert.deepEqual(context.diagnosticReports,report==='diagnostic'?[diagnosticRef]:[]);
        if(!scoped){
            assert.equal(context.workspaceInventory.fileCount,0);
            assert.equal(context.workspaceInventory.ref,manifest);
            assert.equal(context.workspaceInventory.writerStopped,true);
            assert.deepEqual(context.recentActions[0].inspectedInventory,{fileCount:0,samplePaths:[],contentDigest:context.workspaceInventory.contentDigest});
        }
        const result=JSON.parse(response.stdout);
        if(roleFailure){
            assert.equal(context.failedRole.id,'1-coverage');
            assert.equal(context.failedRole.category,'NETWORK');
            assert.equal(context.failedRole.stopConfirmed,true);
        }
        if(report==='1-100'||report==='role-receipt'||report==='diagnostic')assert.deepEqual(result.advice,{...direction,evidenceRefs:[ref]},result.error);
        else if(report==='stale-diagnostic')assert.match(result.error,/outside.*roots|not an authorized|escaped its read scope|outside.*scope/i);
        else if(report==='wrong-role-citation')assert.match(result.error,/Cite the stopped role receipt/);
        else assert.match(result.error,/Cite a file from failed verification 1-100/);
        for(const call of ['call','correction']){
            const receipt=JSON.parse(await fs.readFile(path.join(directory,call,'attempts.json'),'utf8'));
            assert.equal(receipt.length,1);assert.equal(receipt[0].transport,'acp');assert.equal(receipt[0].stopConfirmed,true);
        }
    }
});
