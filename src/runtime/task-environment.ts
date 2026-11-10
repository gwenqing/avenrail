import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';

const forbidden=/^(?:PATH|HOME|TMPDIR|SHELL|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|CODEX_.*|OPENAI_.*|ANTHROPIC_.*|AVENRAIL_.*)$/;
/** Explicit task configuration only. Never inherit the host's model credentials. */
export async function loadTaskEnvironment(file?:string) {
 const values:Record<string,string>={};
 if(file){
  const stat=await fs.stat(file);if(!stat.isFile()||stat.size>65536)throw Error('Task environment file must be a file <=64 KiB');
  for(const line of (await fs.readFile(file,'utf8')).split(/\r?\n/)){
   if(!line.trim()||line.trim().startsWith('#'))continue;
   const match=/^\s*([A-Z_][A-Z0-9_]*)\s*=(.*)$/.exec(line);
   if(!match||forbidden.test(match[1]))throw Error('Invalid or reserved task environment name');
   let value=match[2].trim();if(value.startsWith('"')&&value.endsWith('"'))value=JSON.parse(value);else if(value.startsWith("'")&&value.endsWith("'"))value=value.slice(1,-1);
   if(value.includes('\0'))throw Error('Invalid task environment value');values[match[1]]=value;
  }
 }
 return {values,names:Object.keys(values).sort(),digest:createHash('sha256').update(JSON.stringify(values)).digest('hex')};
}
