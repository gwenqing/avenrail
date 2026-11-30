import {ndJsonStream,PROTOCOL_VERSION} from '@agentclientprotocol/sdk';
import {Readable,Writable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promptAcp} from './acp.js';
import {modelConnection} from './model-connection.js';
import {openToolBroker} from './tool-broker.js';
import {commandRunner} from '../runtime/command-runner.js';
import {resolveHostExecutable} from '../runtime/executables.js';
import {monitorOwned} from '../runtime/process.js';
import {spawnSupervised} from '../runtime/process-scope.js';
import {armDeadline} from '../runtime/deadline-timer.js';
import {classifyFailure} from './events.js';
import type {NativeRequest,NativeResult} from './types.js';

import {codeBuddyOutput,codeBuddyLaunch,codeBuddyPath,codeBuddyVersion} from './codebuddy.js';

export const openCodeVersion='1.19.6';
export function openCodePath(){return resolveHostExecutable('opencode',process.env.AVENRAIL_OPENCODE_PATH);}

export async function executeOpenCode(input:NativeRequest,backend:'opencode'|'codebuddy'='opencode'):Promise<NativeResult>{
    const result:NativeResult={backend,commandAccess:'current-user',work:input.work,status:'BLOCKED',stopConfirmed:true,transport:backend==='codebuddy'?'headless':'acp'};
    let home:string|undefined,broker:Awaited<ReturnType<typeof openToolBroker>>|undefined;
    let owned:ReturnType<typeof monitorOwned>|undefined;
    const controller=new AbortController(),signal=AbortSignal.any([input.signal,controller.signal]);
    const clear=armDeadline(input.deadline,()=>controller.abort());
    try{
        signal.throwIfAborted();
        if(!input.scoped||!input.scratch||!['read-only','workspace-write'].includes(input.sandbox??''))throw Error(backend+' requires a scoped role and scratch directory');
        if(input.threadId||input.maxBudgetUsd)throw Error(backend+' requires a fresh ACP session and does not support a native USD limit');
        const connection=input.connection&&modelConnection(input.connection);
        if(!connection||!['https://api.deepseek.com','https://api.deepseek.com/v1'].includes(connection.baseUrl))throw Error(backend+' currently requires an explicit DeepSeek API connection');
        const apiKey=process.env[connection.apiKeyEnv];
        if(!apiKey)throw Error('Missing model API key environment variable '+connection.apiKeyEnv);
        const buddy=backend==='codebuddy';
        const executable=buddy?codeBuddyPath():openCodePath();
        const version=spawnSync(executable,['--version'],{encoding:'utf8',timeout:5000});
        if(version.status!==0||version.stdout.trim()!==(buddy?codeBuddyVersion:openCodeVersion))throw Error('Unexpected '+backend+' CLI version');
        await fs.mkdir(input.dir,{recursive:true});
        await fs.writeFile(path.join(input.dir,'version.log'),version.stdout);
        home=await fs.mkdtemp(path.join(tmpdir(),'avenrail-'+backend+'-'));
        // OpenCode loads project configuration from its ACP cwd. Give it an empty
        // private directory. Only the broker sees the actual task workspace.
        const cwd=path.join(home,'session');
        await fs.mkdir(cwd);
        const scratch=input.scratch;
        broker=await openToolBroker({work:input.work,deadline:input.deadline,signal,
            logFile:path.join(input.dir,'tools.jsonl'),createRunner:(toolSignal,onStop)=>{
                const run=commandRunner({work:scratch,taskEnvironment:input.taskEnvironment,
                    readRoots:[input.work,...input.readRoots??[]],denyRoots:[home!],
                    writeRoots:input.sandbox==='read-only'?[scratch]:[input.work,scratch],
                    deadline:()=>input.deadline,signal:toolSignal,onStop,logDir:path.join(input.dir,'tool-commands')});
                return request=>run({...request,network:input.dependencyNetwork?(input.loopback?'task':'dependencies'):input.loopback?'loopback':'none'});
            }});
        const model=input.model??'deepseek-flash';
        const permission={'*':'deny',avenrail_run:'allow'};
        const config={model:'deepseek/'+model,enabled_providers:['deepseek'],provider:{deepseek:{options:{baseURL:connection.baseUrl},models:{[model]:{name:model}}}},
            permission,agent:{build:{permission}},tools:{'*':false,avenrail_run:true},share:'disabled',autoupdate:false,
            mcp:{avenrail:{type:'remote',url:broker.config.url,headers:broker.config.headers,oauth:false}}};
        const launch=buddy?await codeBuddyLaunch(home,model,connection.baseUrl,broker.config):{args:['acp','--pure'],env:{OPENCODE_CONFIG_CONTENT:JSON.stringify(config),OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_PROJECT_CONFIG:'true',OPENCODE_DISABLE_AUTOUPDATE:'true'}};
        const env={PATH:process.env.PATH,HOME:home,LANG:'C.UTF-8',XDG_CONFIG_HOME:path.join(home,'config'),
            XDG_STATE_HOME:path.join(home,'state'),XDG_DATA_HOME:path.join(home,'data'),XDG_CACHE_HOME:path.join(home,'cache'),
            DEEPSEEK_API_KEY:apiKey,...launch.env};
        const prompt=input.prompt+'\nUse '+(buddy?'mcp__avenrail__run':'avenrail_run')+' for every read, edit and command. Its cwd "." denotes '+input.work+
            '. Use absolute paths in argv for authorized evidence and scratch files. Return the final result only.';
        await fs.writeFile(path.join(input.dir,'input.md'),prompt);
        signal.throwIfAborted();
        const child=spawnSupervised(executable,launch.args,{cwd,env,shell:false,detached:true,stdio:['pipe','pipe','pipe']});
        owned=monitorOwned(child);
        child.stderr!.resume();
        child.stdin!.on('error',()=>{});
        let output:string;
        if(buddy){
            output=await codeBuddyOutput(child,prompt,signal);
        }else{
            const receipt={protocolVersion:PROTOCOL_VERSION};
            result.acp=receipt;
            const stream=ndJsonStream(Writable.toWeb(child.stdin!),Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>);
            output=await promptAcp(stream,{cwd,prompt,signal},receipt);
        }
        if(output.includes(apiKey)||output.includes(broker.config.headers.Authorization.slice(7)))throw Error('Sensitive value in agent output');
        result.outputMessage=output;
        result.status='GENERATED';
        await fs.writeFile(path.join(input.dir,'output.txt'),output,{flag:'wx',mode:0o600});
    }catch(error){
        result.status=signal.aborted?(input.signal.aborted?'CANCELLED':'DEADLINE'):'BLOCKED';
        result.error=String(error);
        result.failure=classifyFailure(String(error));
    }finally{
        clear();
        if(owned)result.stopConfirmed=(await owned.stop()).confirmed;
        if(broker){
            const cleanup=await broker.close();result.tools=cleanup;
            result.stopConfirmed=result.stopConfirmed&&cleanup.confirmed;
            if(!cleanup.healthy&&result.status==='GENERATED')result.status='ERROR';
        }
        if(!result.stopConfirmed)result.status='STOP_UNCONFIRMED';
        if(home&&result.stopConfirmed)await fs.rm(home,{recursive:true,force:true});
    }
    await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(result),{mode:0o600});
    return result;
}
