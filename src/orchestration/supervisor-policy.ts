import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {promises as fs} from 'node:fs';
import {digest,type fileManifest} from '../workspace/project.js';
import {modelId,type BackendId} from '../backends/types.js';
import {failedWaypoint} from './recovery.js';
import {operatorEvidenceDigests} from '../state/operator-observations.js';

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
    properties:{action:{type:'string',enum:['resume','repair-runtime','needs-input']},diagnosis:{type:'string'},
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

export async function supervisorEvidenceRefs(refs:string[],work:string,roots:string[],type:'any'|'file'='any') {
    const allowed=await Promise.all(roots.map(dir=>fs.realpath(dir)));
    const checked:string[]=[];
    for(const ref of refs){
        const suffix=ref.match(/:\d+(?:-\d+)?$/)?.[0]??'';
        const file=await fs.realpath(path.resolve(work,suffix?ref.slice(0,-suffix.length):ref));
        if(!allowed.some(dir=>file===dir||file.startsWith(dir+path.sep)))
            throw Error('Supervisor evidence reference escaped its read scope');
        if(type==='file'&&!(await fs.stat(file)).isFile())throw Error('Cite an evidence file, not a directory');
        checked.push(file+suffix);
    }
    return checked;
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

const protectedFiles=new Set(['src/orchestration/crash-recovery.ts','src/backends/model-output.ts','src/backends/model-connection.ts','src/backends/acp.ts','src/backends/backend.ts','src/agents/role-router.ts','src/agents/role-runner.ts','src/runtime/service-tunnel.ts','src/runtime/service-runner.ts','src/runtime/executables.ts','src/acceptance/acceptance.ts','src/acceptance/coverage.ts','src/acceptance/coverage-recovery.ts','src/acceptance/review-evidence.ts','src/state/run-store.ts','src/workspace/project.ts',
    'src/acceptance/scope-audit.ts','src/delivery/delivery.ts','src/delivery/review-bundle.ts','src/verification/check-command.ts','src/cli/replay.ts','src/agents/implementation-handoff.ts','src/acceptance/plan-preflight.ts',
    'src/state/checkpoint.ts','src/backends/codex.ts','src/backends/claude.ts','src/backends/opencode.ts','src/backends/codebuddy.ts','src/runtime/permissions.ts','src/runtime/isolation.ts','src/runtime/command-runner.ts','src/verification/verification-tools.ts',
    'src/verification/browser-evidence.ts','src/verification/browser-step-preflight.ts','src/verification/failed-paths.ts','src/verification/offline-browser.ts','src/verification/pixel-assertions.ts','src/runtime/offline-browser-launch.sh','src/runtime/playwright-seccomp.json','runtime/offline-browser.Dockerfile',
    'src/runtime/process.ts','src/runtime/process-scope.ts','src/runtime/process-supervisor.py','src/workspace/workspace.ts',
    'src/runtime/task-environment.ts','src/agents/native-tools.ts','src/acceptance/plan-artifact.ts','src/acceptance/success-marker.ts','src/delivery/repository-patch.ts','src/runtime/interpreters.ts']);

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

// Paths to generated logs, invocation IDs and timestamps are not task outcomes.
function stableFailureText(value:unknown){
    return String(value??'').replace(/(?:\/[^\s"',;:]+)+/g,'<path>')
        .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi,'<id>')
        .replace(/\b\d{4}-\d\d-\d\dT[\d:.Z-]+/g,'<time>').replace(/\b\d{10,}\b/g,'<time>');
}

export function supervisorFailureSignature(state:any,error?:string) {
    const outcomes=new Set<string>();
    const contract=state?.acceptanceContract?.digest;
    function collect(report:any){
        for(const o of report?.observations??[]){
            if(!contract||o.contractDigest!==contract||o.candidateId!==state.candidateId||!o.required||!o.requirementIds?.length)continue;
            const failed=o.observations?.find((step:any)=>['FAIL','ERROR'].includes(step.status));
            const http=o.method==='http'&&o.status!=='PASS'?o.observations?.findLast((s:any)=>typeof s.url==='string'&&typeof s.status==='number'):undefined;
            outcomes.add(JSON.stringify([[...o.requirementIds].sort(),o.evidenceKind,o.method,o.status,o.failureKind,
                o.exit?.code,o.exit?.signal,failedWaypoint(o),failed?.actual===undefined?undefined:stableFailureText(JSON.stringify(failed.actual)),
                http?[http.method,URL.canParse(http.url)?new URL(http.url).pathname:undefined,http.status]:undefined]));
        }
    }
    for(const entry of state?.history??[])collect(entry.result);
    collect(state?.verification);
    const latest=state?.history?.at(-1)?.result;
    const recovery=latest?.recovery;
    const rejected=latest?.rejected?.map((reason:string)=>stableFailureText(recovery?reason.split(': ',1)[0]:reason));
    const failure=state?.lastRoleFailure,message=String(state?.error||error||'');
    const roleError=failure&&message.startsWith(`${failure.role} ${failure.status} [${failure.category}]:`);
    return digest(JSON.stringify({candidate:state?.candidateId,contract,environment:state?.planEnvironment,
        status:state?.status,error:roleError?failure.nativeFailure?.code:stableFailureText(message),role:failure?.role,
        category:failure?.category,configuration:state?.configurationBlock?.requestKey,
        rejected:[...new Set(rejected)].sort(),recovery:recovery&&[recovery.kind,[...recovery.requirementIds??[]].sort()],
        outcomes:[...outcomes].sort(),
        observations:operatorEvidenceDigests(state)}));
}

/** Model prose and a new draft path cannot turn a rejected repair into new evidence. */
export function repairFailureSignature(error:unknown,check?:any){
    if(!check){
        const message=String(error).split('Independent runtime repair review rejected:')[0];
        return digest(message!==String(error)?'independent-review-rejected':stableFailureText(message));
    }
    const output=[check.stdout,check.stderr].flatMap(stream=>[
        ...(stream?.failures??[]).map((failure:string)=>{
            const [name,...details]=failure.split('\n');
            return [name.replace(/^not ok \d+ - /,''),...details.filter(line=>/^\s*(code|actual|expected|operator):/.test(line))]
                .map(stableFailureText).join('\n');
        }),
        ...(stream?.tail??'').split('\n').filter((line:string)=>/error TS\d+:/.test(line)).map(stableFailureText)
    ]);
    return digest(JSON.stringify([check.argv?.includes('--test')?'test':'build',check.exit?.code,check.exit?.signal,check.timedOut,[...new Set(output)].sort()]));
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
