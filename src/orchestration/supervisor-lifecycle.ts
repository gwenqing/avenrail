import path from 'node:path';
import {promises as fs} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import type {newRouter} from '../agents/role-router.js';
import type {ModelConnection} from '../backends/model-connection.js';
import type {BackendId} from '../backends/types.js';
import type {SupervisorSwitch} from './supervisor-runtime.js';

export type SupervisorEvent={at:number;action:string;reason:string;adviceRef?:string};
type Phase='starting'|'running'|'waiting-input'|'needs-input'|'recovering'|'diagnosing'|'repairing-runtime'|'stopped'|
    'no-new-evidence'|'delivered'|'archived-runtime-blocked'|'coverage-environment-blocked'|'host-preflight'|'role-review-unavailable'|'supervisor-error';
export type SupervisorRecord={
    id:string;runId:string;startedAt:number;endedAt?:number;ownerSession:string;runtime:string;
    status:'RUNNING'|'SUCCESS'|'NEEDS_INPUT'|'NEEDS_ATTENTION'|'CANCELLED'|'DEADLINE'|'BUDGET_EXHAUSTED'|'STOP_UNCONFIRMED';
    phase:Phase;attempts:number;events:SupervisorEvent[];repairs:{at:number;approval:string}[];
    model:string|null;backend:BackendId;modelMode:string;stallSeconds:number;milestoneSeconds:number;deadline:number|null;
    routing?:ReturnType<typeof newRouter>;connection?:ModelConnection;pendingSupervisorSwitch?:SupervisorSwitch;
    waiting?:{since:number;reason:string;seen:string[];recheckAt?:number};wakeObservations?:string[];
    fingerprint?:string;unchangedFailure?:number;noProgress?:{previous:string;current:string;stateSignature?:string;runtimeVersion?:string};
    recoveryEvidence?:Record<string,string>;coverageRecoveryRequests?:string[];preflightRecoveries?:string[];
    roleReviewFailure?:{call:string;ref:string};error?:string;recoveryVerificationId?:string;
};

export async function waitForSupervisorInput(runRoot:string,record:SupervisorRecord,signal:AbortSignal,
    save:()=>Promise<void>,event:(action:string,reason:string)=>Promise<void>) {
    const waiting=record.waiting;
    if(!waiting)throw Error('Missing supervisor waiting record');
    const inbox=path.join(runRoot,'operator-observations','inbox');
    record.status='NEEDS_INPUT';record.phase='waiting-input';await save();
    while(!signal.aborted){
        const names:string[]=await fs.readdir(inbox).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
        const fresh=names.filter(name=>name.endsWith('.json')&&!waiting.seen.includes(name));
        if(fresh.length||waiting.recheckAt&&Date.now()>=waiting.recheckAt){
            record.wakeObservations=[...new Set([...(record.wakeObservations??[]),...fresh])];
            delete record.waiting;delete record.error;record.status='RUNNING';record.phase='recovering';
            if(fresh.length)await event('input-received','收到新的任务现场说明，原任务将重新核实并继续。');
            else await event('provider-recheck','暂时性服务故障的等待时间已到，将在原预算内重新检查。');
            break;
        }
        await delay(1000,undefined,{signal}).catch(()=>{});
    }
}
