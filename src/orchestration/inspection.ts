import {acceptanceEntryPoints} from '../acceptance/acceptance.js';
import {currentCoverageReview} from '../acceptance/coverage.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';

/** The inspect action reads project files. Host prerequisites come only from CLI-owned observations. */
export const inspectScope='inspect inventories the current project and reads selected project files. A path in the request cannot redirect it to host caches, browser installations, other snapshots or control logs. Read granted evidence references directly.';

/** A controller can request one previously unread, bounded file in the current manifest. */
export function inspectableFiles(facts:{files:Record<string,string>;contents?:Record<string,string>;sizes?:Record<string,number>},history:any[]){
    const unread=new Set(Object.keys(facts.files).filter(name=>!Object.hasOwn(facts.contents??{},name)&&
        (facts.sizes?.[name]??0)<=32768));
    for(const entry of history){
        if(entry.decision?.kind!=='inspect')continue;
        for(const name of Object.keys(entry.result?.contents??{})){
            if(facts.files[name]===entry.result.files?.[name])unread.delete(name);
        }
    }
    return unread;
}

export function inspectionRepeated(state:any){
    const history=state.history??[];
    const previous=history.at(-2),last=history.at(-1);
    if(previous?.decision?.kind!=='inspect'||last?.decision?.kind!=='inspect')return false;
    const a=previous.result,b=last.result;
    return !!a?.files&&!!b?.files&&isDeepStrictEqual(a.files,b.files)&&isDeepStrictEqual(a.contents,b.contents)&&
        isDeepStrictEqual(a.runtime,b.runtime)&&isDeepStrictEqual(b.files,state.checkpointManifest);
}

/** A later verified host probe is counterevidence to a host-wide outage, not a verdict on the failed role. */
export function toolPreflightEvidence(calls:any[]=[]){
    let failed,verified;
    for(const call of calls){
        if(call.backend!=='codex')continue;
        if(call.failure?.category==='TOOL_CONFIGURATION'){failed=call;verified=undefined;}
        else if(failed&&call.toolConfiguration?.effectiveInventoryVerified===true)verified=call;
    }
    if(!failed)return;
    return {role:failed.role,failedCall:failed.dir,probes:failed.toolConfiguration?.probes,
        laterVerifiedCall:verified?.dir,laterVerifiedRole:verified?.role,
        nextStep:verified?'A later scoped call verified the host inventory. Retry the missing operation through its normal role using its own fresh preflight. Retain earlier failed checks and request new evidence.':
            'Read the host preflight receipt. A scoped agent sees external MCP tools disabled by design. An empty agent resource list supplies no host diagnostic.'};
}

export async function runtimeInspection(state:any,root:string){
    const recovery=currentCoverageReview(state)?.recovery;
    const capabilities={inspectScope,coverageRecovery:recovery?{kind:recovery.kind,nextAction:recovery.nextAction,
        reasons:recovery.reasons?.slice(0,4).map((reason:string)=>reason.slice(0,450))}:undefined,toolPreflight:toolPreflightEvidence(state.calls),downloads:state.installDependencies===true?'registries enabled':'offline',
        managedChecks:['command','http','browser','semantic'],acceptanceEntryPoints,
        browserEvidence:'Use a managed browser for real interactions. An offline file page can call its own existing __namespace.method with JSON arguments via setupFixture before real input. A dependent command can read its fresh named captureText observations via a separate {browserEvidence:ID} argument.',repeatInspection:inspectionRepeated(state)};
    const h=state.history?.findLast((item:any)=>item.decision?.kind==='verify');
    if(!state.candidateId||state.installDependencies||h?.decision.candidateId!==state.candidateId||h.result?.status!=='ERROR')return capabilities;
    const r=h.result;
    if(r.environment&&r.environment!==state.planEnvironment)return capabilities;
    let log=r.dependencyFailure?.code==='ENOTCACHED'&&r.dependencyFailure.command==='npm-ci'?r.dependencyFailure.stderrFile:undefined;
    // Prior runs recorded the native preparation failure and stderr reference as one string.
    if(!log&&typeof r.error==='string'&&r.error.startsWith('Error: npm-ci failed (offline):')&&/^npm (?:error|ERR!) code ENOTCACHED\s*$/im.test(r.error))
        log=r.error.match(/ Evidence: ([^\r\n]+)$/)?.[1];
    if(typeof log!=='string'||!path.isAbsolute(log))return capabilities;
    const relative=path.relative(root,log);
    const match=/^verifications\/(\d+-\d+)\/dependency-logs\/[a-f0-9-]+\/stderr\.log$/.exec(relative);
    if(!match||Number(match[1].split('-')[0])!==h.revision)return capabilities;
    const base=await fs.realpath(root);
    const stderrRef=path.join(base,relative),planRef=path.join(base,'verifications',match[1],'plan.json');
    try{
        if(await fs.realpath(stderrRef)!==stderrRef||await fs.realpath(planRef)!==planRef)return capabilities;
        const plan=JSON.parse(await fs.readFile(planRef,'utf8'));
        if(plan.candidateId!==state.candidateId||plan.contractDigest!==state.acceptanceContract?.digest)return capabilities;
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return capabilities;throw error;}
    const {chromium}=await import('playwright');
    const executable=chromium.executablePath();
    const executablePresent=await fs.access(executable,fs.constants.X_OK).then(()=>true,e=>{
        if(e.code!=='ENOENT'&&e.code!=='EACCES')throw e;return false;
    });
    return {...capabilities,preparation:{verificationId:match[1],candidateId:state.candidateId,phase:'before-checks',command:'npm ci --offline',
        code:'ENOTCACHED',stderrRef,planRef,nativeChromium:{executable,executablePresent,launchTested:false},
        nextStep:'The actual offline install already tested cache usability. Inspecting the project cannot test it again. If a project test-only dependency causes this failure, delegate a portable, offline-capable implementation of the same requested replay/check, preserving all assertions and artifacts. The CLI can run managed browser checks independently of project npm packages. If the dependency is essential with no authorized alternative, ask for the specific missing prerequisite. Reverify after the candidate or prerequisite changes.'}};
}
