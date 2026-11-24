import type {ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {resolveHostExecutable} from '../runtime/executables.js';

export const codeBuddyVersion='2.185.0';
export function codeBuddyPath(){return resolveHostExecutable('codebuddy',process.env.AVENRAIL_CODEBUDDY_PATH);}

export async function codeBuddyLaunch(home:string,model:string,baseUrl:string,broker:{url:string;headers:Record<string,string>}){
    const configDir=path.join(home,'.codebuddy');
    await fs.mkdir(configDir,{mode:0o700});
    const url=baseUrl.replace(/\/v1$/,'')+'/v1/chat/completions';
    const models={models:[{id:model,name:model,vendor:'DeepSeek',url,apiKey:'${DEEPSEEK_API_KEY}',
        supportsToolCall:true,maxInputTokens:128000,maxOutputTokens:8192}],availableModels:[model]};
    await fs.writeFile(path.join(configDir,'models.json'),JSON.stringify(models),{mode:0o600});
    const mcp=path.join(home,'mcp.json');
    await fs.writeFile(mcp,JSON.stringify({mcpServers:{avenrail:{type:'http',...broker}}}),{mode:0o600});
    return {args:['--print','--output-format','json','--model',model,'--tools','','--allowedTools','mcp__avenrail__run','--strict-mcp-config',
        '--mcp-config',mcp,'--no-session-persistence'],env:{CODEBUDDY_MODEL:model,CODEBUDDY_SMALL_FAST_MODEL:model,
        CODEBUDDY_BIG_SLOW_MODEL:model,CODEBUDDY_CODE_SUBAGENT_MODEL:model,CODEBUDDY_REPL_ENABLED:'0',
        CODEBUDDY_DEFER_TOOL_LOADING:'0',CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'}};
}

export async function codeBuddyOutput(child:ChildProcess,prompt:string,signal:AbortSignal){
    const chunks:Buffer[]=[];
    let size=0;
    const closed=once(child,'close',{signal});
    const collect=async()=>{
        for await(const chunk of child.stdout!){
            size+=chunk.length;
            if(size>16*1024*1024)throw Error('CodeBuddy output exceeds 16 MiB');
            chunks.push(Buffer.from(chunk));
        }
    };
    child.stdin!.end(prompt);
    const [[code]]=await Promise.all([closed,collect()]);
    if(code!==0)throw Error('CodeBuddy exited with code '+code);
    return codeBuddyFinalResult(Buffer.concat(chunks).toString('utf8'));
}

export function codeBuddyFinalResult(raw:string):string{
    const events:unknown=JSON.parse(raw);
    if(!Array.isArray(events))throw Error('Invalid CodeBuddy event list');
    const reply=events.at(-1);
    if(events.filter(event=>event?.type==='result').length!==1 || reply?.type!=='result' ||
        reply.subtype!=='success' || reply.is_error!==false || typeof reply.result!=='string')
        throw Error('CodeBuddy returned no successful final result');
    return reply.result;
}
