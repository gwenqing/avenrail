import {promises as fs} from 'node:fs';
import path from 'node:path';
import {execute} from '../backends/codex.js';
import type {NativeRequest,NativeResult} from '../backends/types.js';
import {atomic} from '../state/atomic.js';

const duties = {
    supervisor: 'Set the supervision criteria and identify external blockers. On subsequent visits inspect the verification and review findings. End your report with exactly REVISE for actionable gaps, or HANDOFF when only human decisions or unavailable external resources remain or the candidate is ready for human review.',
    controller: 'Inspect the current project and prior findings. Plan concrete work against the task and give the executor priorities and acceptance checks.',
    executor: 'Implement the task in the current directory. Address the controller plan and any outstanding review findings. Report changed files, tests and remaining gaps.',
    verifier: 'Independently inspect the current implementation and exercise available checks. Report actual evidence and remaining gaps for each acceptance criterion.',
    reviewer: 'Review the current implementation, verification evidence, regressions and requirement coverage. Identify specific actionable fixes and distinguish external blockers.'
};
type Role = keyof typeof duties;

export async function runInPlaceTeam(input:NativeRequest,root:string,identify:()=>Promise<string>,run:typeof execute=execute):Promise<NativeResult>{
    const history:Partial<Record<Role,string>>={};
    let sequence=0;
    let candidate=await identify();
    async function call(role:Role):Promise<NativeResult>{
        if(input.signal.aborted || Date.now()>=input.deadline)
            return {status:input.signal.aborted?'CANCELLED':'DEADLINE',stopConfirmed:true,work:input.work};
        const dir=path.join(root,'calls',String(++sequence).padStart(3,'0')+'-'+role);
        await fs.mkdir(dir,{recursive:true});
        const scratch=role==='executor'?input.scratch:path.join(dir,'scratch');
        if(role!=='executor')await fs.mkdir(scratch!);
        const handoffs=Object.entries(history).map(([name,report])=>name+' report:\n'+report).join('\n\n');
        const route={sequence,role,model:input.model,work:input.work,deadline:input.deadline,candidate};
        await atomic(path.join(dir,'route.json'),route);
        process.stderr.write(JSON.stringify(route)+'\n');
        const result=await run({...input,dir,scratch,sandbox:role==='executor'?'workspace-write':'read-only',
            taskEnvironment:role==='executor'?input.taskEnvironment:undefined,
            prompt:input.prompt+'\n\nCurrent role: '+role+'. '+duties[role]+'\nOnly the executor may edit the project. Preserve existing work.\n\n'+handoffs});
        if(result.status!=='GENERATED'||!result.stopConfirmed)return result;
        const observed=await identify();
        if(role!=='executor'&&observed!==candidate)return {...result,status:'BLOCKED',error:'Working tree changed during read-only review'};
        candidate=observed;
        const stream=await fs.readFile(path.join(dir,'stdout.jsonl'),'utf8');
        const messages=stream.trim().split('\n').map(line=>JSON.parse(line))
            .filter(event=>event.type==='item.completed'&&event.item?.type==='agent_message');
        const report=messages.at(-1)?.item.text;
        if(typeof report!=='string'||!report.trim())return {...result,status:'BLOCKED',error:'Missing role report: '+role};
        await fs.writeFile(path.join(dir,'handoff.md'),report);
        history[role]=report.slice(-16000);
        return result;
    }
    let result=await call('supervisor');
    while(result.status==='GENERATED'&&result.stopConfirmed){
        for(const role of ['controller','executor','verifier','reviewer','supervisor'] as const){
            result=await call(role);
            if(result.status!=='GENERATED'||!result.stopConfirmed)return result;
        }
        const decision=history.supervisor?.trim().split('\n').at(-1)?.trim();
        if(decision==='HANDOFF')return {...result,reviewedCandidate:candidate};
        if(decision!=='REVISE')return {...result,status:'BLOCKED',error:'Missing final supervisor disposition'};
    }
    return result;
}
