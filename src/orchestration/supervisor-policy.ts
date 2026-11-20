import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {promises as fs} from 'node:fs';
import {digest,type fileManifest} from '../workspace/project.js';
import {modelId,type BackendId} from '../backends/types.js';

export function supervisorModelSelection(requested:string|null|undefined,previous:any,backend:BackendId,taskModel:string|null) {
    const selected=requested===undefined?
        previous?.modelMode==='selected'&&previous.backend===backend?previous.model:null:requested;
    const model=selected??taskModel;
    if(model!==null)modelId(model);
    return {model,modelMode:selected===null?'follow-task':'selected'};
}

export type SupervisorDecision={
    switchController?:boolean;
    action:'resume'|'repair-runtime'|'needs-input';
    diagnosis:string;
    evidenceRefs:string[];
    nextRequest:string;
    retrySealedPlanId:string;
    repairSuccessMarkers:boolean;
};
export const supervisorSchema={type:'object',additionalProperties:false,
    required:['action','diagnosis','evidenceRefs','nextRequest','retrySealedPlanId','repairSuccessMarkers'],
    properties:{action:{enum:['resume','repair-runtime','needs-input']},diagnosis:{type:'string'},
        evidenceRefs:{type:'array',items:{type:'string'}},nextRequest:{type:'string'},
        retrySealedPlanId:{type:'string'},repairSuccessMarkers:{type:'boolean'}}};

export function supervisorDecision(value:unknown):SupervisorDecision {
    const d=value as SupervisorDecision;
    if(!d||!['resume','repair-runtime','needs-input'].includes(d.action)||
        typeof d.diagnosis!=='string'||!d.diagnosis.trim()||!Array.isArray(d.evidenceRefs)||!d.evidenceRefs.length||
        d.evidenceRefs.some(ref=>typeof ref!=='string'||!ref)||typeof d.nextRequest!=='string'||
        typeof d.retrySealedPlanId!=='string'||typeof d.repairSuccessMarkers!=='boolean'||
        d.retrySealedPlanId&&!/^\d+-\d+$/.test(d.retrySealedPlanId)||
        d.repairSuccessMarkers&&!d.retrySealedPlanId)throw Error('Invalid supervisor decision');
    return d;
}

export async function supervisorEvidenceRefs(refs:string[],work:string,roots:string[]) {
    const allowed=await Promise.all(roots.map(dir=>fs.realpath(dir)));
    for(const ref of refs){
        const file=await fs.realpath(path.resolve(work,ref.replace(/:\d+(?:-\d+)?$/,'')));
        if(!allowed.some(dir=>file===dir||file.startsWith(dir+path.sep)))
            throw Error('Supervisor evidence reference escaped its read scope');
    }
}

/** Diagnosis must inspect stopped task effects, but cannot obtain arbitrary
 * read access from a work path written in a record. Only the canonical durable
 * workspace for this exact run can be added; symlink escapes stay forbidden.
 */
export async function supervisorDiagnosticRoots(runtime:string,attempt:string,data:string,state:any){
    const roots=[runtime,attempt,...state?[state.root]:[]];
    if(!state?.stopConfirmed||typeof state.id!=='string'||path.basename(state.id)!==state.id)return roots;
    const expected=path.join(path.resolve(data),'workspaces',state.id);
    if(typeof state.work!=='string'||path.resolve(state.work)!==expected)return roots;
    try{
        const actual=await fs.realpath(expected);
        if(actual!==path.join(await fs.realpath(data),'workspaces',state.id))
            throw Error('Supervisor workspace identity escaped its durable location');
        roots.push(actual);
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    return roots;
}

const protectedFiles=new Set(['src/backends/model-output.ts','src/backends/model-connection.ts','src/backends/acp.ts','src/backends/backend.ts','src/agents/role-router.ts','src/agents/role-runner.ts','src/runtime/service-tunnel.ts','src/runtime/service-runner.ts','src/runtime/executables.ts','src/acceptance/acceptance.ts','src/acceptance/coverage.ts','src/state/run-store.ts','src/workspace/project.ts',
    'src/acceptance/scope-audit.ts','src/delivery/delivery.ts','src/delivery/review-bundle.ts','src/verification/check-command.ts','src/cli/replay.ts','src/agents/implementation-handoff.ts','src/acceptance/plan-preflight.ts',
    'src/runtime/permissions.ts','src/runtime/isolation.ts','src/runtime/command-runner.ts','src/verification/verification-tools.ts',
    'src/verification/offline-browser.ts','src/verification/pixel-assertions.ts','src/runtime/offline-browser-launch.sh','src/runtime/playwright-seccomp.json','runtime/offline-browser.Dockerfile',
    'src/runtime/process.ts','src/runtime/process-scope.ts','src/runtime/process-supervisor.py','src/workspace/workspace.ts',
    'src/runtime/task-environment.ts','src/agents/native-tools.ts','src/acceptance/success-marker.ts']);

/** Repairs can change orchestration, while enforcement code and existing tests are fixed. */
export function runtimeRepairChanges(before:Awaited<ReturnType<typeof fileManifest>>,after:Awaited<ReturnType<typeof fileManifest>>) {
    const changed=[...new Set([...Object.keys(before),...Object.keys(after)])].filter(file=>before[file]!==after[file]);
    if(!changed.length)throw Error('Runtime repair did not change source');
    for(const file of changed){
        const source=file.startsWith('src/')&&file.endsWith('.ts')&&!protectedFiles.has(file)&&
            !path.basename(file).startsWith('supervisor');
        const regression=!before[file]&&/^tests\/integration\/supervisor-regression-[\w-]+\.test\.ts$/.test(file);
        if((!source&&!regression)||!after[file])throw Error('Runtime repair touched protected file: '+file);
    }
    return changed;
}

/** New log paths and timestamps do not count as a changed failure. */
export function supervisorFailureSignature(state:any,error?:string) {
    const clean=(s:unknown)=>String(s??'').replace(/(?:\/[^\s"',;:]+)+/g,'<path>').replace(/\b\d{10,}\b/g,'<time>');
    const latest=state?.history?.at(-1)?.result;
    return digest(JSON.stringify({candidate:state?.candidateId,status:state?.status,
        error:clean(error??state?.error),category:state?.lastRoleFailure?.category,
        rejected:latest?.rejected,observations:latest?.observations?.filter((o:any)=>o.status!=='PASS')
            .map((o:any)=>({method:o.method,status:o.status,failureKind:o.failureKind,error:clean(o.error)}))}));
}

export function preserveSupervisorScope(record:any,state:any) {
    if(!state)return;
    const scope=digest(state.originalRequest??'');
    if(record.originalRequestDigest&&record.originalRequestDigest!==scope)throw Error('Supervisor task scope changed');
    record.originalRequestDigest=scope;
    const requirements=state.acceptanceContract?.requirements??[];
    for(const old of record.requirements??[]){
        if(!isDeepStrictEqual(old,requirements.find((r:any)=>r.id===old.id)))throw Error('Supervisor requirement changed: '+old.id);
    }
    if(requirements.length)record.requirements=requirements;
}
