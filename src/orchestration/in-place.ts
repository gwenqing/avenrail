import {execFileSync,spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {runInPlaceTeam} from './in-place-team.js';
import type {NativeRequest} from '../backends/types.js';
import {execute} from '../backends/codex.js';
import {captureInPlaceBrowser} from '../verification/in-place-browser.js';
import {modelId} from '../backends/types.js';
import {atomic} from '../state/atomic.js';
import {inProcessScope} from '../runtime/process-scope.js';
import {acquireLease,assertControlLocation} from '../workspace/workspace.js';
import {digest,fileIdentity} from '../workspace/project.js';

const within=(root:string,file:string)=>file===root||file.startsWith(root+path.sep);
const sensitive=(name:string)=>name.split('/').some(part=>
    ['.git','.runtime','.venv','.ssh','.aws','.gnupg','.npmrc','.netrc','.codex','.agents','.pypirc','node_modules'].includes(part)
    || (part.startsWith('.env') && part!=='.env.example') || /\.(pem|key|p12|pfx)$/i.test(part));

function git(repo:string,...args:string[]){
    return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',repo,...args],
        {encoding:'utf8',maxBuffer:64*1024*1024});
}

// Capture only Git-visible source, including dirty and untracked files. Never follow symlinks.
async function snapshot(repo:string,dest?:string){
    if(dest)await fs.mkdir(dest,{recursive:true});
    const files:Record<string,string>=Object.create(null);
    const names=new Set(git(repo,'ls-files','--cached','--others','--exclude-standard','-z').split('\0').filter(Boolean));
    for(const name of [...names].sort()){
        if(sensitive(name))continue;
        const file=path.join(repo,name);
        const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
        if(!stat)continue;
        if(!stat.isFile()||await fs.realpath(file)!==file)throw Error('Unsupported source entry: '+name);
        const bytes=await fs.readFile(file);
        if(dest){
            const target=path.join(dest,name);
            await fs.mkdir(path.dirname(target),{recursive:true});
            await fs.writeFile(target,bytes,{flag:'wx',mode:stat.mode});
        }
        files[name]=fileIdentity(bytes,stat.mode);
    }
    return digest(JSON.stringify(files));
}

export async function runInPlace(args:string[],data:string,productRoot:string){
    const options=new Map<string,string>();
    for(let i=0;i<args.length;i++){
        const key=args[i];
        if(key==='--in-place'||key==='--five-roles')continue;
        if(!['--repo','--task','--data-dir','--write-dir','--service-url','--model','--max-seconds'].includes(key)
          ||options.has(key)||!args[i+1]||args[i+1].startsWith('--'))throw Error('Unsupported or incomplete in-place option: '+key);
        options.set(key,args[++i]);
    }
    if(!options.has('--repo')||!options.has('--task'))throw Error('In-place execution requires --repo and --task');
    const repo=await fs.realpath(options.get('--repo')!),task=await fs.realpath(options.get('--task')!);
    const writeDir=await fs.realpath(path.resolve(repo,options.get('--write-dir')??'.'));
    const model=options.get('--model'),seconds=Number(options.get('--max-seconds')??1200);
    if(model&&model!=='default')modelId(model);
    if(!Number.isSafeInteger(seconds)||seconds<=0||!Number.isSafeInteger(Date.now()+seconds*1000))throw Error('Invalid time budget');
    if(!within(repo,writeDir)||sensitive(path.relative(repo,writeDir))||!(await fs.stat(writeDir)).isDirectory())throw Error('Invalid write directory');
    if(!within(repo,task)||sensitive(path.relative(repo,task)))throw Error('Task file must be a source file in the project');
    if(within(repo,productRoot)||within(productRoot,repo)||git(repo,'rev-parse','--show-toplevel').trim()!==repo)throw Error('Expected a separate Git project root');
    const service=options.get('--service-url');
    if(service){
        const url=new URL(service);
        if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('Expected a local service URL without credentials');
    }
    if(within(repo,path.resolve(data)))throw Error('Control directory must be outside the project');
    await assertControlLocation(data);
    data=await fs.realpath(data);
    if(within(repo,data)||within(data,repo))throw Error('Overlapping task and control directories');
    const prompt=await fs.readFile(task,'utf8');
    if(!prompt.trim())throw Error('Empty task');
    const id='local-'+randomUUID(),root=path.join(data,'runs',id);
    const gitDir=await fs.realpath(git(repo,'rev-parse','--absolute-git-dir').trim());
    const lockDir=path.join(gitDir,'avenrail-in-place');
    const lease=await acquireLease(data,id);
    let repoLease:Awaited<ReturnType<typeof acquireLease>>|undefined;
    let stopped=true;
    const abort=new AbortController(),cancel=()=>abort.abort();
    const state={id,mode:'in-place',workflow:args.includes('--five-roles')?'five-roles':'single-executor',root,repo,writeDir,service,ownerPid:process.pid,startedAt:Date.now(),
        status:'STARTING',taskHash:digest(prompt),baselineId:'',candidateId:'',browserCapture:undefined as string|undefined,browserError:undefined as string|undefined,stopConfirmed:false,error:''};
    const save=async()=>{await atomic(path.join(root,'run.json'),state);process.stderr.write(JSON.stringify({runId:id,status:state.status,work:repo})+'\n');};
    try{
        await fs.mkdir(lockDir,{recursive:true});
        if(await fs.realpath(lockDir)!==lockDir)throw Error('Unexpected repository lock path');
        repoLease=await acquireLease(lockDir,id);
        process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
        await fs.writeFile(path.join(root,'request.md'),prompt);
        state.baselineId=await snapshot(repo,path.join(root,'baseline'));
        const scratch=path.join(root,'scratch');
        await fs.mkdir(scratch);
        const ignored=git(repo,'ls-files','-oi','--exclude-standard','--directory','-z').split('\0').filter(Boolean);
        const names=git(repo,'ls-files','-co','--exclude-standard','-z').split('\0').filter(Boolean);
        const dependency=(name:string)=>name.split('/').includes('node_modules');
        const generated=(name:string)=>/(^|\/)\.next[^/]*\/$|(^|\/)next-env\.d\.ts$/.test(name);
        const readOnlyRoots=ignored.filter(name=>dependency(name)||generated(name)).map(name=>path.join(repo,name));
        const denyRoots=[gitDir,path.join(repo,'.git'),task,path.join(repo,'.runtime'),
          ...names.filter(sensitive).map(name=>path.join(repo,name)),
          ...ignored.filter(name=>!dependency(name)&&!generated(name)&&!name.endsWith('.tsbuildinfo')).map(name=>path.join(repo,name))];
        state.status='RUNNING';await save();
        stopped=false;
        const request:NativeRequest={work:repo,dir:path.join(root,'executor'),scoped:true,
            writeRoots:[writeDir],readOnlyRoots,denyRoots,scratch,signal:abort.signal,deadline:state.startedAt+seconds*1000,
            taskEnvironment:service?{AVENRAIL_BROWSER_PLAN:path.join(scratch,'browser-plan.json')}:undefined,
            loopback:Boolean(service),model:model==='default'?undefined:model,
            prompt:'Implement the following task directly in the current dirty working tree. Preserve all prior edits. Never reset, stash, clean or commit. Use the installed dependencies. Do not install packages, start or stop services, or change data. Record checks, failures and evidence. '+(service?'Use the existing service '+service+'. For browser screenshots, write a JSON array to $AVENRAIL_BROWSER_PLAN before returning. The CLI launches managed Playwright after you stop. Each entry has path (service-relative), viewport (desktop or mobile), optional theme (light or dark) and optional visibleText to wait for. Maximum 12 entries. It uses fresh anonymous contexts. Report additional interactive or authenticated checks separately. ':'')+'\n\n'+prompt};
        const result=await inProcessScope(repoLease.scope,()=>args.includes('--five-roles')?runInPlaceTeam(request,root,()=>snapshot(repo)):execute(request));
        stopped=result.stopConfirmed;
        state.status=result.status==='GENERATED'?'REVIEW_REQUIRED':result.status;
        state.error=String(result.error||result.failure?.necessaryCondition||'');
        if(stopped){
            state.candidateId=await snapshot(repo,path.join(root,'candidate'));
            if(result.reviewedCandidate && state.candidateId!==result.reviewedCandidate){
                state.status='BLOCKED';state.error='Working tree changed after role review';
            }
            const patch=spawnSync('git',['-c','core.fileMode=true','diff','--binary','--no-ext-diff','--no-textconv','--no-index','--','baseline','candidate'],{cwd:root,maxBuffer:256*1024*1024});
            if(patch.status!==0&&patch.status!==1)throw Error('Could not record working-tree patch');
            await fs.writeFile(path.join(root,'change.patch'),patch.stdout);
            const plan=path.join(scratch,'browser-plan.json');
            if(service&&result.status==='GENERATED'&&await fs.lstat(plan).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;})){
                try{
                    state.browserCapture=await inProcessScope(repoLease.scope,()=>captureInPlaceBrowser(service,plan,path.join(root,'browser'),abort.signal,state.startedAt+seconds*1000));
                }catch(error){state.browserCapture='INCOMPLETE';state.browserError=String(error);}
            }

        }
    }catch(error){state.status='ERROR';state.error=String(error);}
    finally{
        try{await repoLease?.release();stopped=true;}catch(error){stopped=false;state.status='STOP_UNCONFIRMED';state.error=String(error);}
        try{await lease.release();}catch(error){stopped=false;state.status='STOP_UNCONFIRMED';state.error=String(error);}
        state.stopConfirmed=stopped;
        await save();
        process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
    }
    return state;
}
