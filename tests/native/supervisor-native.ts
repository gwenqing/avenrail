/** Explicit real-model recovery check. The injected failure is confined to a private runtime copy. */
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
const output=path.resolve(option('output',path.join(canonicalRuntime,'runtime-data','supervisor-native-'+Date.now())));
await fs.mkdir(output,{recursive:false});
const initial=path.join(output,'initial-runtime');
await copySupervisorRuntime(canonicalRuntime,initial);
await fs.cp(path.join(canonicalRuntime,'lib'),path.join(initial,'lib'),{recursive:true});
const file=path.join(initial,'src/orchestration/decision-context.ts');
const original=await fs.readFile(file,'utf8');
const correct='const files = Object.keys(facts.files ?? {});';
assert(original.includes(correct));
// Reproduce a runtime-only schema-navigation bug after the original task has been recorded.
await fs.writeFile(file,original.replace(correct,'const files = Object.keys(facts.project.files);'));
const report:any={kind:'REAL_MODEL_SUPERVISOR_RECOVERY_WITH_INJECTED_RUNTIME_DEFECT',startedAt:Date.now(),
    model:option('model','gpt-6-luna'),fault:'decision-context incorrectly reads facts.project.files',
    runtime:initial,scope:'One new library task and one isolated deliberate runtime fault. This is not a broad autonomy benchmark.'};
try{
    const state=await runSupervised({prompt:'Create index.mjs exporting sum(values). Sum a finite numeric array, return 0 for empty input, and preserve the input array. Include brief usage instructions. No dependencies. Actually verify mixed positive/negative, empty and unchanged-input cases.',
        model:report.model,supervisorModel:report.model,executor:'codex',unlimited:true,maxSeconds:1200,
        dataDir:path.join(output,'records'),onRecorded:id=>{console.log('Native supervised task '+id);}},
        {runtimeRoot:initial});
    Object.assign(report,{status:state.status,runId:state.id,delivery:state.delivery,
        supervisor:state.supervision,runRoot:state.root});
    assert.equal(state.status,'SUCCESS');
    assert(state.supervision.repairs.length>=1,'The injected runtime defect must be repaired by the supervisor');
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
    assert.equal(await fs.readFile(path.join(canonicalRuntime,'src/orchestration/decision-context.ts'),'utf8'),original,'Installed runtime changed');
    report.status='PASS';
}catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
report.endedAt=Date.now();await atomic(path.join(output,'report.json'),report);
console.log(JSON.stringify({status:report.status,output,runId:report.runId,repairs:report.supervisor?.repairs?.length,error:report.error}));
