import {coverageEnvironmentConflicts, coverageIdentity} from '../acceptance/coverage.js';
import path from 'node:path';
import {atomic} from '../state/atomic.js';

export function historicalReports(state:any,verificationId:string){
    return state.history.filter((entry:any)=>entry.result?.candidateId===state.candidateId&&
        entry.result.verificationId&&entry.result.verificationId!==verificationId).map((entry:any)=>entry.result);
}
export async function checkCoverageEnvironment(state:any,root:string,report:any,plan:any,priorReports:any[],planRecords=state.planRecords){
    const conflicts=coverageEnvironmentConflicts(plan,report,priorReports,state.planEnvironment,planRecords);
    if(!conflicts.length)return;
    const rawRef=path.join(root,'verifications',report.verificationId,'coverage-environment-block.json');
    const block={...coverageIdentity(report),rawRef,conflicts};
    await atomic(rawRef,block);
    state.coverageEnvironmentBlock=block;
    throw Error('Coverage blocked: historical failures and current verification lack matching recorded execution environments. See '+rawRef);
}
