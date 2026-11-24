import {acpBackend,nativeRoleBinding} from './acp.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {execute as executeCodex} from './codex.js';
import {executeClaude} from './claude.js';
import {codexOutput} from './output.js';
import {backendId,type AgentBackend,type BackendId} from './types.js';
export function getBackend(name:BackendId):AgentBackend {
  backendId(name);
  if(name==='codebuddy')return acpBackend(nativeRoleBinding(name,async request=>(await import('./opencode.js')).executeOpenCode(request,name)));
  if(name==='opencode')return {id:name,execute:async request=>(await import('./opencode.js')).executeOpenCode(request,name)};
  if(name==='claude')return acpBackend(nativeRoleBinding(name,executeClaude));
  return acpBackend(nativeRoleBinding(name,async request=>{
    const result=await executeCodex(request);
    result.backend='codex';
    if(result.status==='GENERATED'){
      try{result.outputMessage=codexOutput(await fs.readFile(path.join(request.dir,'stdout.jsonl'),'utf8'));}
      catch(error){result.status='ERROR';result.error=String(error);}
    }
    return result;
  }));
}
