import {isDeepStrictEqual} from 'node:util';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {bindObservation,validateAssignedPlan,type AcceptanceContract} from '../acceptance/acceptance.js';
import {digest} from '../workspace/project.js';

export type GroupReceipt={id:string;sha256:string};
export type GroupExecution={
    candidateId:string;verificationId:string;environment:string;contractDigest:string;
    requirementIds:string[];plan:any;planDigest:string;observations:any[];
    unchanged:boolean;repositoryPatchSha256?:string;
};

export function groupReceiptFile(dir:string,id:string){
    if(!/^group-[a-f0-9-]{36}$/.test(id))throw Error('Invalid execution group ID');
    return path.join(dir,'groups',id,'receipt.json');
}

export async function collectGroupEvidence(input:{dir:string;receipts:GroupReceipt[];candidateId:string;verificationId:string;
    environment:string;contract:AcceptanceContract;original:string;plan:any;planDigest:string}){
    const {dir,receipts,candidateId,verificationId,environment,contract,original,plan,planDigest}=input;
    if(!Array.isArray(receipts)||receipts.length<2||new Set(receipts.map(g=>g.id)).size!==receipts.length)
        throw Error('Missing or duplicate execution group receipts');
    const observed:any[]=[],definitions:any[]=[],platform:any[]=[];
    let originalInput:any;
    const covered=new Set<string>(),checkIds=new Set<string>(),patchDigests=new Set<string>();
    let unchanged=true;
    for(const ref of receipts){
        const bytes=await fs.readFile(groupReceiptFile(dir,ref.id),'utf8');
        if(digest(bytes)!==ref.sha256)throw Error('Execution group receipt changed: '+ref.id);
        const group:GroupExecution=JSON.parse(bytes);
        if(group.candidateId!==candidateId||group.verificationId!==verificationId||group.environment!==environment||
            group.contractDigest!==contract.digest||group.planDigest!==validateAssignedPlan(group.plan,contract,original,group.requirementIds))
            throw Error('Execution group binding differs: '+ref.id);
        for(const id of group.requirementIds){
            if(covered.has(id))throw Error('Requirement assigned to multiple execution groups: '+id);
            covered.add(id);
        }
        const byCheck=new Map(group.plan.checks.map((c:any)=>[c.id,c]));
        const seen=new Set<string>();
        for(const o of group.observations){
            if(o.method==='platform'||o.check==='source-integrity'&&!byCheck.has(o.check)){
                if(o.status!=='PASS')platform.push(o);
                else if(o.check==='original-input-integrity')originalInput=o;
                continue;
            }
            const check:any=byCheck.get(o.check);
            if(!check||seen.has(o.check)||o.candidateId!==candidateId||o.verificationId!==verificationId||
                o.contractDigest!==contract.digest||o.planDigest!==group.planDigest||o.method!==check.method||
                o.required!==check.required||o.evidenceKind!==check.evidenceKind||
                !isDeepStrictEqual(o.requirementIds,check.requirementIds)||!isDeepStrictEqual(o.assertion,check.assertion))
                throw Error('Invalid execution group observation: '+o.check);
            seen.add(o.check);
            observed.push({...bindObservation(o,check,contract,planDigest,candidateId,verificationId),
                executionGroup:{id:ref.id,planDigest:group.planDigest}});
        }
        if(seen.size!==byCheck.size)throw Error('Incomplete execution group observations: '+ref.id);
        for(const check of group.plan.checks){
            if(checkIds.has(check.id))throw Error('Duplicate check across execution groups: '+check.id);
            checkIds.add(check.id);
            definitions.push(check);
        }
        if(group.repositoryPatchSha256)patchDigests.add(group.repositoryPatchSha256);
        unchanged&&=group.unchanged===true;
    }
    if(covered.size!==contract.requirements.length||!isDeepStrictEqual(definitions,JSON.parse(JSON.stringify(plan.checks)))||patchDigests.size>1)
        throw Error('Execution groups differ from the sealed complete plan');
    return {observations:[...observed,...platform,...(originalInput?[originalInput]:[])],unchanged,repositoryPatchSha256:[...patchDigests][0]};
}

export async function verifyGroupEvidence(input:{dir:string;plan:any;report:any;environment:string;contract:AcceptanceContract;original:string}){
    const {plan,report}=input;
    if(plan.executionGroups===undefined&&report.executionGroups===undefined)return;
    if(!isDeepStrictEqual(plan.executionGroups,report.executionGroups))throw Error('Execution group index differs from the sealed plan');
    const assembled=await collectGroupEvidence({...input,receipts:plan.executionGroups,candidateId:report.candidateId,
        verificationId:report.verificationId,planDigest:report.planDigest});
    const checkIds=new Set(plan.checks.map((c:any)=>c.id));
    const actual=report.observations.filter((o:any)=>checkIds.has(o.check));
    const expected=assembled.observations.filter(o=>checkIds.has(o.check));
    if(!isDeepStrictEqual(actual,expected)||!assembled.unchanged||assembled.observations.some(o=>o.required!==false&&o.status!=='PASS')||
        assembled.repositoryPatchSha256!==report.repositoryPatchSha256)throw Error('Formal evidence differs from confirmed execution groups');
}
