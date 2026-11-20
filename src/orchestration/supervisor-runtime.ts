import {newRouter,routeBinding,beginRoute,switchRoute,recordRouteEvent,writerDidNotAct,serviceFault} from '../agents/role-router.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {getBackend} from '../backends/backend.js';
import {prepareRoleCall,readRoleOutput} from '../agents/role-runner.js';
import type {BackendId} from '../backends/types.js';
import {spawnSupervised} from '../runtime/process-scope.js';
import {monitorOwned} from '../runtime/process.js';
import {fileManifest,sameFiles} from '../workspace/project.js';
import {runtimeRepairChanges} from './supervisor-policy.js';
import {atomic} from './run.js';
import {watchSupervisorCall} from './supervisor-watchdog.js';

export const canonicalRuntime=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
type SupervisorSwitch={id:string;kind:string;from:ReturnType<typeof routeBinding>;to:ReturnType<typeof routeBinding>;category:string;receipt:string};
type RoutingContext={pending:{pendingSupervisorSwitch?:SupervisorSwitch};router:ReturnType<typeof newRouter>;state:any;root:string;save:()=>Promise<void>};
export type SupervisorAgentInput={
    connection?:import('../backends/model-connection.js').ModelConnection;
    directory:string;work:string;readRoots:string[];prompt:string;schema:object;
    model?:string|null;backend:BackendId;deadline:number;signal:AbortSignal;write?:boolean;
    routing?:RoutingContext;callKind?:string;repairWriter?:BackendId;repairProvider?:string;
    stallMs?:number;maxMs?:number;
};
export async function supervisorAgent(input:SupervisorAgentInput) {
    const attempts=[],ctx=input.routing,kind=input.callKind??'supervisor-diagnosis';
    async function settlePendingSwitch(){
        const event=ctx?.pending.pendingSupervisorSwitch;
        if(!ctx||!event)return;
        await recordRouteEvent(ctx.root,ctx.router,'switch',event);
        switchRoute(ctx.router,event.to,true);
        delete ctx.pending.pendingSupervisorSwitch;await ctx.save();
    }
    await settlePendingSwitch();
    let route=ctx?routeBinding(ctx.router,kind,{environment:Boolean(ctx.state.environment?.names?.length),repairWriter:input.repairWriter,repairProvider:input.repairProvider}):undefined;
    // Each configured binding is tried at most once. Legacy read-only calls retain their retry.
    for(let attempt=1;attempt<=2;attempt++){
        input.signal.throwIfAborted();
        const dir=attempt===1?input.directory:path.join(input.directory,'retry-'+attempt);
        const before=ctx&&input.write?await fileManifest(input.work):undefined;
        const backend=getBackend(route?.backend??input.backend);
        const identity=ctx&&route?beginRoute(ctx.router,route,ctx.state):undefined;
        if(ctx&&identity){
            await recordRouteEvent(ctx.root,ctx.router,'call',identity);
            await ctx.save();
        }
        const prepared=await prepareRoleCall({role:'supervisor', directory:dir, work:input.work,
            prompt:input.prompt, connection:route?.connection?ctx?.router.policy.connections?.[route.connection]:input.connection,maxBudgetUsd:route?.maxBudgetUsd, outputSchema:input.schema, model:route?route.model:input.model??undefined,
            deadline:input.deadline, signal:input.signal, readRoots:input.readRoots,
            sandbox:input.write?'workspace-write':'read-only'});
        const {result,reason,receipt}=await watchSupervisorCall(prepared.request,timing=>prepared.execute(backend,timing),
            {stallMs:input.stallMs??900000,maxMs:input.maxMs??2700000});
        const category=(result.failure as {category?:string}|undefined)?.category;
        if(identity&&result.backend!==identity.backend)throw Error('Supervisor backend identity mismatch');
        attempts.push({route:identity,transport:result.transport,acp:result.acp,attempt,directory:dir,status:result.status,reportedCostUsd:result.reportedCostUsd,usage:result.usage,category,reason,receipt,stopConfirmed:result.stopConfirmed});
        await atomic(path.join(input.directory,'attempts.json'),attempts);
        if(!reason&&result.status==='GENERATED')return JSON.parse(await readRoleOutput(prepared,result.outputMessage));
        if(ctx&&route){
            if(reason||!['BLOCKED','ERROR'].includes(result.status)||!serviceFault(category)||!result.stopConfirmed||before&&(!writerDidNotAct(result)||!sameFiles(before,await fileManifest(input.work))))throw Error('Supervisor route stopped: '+(reason??category??result.status));
            const next=routeBinding(ctx.router,kind,{position:route.index+1,environment:Boolean(ctx.state.environment?.names?.length),repairWriter:input.repairWriter,repairProvider:input.repairProvider});
            ctx.pending.pendingSupervisorSwitch={id:identity!.id,kind,from:route,to:next,category:category!,receipt};
            await ctx.save();await settlePendingSwitch();route=next;continue;
        }
        const retryable=reason==='execution-stall'||reason==='call-deadline'||category==='NETWORK';
        if(attempt===1&&!input.write&&retryable&&Date.now()<input.deadline)continue;
        throw Error('Supervisor model '+(reason??category??result.status)+'; inspect '+receipt);
    }
    throw Error('Supervisor retry limit reached');
}

/** A candidate runtime is private to this supervised task. The installed runtime is read-only. */
export async function copySupervisorRuntime(source:string,destination:string) {
    await fs.mkdir(destination,{recursive:true});
    for(const entry of ['src','tests','scripts','package.json','package-lock.json','tsconfig.json']) {
        await fs.cp(path.join(source,entry),path.join(destination,entry),{recursive:true,
            filter:async file=>{
                if((await fs.lstat(file)).isSymbolicLink())throw Error('Runtime source contains a symbolic link: '+file);
                return true;
            }});
    }
    const dependencies=await fs.realpath(path.join(source,'node_modules'));
    await fs.symlink(dependencies,path.join(destination,'node_modules'),'dir');
}

export async function runtimeDependencies(runtime:string,expected?:string) {
    const link=path.join(runtime,'node_modules');
    if(!(await fs.lstat(link)).isSymbolicLink())throw Error('Runtime dependencies must retain their trusted read-only link');
    const actual=await fs.realpath(link);
    if(expected&&actual!==expected)throw Error('Runtime dependency link changed');
    return actual;
}

export async function repairSupervisorRuntime(input:{
    connection?:SupervisorAgentInput['connection'];
    routing?:RoutingContext;source:string;directory:string;runRoot?:string;diagnosis:string;model?:string|null;
    backend:BackendId;deadline:number;signal:AbortSignal;additionalReadRoots?:string[];stallMs?:number;maxMs?:number;
}) {
    const runtime=path.join(input.directory,'runtime');
    await copySupervisorRuntime(input.source,runtime);
    const dependencies=await runtimeDependencies(runtime);
    const before=await fileManifest(runtime);
    const roots=[...input.routing?[path.join(input.source,'src'),path.join(input.source,'tests')]:[input.source],...input.runRoot?[input.runRoot]:[],...input.additionalReadRoots??[]];
    const result=await supervisorAgent({directory:path.join(input.directory,'repair'),routing:input.routing,callKind:'supervisor-repair',work:runtime,readRoots:roots,
        connection:input.connection,model:input.model,backend:input.backend,deadline:input.deadline,signal:input.signal,write:true,stallMs:input.stallMs,maxMs:input.maxMs,
        schema:{type:'object',additionalProperties:false,required:['summary','evidencePaths'],
            properties:{summary:{type:'string'},evidencePaths:{type:'array',items:{type:'string'}}}},
        prompt:`Repair the Avenrail runtime defect supported by these observations: ${input.diagnosis}.
You may edit the isolated runtime in your current directory. Inspect original source and run records read-only.
Do not change the requested application, control records, original task scope, success criteria, evidence or recorded results.
Enforcement files, supervisor modules, existing tests, package files and process/credential boundaries are protected.
Change orchestration or transport code only. New regression tests may use tests/integration/supervisor-regression-NAME.test.ts.
Preserve actual command/browser execution, independent coverage and publication gates. Never bypass failures.
Do not start services, access credentials, install packages or replay task operations. The platform runs the existing build and test suite.
HOME and TMPDIR point to reserved .local scratch. Keep all generated caches there. Inspect the full failure evidence from earlier repair attempts before choosing a different patch; a local regression passing does not establish compatibility with the baseline suite.
Return the repair summary in Simplified Chinese and exact source paths supporting it.`});
    const after=await fileManifest(runtime);
    await runtimeDependencies(runtime,dependencies);
    const changed=runtimeRepairChanges(before,after);
    const repairCall=input.routing?(JSON.parse(await fs.readFile(path.join(input.directory,'repair','attempts.json'),'utf8')).at(-1)).route:undefined;
    const review=await supervisorAgent({directory:path.join(input.directory,'review'),routing:input.routing,callKind:'supervisor-review',
        repairWriter:repairCall?.backend,repairProvider:repairCall?.provider,
        work:path.join(input.directory,'review-work'),readRoots:[...roots,runtime],
        connection:input.connection,model:input.model,backend:input.backend,deadline:input.deadline,signal:input.signal,stallMs:input.stallMs,maxMs:input.maxMs,
        schema:{type:'object',additionalProperties:false,required:['approved','reason'],
            properties:{approved:{type:'boolean'},reason:{type:'string'}}},
        prompt:`Independently review this isolated Avenrail runtime repair before platform tests execute it.
Original runtime: ${input.source}. Candidate runtime: ${runtime}. Changed files: ${JSON.stringify(changed)}.
Diagnosis: ${input.diagnosis}. Read the actual changed source and any new regression tests against their originals.
Reject success shortcuts, weakened checks, permission expansion, hidden result edits, removed assertions or
changes unsupported by the recorded defect. Existing tests, package files and enforcement code are hash-protected.
After approval the platform runs fixed build/test commands in its normal host test environment with a clean
credential-free environment. Baseline tests exercise loopback services and kernel process ownership.
Judge whether the patch is suitable to execute and fixes the defect while preserving verification gates.
No result is yet certified. Return approved only with concrete supporting reasons.`});
    if(review.approved!==true)throw Error('Independent runtime repair review rejected: '+review.reason);
    await runtimeDependencies(runtime,dependencies);
    if(!sameFiles(after,await fileManifest(runtime)))throw Error('Reviewed runtime source changed');
    const testWork=path.join(input.directory,'test-work');await fs.mkdir(testWork);
    const checks=[];
    const tests=Object.keys(after).filter(file=>/^tests\/(?:unit|integration)\/[^/]+\.test\.ts$/.test(file)).sort();
    if(!tests.length)throw Error('Runtime repair has no baseline tests');
    for(const argv of [[process.execPath,path.join(dependencies,'typescript/bin/tsc'),'--outDir',path.join(testWork,'lib')],
        [process.execPath,'--import',path.join(dependencies,'tsx/dist/loader.mjs'),'--test','--test-concurrency=1',...tests]]) {
        const checked=await runRuntimeBaselineCheck({argv,runtime,work:testWork,
            log: path.join(input.directory,'test-logs',String(checks.length)),deadline:input.deadline,signal:input.signal});
        checks.push(checked);
        await atomic(path.join(input.directory,'checks.json'),checks);
        if(checked.status!=='PASS'){
            const failure=await runtimeCheckFailure(checked);
            await atomic(path.join(input.directory,'check-failure.json'),failure);
            throw Error('Runtime repair failed existing checks: '+JSON.stringify(failure));
        }
    }
    if(!sameFiles(after,await fileManifest(runtime)))throw Error('Runtime source changed during validation');
    await runtimeDependencies(runtime,dependencies);
    await fs.cp(path.join(testWork,'lib'),path.join(runtime,'lib'),{recursive:true});
    const approval={status:'PASS',source:input.source,runtime,dependencies,changed,manifest:await fileManifest(runtime),checks,
        summary:result.summary,review,...repairCall?{repairCall,reviewCall:JSON.parse(await fs.readFile(path.join(input.directory,'review','attempts.json'),'utf8')).at(-1).route}:{},approvedAt:Date.now()};
    await atomic(path.join(input.directory,'approval.json'),approval);
    return approval;
}

/** Bounded raw diagnostics travel to the next repair, not just a directory name. */
export async function runtimeCheckFailure(check:{argv:string[];exit:unknown;timedOut:boolean;stdoutFile:string;stderrFile:string}){
    const excerpt=async(file:string)=>{
        const handle=await fs.open(file,'r');
        try{
            const {size}=await handle.stat();
            const head=Buffer.alloc(Math.min(size,65536));await handle.read(head,0,head.length,0);
            const lines=head.toString('utf8').split('\n'),failures:string[]=[];
            for(let i=0;i<lines.length&&failures.length<4;i++)if(/^not ok\b/.test(lines[i]))failures.push(lines.slice(i,i+28).join('\n'));
            const tail=Buffer.alloc(Math.min(size,8192));await handle.read(tail,0,tail.length,Math.max(0,size-tail.length));
            return {file,bytes:size,failures,tail:tail.toString('utf8')};
        }finally{await handle.close();}
    };
    return {argv:check.argv,exit:check.exit,timedOut:check.timedOut,stdout:await excerpt(check.stdoutFile),stderr:await excerpt(check.stderrFile)};
}

/** Fixed platform checks run with the same host capabilities as npm test, after review and source guards. */
export async function runRuntimeBaselineCheck(input:{argv:string[];runtime:string;work:string;log:string;deadline:number;signal:AbortSignal}) {
    input.signal.throwIfAborted();
    await fs.mkdir(input.log,{recursive:true});
    const stdoutFile=path.join(input.log,'stdout.log'),stderrFile=path.join(input.log,'stderr.log');
    const out=await fs.open(stdoutFile,'wx',0o600),err=await fs.open(stderrFile,'wx',0o600);
    const env={PATH:process.env.PATH,HOME:input.work,TMPDIR:input.work,LANG:'en_US.UTF-8',TZ:process.env.TZ??'UTC',
        GIT_CEILING_DIRECTORIES:input.work,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',npm_config_update_notifier:'false'};
    const child=spawnSupervised(input.argv[0],input.argv.slice(1),{cwd:input.runtime,env,detached:true,stdio:['ignore',out.fd,err.fd]});
    const owned=monitorOwned(child);let timedOut=false;
    const stop=()=>{void owned.stop();};
    const timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,Math.min(180000,input.deadline-Date.now())));
    input.signal.addEventListener('abort',stop,{once:true});
    if(input.signal.aborted)stop();
    try{
        await owned.close;
        const cleanup=await owned.stop();
        return {argv:input.argv,status:cleanup.confirmed&&cleanup.exit.code===0&&!timedOut&&!input.signal.aborted?'PASS':'FAIL',
            exit:cleanup.exit,stopConfirmed:cleanup.confirmed,timedOut,stdoutFile,stderrFile};
    }finally{
        clearTimeout(timer);input.signal.removeEventListener('abort',stop);
        const cleanup=await owned.stop();await out.close();await err.close();
        if(!cleanup.confirmed)throw Error('STOP_UNCONFIRMED: runtime baseline checks');
    }
}
