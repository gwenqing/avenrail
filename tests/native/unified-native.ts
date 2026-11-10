/** Unified release check: actual model, isolated crash/recovery, implementation handoff, real acceptance, independent delivery check. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {runSupervised} from '../../src/orchestration/supervisor.js';
import {copySupervisorRuntime,canonicalRuntime} from '../../src/orchestration/supervisor-runtime.js';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {atomic} from '../../src/orchestration/run.js';

const args=process.argv.slice(2);
if(!args.includes('--run-native'))throw Error('This check uses a real model. Pass --run-native.');
const option=(name:string,fallback:string)=>{const i=args.indexOf('--'+name);return i<0?fallback:args[i+1]??fallback;};
const output=path.resolve(option('output',path.join(canonicalRuntime,'runtime-data','unified-native-'+Date.now())));
await fs.mkdir(output,{recursive:false});
const initial=path.join(output,'initial-runtime');
await copySupervisorRuntime(canonicalRuntime,initial);
await fs.cp(path.join(canonicalRuntime,'lib'),path.join(initial,'lib'),{recursive:true});
const worker=path.join(initial,'src/orchestration/supervisor-worker.ts');
const original=await fs.readFile(worker,'utf8');
const marker="writeFileSync(file+'.tmp',JSON.stringify({id}),{mode:0o600,flag:'wx'});renameSync(file+'.tmp',file);";
assert(original.includes(marker),'Expected worker record callback was not found');
const injection=`${marker}
        if(!input.resumeId){
            const state=JSON.parse(readFileSync(path.join(input.dataDir!,'runs',id,'run.json'),'utf8'));
            const session=JSON.parse(readFileSync(path.join(state.processSession,'session.json'),'utf8'));
            writeFileSync(path.join(directory,'fault.json'),JSON.stringify({kind:'FIXTURE_PROCESS_CRASH',reason:'Terminate the first worker and its task lease daemon after recording the task identity, before either can finalize the session. Normal resumed work uses the production stall interval.'}),{mode:0o600,flag:'wx'});
            process.kill(session.supervisor.pid,'SIGKILL');
            process.kill(process.pid,'SIGKILL');
        }`;
await fs.writeFile(worker,original.replace('import {writeFileSync,renameSync}', 'import {writeFileSync,renameSync,readFileSync}').replace(marker,injection));
const model=option('model','gpt-6-luna');
const report:any={kind:'UNIFIED_REAL_MODEL_RECOVERY_AND_DELIVERY',startedAt:Date.now(),model,
    fault:'A private copy terminates its initial worker and task lease daemon once after recorded.json is atomically renamed. The original runtime and pre-existing records are untouched.',
    runtime:initial,scope:'One new tiny library task and one isolated process-crash fixture. This is not a broad autonomy benchmark.'};
try{
    const state=await runSupervised({prompt:'Create index.mjs exporting sum(values). Accept numeric arrays, return 0 for an empty array, and preserve the input array. Include brief usage instructions. No dependencies. Verify mixed positive and negative values, empty input, and unchanged input with actual assertions.',
        model,supervisorModel:model,executor:'codex',maxSeconds:Number(option('max-seconds','1200')),stallSeconds:120,milestoneSeconds:600,
        dataDir:path.join(output,'records'),onRecorded:id=>{console.log('Native supervised task '+id);}},
        {runtimeRoot:initial});
    Object.assign(report,{status:state.status,runId:state.id,delivery:state.delivery,
        supervisor:state.supervision,runRoot:state.root,crashRecoveries:state.crashRecoveries,scopeAudit:state.scopeAudit,candidateReadiness:state.candidateReadiness});
    assert.equal(state.status,'SUCCESS');
    assert.equal(state.scopeAudit?.accepted,true,'Original scope audit must pass');
    assert.equal(state.candidateReadiness?.accepted,true,'Actual implementation must pass readiness review');
    assert(state.calls.some((call:any)=>call.role==='candidate-readiness'),'Independent implementation review must execute');
    const executor=state.calls.find((call:any)=>call.role==='executor');
    assert(executor,'Implementation executor must run');
    assert((await fs.readFile(path.join(executor.dir,'input.md'),'utf8')).includes('IMPLEMENTATION HANDOFF'),'Executor must receive the unified handoff');
    const eventTypes=(state.supervision.events??[]).map((event:any)=>event.action);
    for(const required of ['recovered','diagnose','resume'])assert(eventTypes.includes(required),`Missing supervisor event: ${required}`);
    assert((state.supervision.attempts??0)>=2,'Expected a resumed second attempt');
    assert((state.crashRecoveries??[]).length>=1,'Expected confirmed inner crash recovery evidence');
    const work=path.join(output,'independent');await fs.mkdir(work);
    await fs.cp(path.join(state.delivery,'source'),path.join(work,'project'),{recursive:true});
    let stopped=true;
    const result=await commandRunner({work,signal:new AbortController().signal,deadline:()=>Date.now()+30000,
        logDir:path.join(output,'independent-logs'),onStop:value=>{stopped=value;}})({
            argv:[process.execPath,'--input-type=module','-e',
                "import assert from 'node:assert/strict';import {sum} from './index.mjs';const values=[2,-5,11];assert.equal(sum(values),8);assert.deepEqual(values,[2,-5,11]);assert.equal(sum([]),0);assert.equal(sum([-2,-3]),-5);console.log('INDEPENDENT_PASS');"],
            cwd:path.join(work,'project'),timeoutMs:10000});
    assert.equal(result.exit.code,0);assert.equal(stopped,true);assert(result.stdout.includes('INDEPENDENT_PASS'));
    report.independent={status:'PASS',exit:result.exit,stopConfirmed:stopped};
    assert.equal(await fs.readFile(path.join(canonicalRuntime,'src/orchestration/supervisor-worker.ts'),'utf8'),original,'Installed runtime changed');
    report.status='PASS';
}catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
report.endedAt=Date.now();await atomic(path.join(output,'report.json'),report);
console.log(JSON.stringify({status:report.status,output,runId:report.runId,attempts:report.supervisor?.attempts,
    crashRecoveries:report.crashRecoveries?.length,error:report.error}));
