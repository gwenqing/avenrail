import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import type {AgentBackend,NativeRequest,NativeResult} from '../backends/types.js';
import {validateAssignedPlan,type AcceptanceContract} from '../acceptance/acceptance.js';
import {planReuseBlockers,readablePlanSources} from '../acceptance/plan-reuse.js';
import {copySnapshot,digest,fileManifest} from '../workspace/project.js';
import {roleLimitSeconds} from './role-limits.js';
import {codexOutput} from '../backends/output.js';
import {unwrapDecisionOutput} from '../orchestration/decision-schema.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomic } from '../state/atomic.js';
import { type FragmentReceipt, collectPlanFragments, readBoundedArtifact, readFragmentArchive, readPlanArtifact } from '../acceptance/plan-artifact.js';
import type { Metrics } from '../state/runtime-metrics.js';
export type RolePreparation = {
    root: string;
    work: string;
    project: string;
    index: number;
    role: string;
    prompt: string;
    sandbox: 'read-only' | 'workspace-write';
    outputSchema?: object;
    threadId?: string;
    planSchema: object;
    fragmentScope?:string;
    priorPlanFragments?:FragmentReceipt;
    draftBinding?:{candidateId:string;contract:AcceptanceContract;original:string;environment:string;intentDigest?:string};
    deadline: number;
    model?: string;
    roleSeconds: {
        controller: number;
        executor: number;
        verifier: number;
    };
    signal: AbortSignal;
    metrics: Metrics;
    taskEnvironment?: Record<string,string>;
    connection?:NativeRequest['connection'];
    maxBudgetUsd?:number;
    dependencyNetwork?:boolean;
    readRoots?:string[];
};
export function verifierFragmentScope(candidateId:string,contractDigest:string,environment:string,intentDigest?:string){
    return digest(JSON.stringify([candidateId,contractDigest,environment,...(intentDigest?[intentDigest]:[])]));
}
export function planRequirementIds(schema:any):string[]{
    const variants=schema?.properties?.checks?.items?.anyOf??[];
    return [...new Set<string>(variants.flatMap((v:any)=>v.properties?.requirementIds?.items?.enum??[]))];
}
function sameAssignment(left:unknown,right:string[]){
    return Array.isArray(left)&&left.length===right.length&&new Set(left).size===right.length&&right.every(id=>left.includes(id));
}
function dependencyOrder(checks:any[]){
    const pending=checks.map((check,index)=>({check,file:'item-recovered-'+(index+1)+'.json'}));
    const ordered:typeof pending=[],ready=new Set<string>();
    while(pending.length){
        const i=pending.findIndex(({check})=>check.dependsOn===undefined||
            Array.isArray(check.dependsOn)&&check.dependsOn.every((id:string)=>ready.has(id)));
        if(i<0)return;
        const [item]=pending.splice(i,1);
        ready.add(item.check.id);ordered.push(item);
    }
    return ordered;
}
// Preserve recovered files on collisions. Only an explicitly confirmed manifest can leave scratch as a submitted plan.
async function restoreFragments(task:RolePreparation,scratch:string,ids:string[],snapshot:string){
    const receipt=task.priorPlanFragments;
    if(!receipt||!task.fragmentScope||receipt.scope!==task.fragmentScope)return;
    const partial=receipt.status==='UNACCEPTED_FRAGMENTS';
    if(!partial&&(receipt.status!=='UNACCEPTED_DRAFT'||!sameAssignment(receipt.requirementIds,ids)))return;
    const name=partial?'unaccepted-plan-fragments.json':'unaccepted-plan-draft.json',parent=path.dirname(receipt.path);
    if(path.dirname(parent)!==path.join(task.root,'calls')||!/^\d+-verifier$/.test(path.basename(parent))||path.basename(receipt.path)!==name)return;
    const realParent=await fs.realpath(parent).catch(()=>undefined);
    if(realParent!==path.join(await fs.realpath(task.root),'calls',path.basename(parent)))return;
    const bytes=await readFragmentArchive(parent,name).catch(()=>undefined);
    if(bytes===undefined||digest(bytes)!==receipt.digest)return;
    const archive=JSON.parse(bytes);
    if(!Array.isArray(archive?.checks)||partial&&(archive.scope!==receipt.scope||archive.candidateId!==receipt.candidateId))return;
    if(!(await fs.lstat(scratch)).isDirectory())throw Error('Invalid verifier scratch directory');
    const seed=async(name:string,data:string)=>{
        try{await fs.writeFile(path.join(scratch,name),data,{flag:'wx',mode:0o600});return true;}
        catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;return false;}
    };
    let allSeeded=true;
    for(const [i,check] of archive.checks.entries()){
        if(!Array.isArray(check?.requirementIds)||!check.requirementIds.length||!check.requirementIds.every((id:string)=>ids.includes(id))){
            allSeeded=false;continue;
        }
        if(!await seed('item-recovered-'+(i+1)+'.json',JSON.stringify(check)))allSeeded=false;
    }
    if(partial)for(const [name,code] of Object.entries(archive.sources)){
        if(/^check-[\w.-]+$/.test(name)&&typeof code==='string')await seed(name,code);
    }
    const recovered={restored:true,prefilledDigest:undefined as string|undefined},binding=task.draftBinding;
    if(!allSeeded||!binding||binding.candidateId!==receipt.candidateId||!sameAssignment(receipt.requirementIds,ids)||
        partial&&!sameAssignment(archive.requirementIds,ids)||
        verifierFragmentScope(binding.candidateId,binding.contract.digest,binding.environment,binding.intentDigest)!==receipt.scope)return recovered;
    const ordered=dependencyOrder(archive.checks);
    if(!ordered)return recovered;
    const plan=partial?{contractDigest:binding.contract.digest,coverage:'Recovered checks for '+ids.join(', '),reuseGuards:[]}:archive;
    const expanded={...plan,checks:ordered.map(item=>item.check)};
    try{validateAssignedPlan(expanded,binding.contract,binding.original,ids);}catch{return recovered;}
    if(planReuseBlockers(expanded.checks,[task.root,task.work]).length)return recovered;
    const files=await fileManifest(snapshot);
    if(digest(JSON.stringify(files))!==receipt.candidateId)return recovered;
    const refs=readablePlanSources(expanded,files);
    if(!refs)return recovered;
    if(partial)expanded.reuseGuards=refs.sort();
    const definition=JSON.stringify(expanded);
    if(Buffer.byteLength(definition)>2*1024*1024)return recovered;
    const manifest={...expanded,checks:ordered.map(item=>({checkFile:item.file}))};
    if(await seed('plan.json',JSON.stringify(manifest)))recovered.prefilledDigest=digest(definition);
    return recovered;
}

// Parse the data argument before publishing the plan. It is never executable code.
export const planWriteProgram='JSON.parse(process.argv[2]);require("fs").writeFileSync(process.argv[1],process.argv[2])';
let draftChecker:Promise<string>|undefined;
function bundledDraftChecker(){
    if(!draftChecker){
        const moduleFile=fileURLToPath(import.meta.url);
        const entry=path.resolve(path.dirname(moduleFile),'../acceptance/draft-check'+path.extname(moduleFile));
        const esbuild:typeof import('esbuild')=createRequire(import.meta.url)('esbuild');
        draftChecker=esbuild.build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false})
            .then(result=>result.outputFiles[0].text).catch(error=>{draftChecker=undefined;throw error;});
    }
    return draftChecker;
}
const browserHandoffFile='browser-handoff.json';
const browserHandoffReason='BROWSER_ENVIRONMENT_UNAVAILABLE';

async function executeWithBrowserHandoff(backend:AgentBackend,request:NativeRequest,scratch:string){
    const handoff=new AbortController();
    let reading=false,finished=false;
    const timer=setInterval(async()=>{
        if(reading||finished||request.signal.aborted||handoff.signal.aborted||Date.now()>=request.deadline)return;
        reading=true;
        try{
            const marker=JSON.parse(await readBoundedArtifact(scratch,browserHandoffFile,256));
            if(!finished&&!request.signal.aborted&&Date.now()<request.deadline&&
                marker?.reason===browserHandoffReason&&Object.keys(marker).length===1)handoff.abort();
        }catch{/* The marker may be absent or still being written. */}
        finally{reading=false;}
    },250);
    try{
        const result=await backend.execute({...request,signal:AbortSignal.any([request.signal,handoff.signal])});
        if(handoff.signal.aborted&&!request.signal.aborted&&Date.now()<request.deadline&&
            result.stopConfirmed&&(result.status==='CANCELLED'||result.status==='GENERATED')){
            const report={reason:browserHandoffReason,origin:'executor-reported',nativeStatus:result.status};
            const rawRef=path.join(request.dir,browserHandoffFile);
            await atomic(rawRef,report);
            return {...result,status:'HANDED_OFF',browserHandoff:{...report,rawRef}};
        }
        return result;
    }finally{finished=true;clearInterval(timer);}
}
/** Transport and scratch files only: this module never publishes run status or verification. */
type SupervisorPreparation = Pick<RolePreparation,
    'work'|'prompt'|'sandbox'|'outputSchema'|'deadline'|'model'|'signal'|'maxBudgetUsd'|'connection'> & {
    role: 'supervisor';
    directory: string;
    readRoots: string[];
};
export function roleResponseSchema(role:string,schema?:object){
    if(role==='verifier')return { type: 'object', additionalProperties: false, required: ['planFile'], properties: { planFile: { type: 'string', enum: ['plan.json'] } } };
    return schema;
}
export async function prepareRoleCall(input: RolePreparation | SupervisorPreparation) {
    const { work, role, sandbox, deadline, signal } = input;
    let prompt = input.prompt;
    const task = 'root' in input ? input : undefined;
    const supervisor = 'directory' in input ? input : undefined;
    const outputSchema=roleResponseSchema(role,input.outputSchema);
    const dir = 'directory' in input ? input.directory : path.join(input.root, 'calls', input.index + '-' + role);
    await fs.mkdir(path.dirname(dir), {recursive:true});
    await fs.mkdir(dir, {recursive:Boolean(supervisor)});
    let schemaFile: string | undefined;
    if (outputSchema) {
        schemaFile = path.join(dir, 'schema.json');
        await atomic(schemaFile, outputSchema);
        prompt = 'Complete the role work below, then return one JSON object matching this schema, without Markdown fences or commentary.\n' + JSON.stringify(outputSchema) + '\n' + prompt;
    }
    const snapshot = task && sandbox === 'read-only';
    const writer = task && role === 'executor' && sandbox === 'workspace-write';
    const modelWork = snapshot ? path.join(task.root, 'inputs', String(task.index)) : writer ? task.project : work;
    await fs.mkdir(modelWork, { recursive: true });
    if (snapshot) {
        const sourceRoot = path.join(modelWork, 'project');
        await task.metrics.measure('snapshot', 'role-input', () => copySnapshot(task.project, sourceRoot));
        prompt = 'Read-only project snapshot: ' + JSON.stringify(sourceRoot) +
            '. Open source files using this absolute directory. Your shell may start in empty scratch; listing the current directory does not inspect this snapshot. Return source citations relative to the snapshot.\n' + prompt;
    }
    if (writer) {
        prompt = 'Your current working directory is the captured project root ' + JSON.stringify(modelWork) +
            '. Resolve all product paths relative to this directory. A reference to project/ in a task handoff denotes this root.\n' + prompt;
    }
    // Supervisor tools keep HOME/TMPDIR under the manifest-excluded runtime directory.
    const scratch = task ? path.join(writer || task.readRoots ? task.root : work, 'model-scratch', String(task.index)) : path.join(work,'.local','supervisor-scratch');
    await fs.mkdir(scratch, { recursive: true });
    const limitSeconds = task && deadline !== Infinity ? roleLimitSeconds(role,task.roleSeconds) : null;
    const requirementIds=role==='verifier'?planRequirementIds(task?.planSchema):[];
    const readRoots=[...(supervisor?.readRoots??task?.readRoots??(snapshot?[task!.root]:[]))];
    if(writer)prompt+='\nBROWSER HANDOFF: Avenrail owns managed browser verification. If a local browser cannot launch or is denied by the environment, stop local browser setup and retries. Finish writing the intended candidate and preserve any requested test harness. Then submit the candidate for managed verification by writing exactly '+JSON.stringify({reason:browserHandoffReason})+' to '+JSON.stringify(path.join(scratch,browserHandoffFile))+'. Write this marker last. The runtime will stop this call, seal the files and continue normal independent verification. Report actual product failures separately.';
    let prefilledDigest:string|undefined;
    if(role==='verifier'&&task){
        const sourceRoot=path.join(modelWork,'project');
        readRoots.push(sourceRoot);
        const schemaRef=path.join(dir,'plan-schema.json');
        await atomic(schemaRef,task.planSchema);
        const recovered=await restoreFragments(task,scratch,requirementIds,sourceRoot);
        prefilledDigest=recovered?.prefilledDigest;
        if(task.draftBinding){
            await fs.writeFile(path.join(scratch,'draft-check.mjs'),await bundledDraftChecker(),{flag:'wx'});
            await atomic(path.join(scratch,'draft-assignment.json'),{contract:task.draftBinding.contract,original:task.draftBinding.original,requirementIds});
            prompt+='\nBefore confirming, run node ./draft-check.mjs in verifier scratch. It uses the host manifest reader and assigned-plan validator without executing checks. Fix only the named file or field, retain the other item files and rerun in this call.';
        }
        prompt+='\nPLAN TRANSPORT: Your working directory is '+scratch+'. Here, save each ready check immediately as item-<name>.json. Each item is one check object. '+
            'Finish by writing plan.json with coverage, contractDigest, reuseGuards and checks in execution order, e.g. [{"checkFile":"item-first.json"}]. '+
            'reuseGuards is an array of existing candidate-relative file paths, or [] when no guard is needed. Inline checks also work. The full expanded schema is at '+schemaRef+'. Supply each check ID, requirement IDs and quote, source references, evidence kind, assertion (subject/exercise/expected), required flag, method, positive timeoutMs and method inputs. '+
            'For a Node program in check-name.js, use ["node","-e",{"sourceFile":"check-name.js"}]. The runtime embeds the source as one argument. The scratch filename must start with check-. To consume a browser trace, append the literal string "{browserEvidence:CHECK_ID}" after the sourceFile argument and include CHECK_ID in dependsOn. '+
            'Use a structured writer or serialize the object as data in a separate argv argument. With node -e the writer is '+JSON.stringify(planWriteProgram)+'. '+
            'Only construct and inspect drafts. The runtime runs the checks after confirming the manifest. Use managed browser steps for browser interactions. '+
            (prefilledDigest?'The runtime prefilled plan.json from unconfirmed checks for this exact assignment. Independently review the checks, sources and expected behavior, then explicitly confirm the manifest if complete or edit it before confirming. ':recovered?.restored?'Review the recovered item-recovered-*.json and check-* files already in scratch against this assignment before using them. ':'')+
            'Return only {"planFile":"plan.json"}.';
        if(!readRoots.includes(task.root))readRoots.push(schemaRef);
    }
    const request = { connection:input.connection,maxBudgetUsd:input.maxBudgetUsd, model:input.model, dependencyNetwork:task?.dependencyNetwork,taskEnvironment:task?.taskEnvironment, work: role==='verifier'&&snapshot?scratch:modelWork, dir, prompt,
        sandbox, threadId:task?.threadId, readRoots, scratch: supervisor || snapshot || writer ? scratch : undefined, scoped: true, loopback: role === 'executor', schema: schemaFile, deadline: limitSeconds === null ? deadline : Math.min(deadline, Date.now() + 1000 * limitSeconds), signal: signal };
    function execute(backend:AgentBackend, timing:Pick<NativeRequest,'signal'|'deadline'> = request) {
        const bounded={...request,signal:timing.signal,deadline:Math.min(request.deadline,timing.deadline)};
        return writer?executeWithBrowserHandoff(backend,bounded,scratch):backend.execute(bounded);
    }
    return { dir, modelWork, scratch, role, request, limitSeconds, execute,prefilledDigest,prefilledReceipt:prefilledDigest?task?.priorPlanFragments:undefined,fragmentScope:task?.fragmentScope,requirementIds };
}
export type PreparedRole = Awaited<ReturnType<typeof prepareRoleCall>>;
export async function collectRoleDraft(prepared: PreparedRole, r: NativeResult, candidateId: string) {
    const { role, scratch, dir } = prepared;
    if (role === 'verifier' && r.stopConfirmed===true) {
        r.planCandidateId = candidateId;
        const draft=await readPlanArtifact(scratch,{planFile:'plan.json'}).catch(()=>undefined);
        const unchanged=draft!==undefined&&prepared.prefilledDigest===digest(draft);
        if(unchanged&&prepared.prefilledReceipt?.status==='UNACCEPTED_DRAFT'){
            r.planDraft=prepared.prefilledReceipt;
            return;
        }
        if(draft===undefined||unchanged){
            const fragments=await collectPlanFragments(scratch);
            if(!fragments.checks.length&&!Object.keys(fragments.sources).length)return;
            const scope=prepared.fragmentScope??'',requirementIds=prepared.requirementIds;
            const archive=JSON.stringify({candidateId,scope,requirementIds,...fragments});
            const ref=path.join(dir,'unaccepted-plan-fragments.json');
            await fs.writeFile(ref,archive,{flag:'wx',mode:0o600});
            r.planFragments={candidateId,scope,requirementIds,path:ref,digest:digest(archive),status:'UNACCEPTED_FRAGMENTS',
                checks:fragments.checks.length,sources:Object.keys(fragments.sources).length};
            return;
        }
        const draftRef = path.join(dir, 'unaccepted-plan-draft.json');
        await fs.writeFile(draftRef, draft, { flag: 'wx' });
        r.planDraft = { candidateId, scope:prepared.fragmentScope,requirementIds:prepared.requirementIds,digest:digest(draft),path: draftRef, status: 'UNACCEPTED_DRAFT', meaning: 'Planning only, never executed or counted as verification; next verifier must review and confirm a new sealed plan.' };
    }
}
export async function readRoleOutput(prepared: PreparedRole, normalizedMessage?: string) {
    const { role, scratch, dir } = prepared;
    // Optional fallback preserves the existing internal helper API; new backends supply normalized output.
    const raw = normalizedMessage ?? codexOutput(await fs.readFile(path.join(dir, 'stdout.jsonl'), 'utf8'));
    const fenced = prepared.request.schema && /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(raw);
    const finalMessage = fenced ? fenced[1] : raw;
    if (role === 'verifier') {
        const plan = await readPlanArtifact(scratch, JSON.parse(finalMessage));
        await fs.writeFile(path.join(dir, 'plan-artifact.json'), plan, { flag: 'wx' });
        return plan;
    }
    return role.startsWith('controller')?unwrapDecisionOutput(finalMessage):finalMessage;
}
