import path from 'node:path';
import {commandRunner} from './command-runner.js';

// These are discovery probes, not an allowlist of programs an acceptance check may use.
const probes:Record<string,string[]>={node:['--version'],python3:['--version'],python:['--version'],ruby:['--version'],
 pypy3:['--version'],perl:['-v'],php:['-v'],zsh:['--version'],bash:['--version'],sh:['-c','exit 0'],deno:['--version'],bun:['--version'],lua:['-v'],Rscript:['--version'],pwsh:['-NoProfile','-Version']};
export type InterpreterInventory={available:{command:string;executable:string}[];unavailable:string[];managedPython:string|null};

const discover=`
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const [definitions,managed,excludedRoots]=JSON.parse(process.argv[1]);
const dirs=(process.env.PATH||'').split(path.delimiter).filter(dir=>path.isAbsolute(dir));
const excluded=excludedRoots.filter(Boolean).map(root=>fs.realpathSync(root));
const isExcluded=file=>excluded.some(root=>file===root||file.startsWith(root+path.sep));
const available=[],unavailable=[];
function probe(name,file,args){
 const child=spawnSync(file,args,{stdio:'ignore',timeout:2000,killSignal:'SIGKILL'});
 if(child.status!==0)return false;
 available.push({command:name,executable:file});return true;
}
for(const [name,args] of Object.entries(definitions)){
 const file=dirs.map(dir=>path.join(dir,name)).find(p=>{try{fs.accessSync(p,fs.constants.X_OK);return fs.statSync(p).isFile();}catch{return false;}});
 if(!file||isExcluded(fs.realpathSync(file))||!probe(name,file,args))unavailable.push(name);
}
const venv=managed&&probe(managed,path.resolve(managed),['-I','-S','-c','pass'])?managed:null;
console.log(JSON.stringify({available,unavailable,managedPython:venv}));`;

export async function discoverInterpreters(input:{work:string;project:string;logDir:string;managedPython:boolean;inputRepository?:string;
 deadline:number;signal:AbortSignal;onStop:(confirmed:boolean)=>void}):Promise<InterpreterInventory>{
 const run=commandRunner({work:input.work,logDir:input.logDir,deadline:()=>input.deadline,signal:input.signal,onStop:input.onStop});
 const result=await run({argv:[process.execPath,'-e',discover,JSON.stringify([input.managedPython?{}:probes,input.managedPython?'.runtime/venv/bin/python':null,[input.work,input.inputRepository]])],
  cwd:input.project,network:'none',timeoutMs:35000});
 if(result.timedOut||result.exit.code!==0)throw Error('Interpreter discovery failed in the verification workspace. Evidence: '+result.stderrFile);
 return JSON.parse(result.stdout);
}

/** Reject known missing interpreters at plan construction, before executing any check. */
export function validatePlanInterpreters(plan:any,inventory:InterpreterInventory,managedPythonPlanned=false){
 for(const check of plan.checks){
  const argv=check.method==='command'?check.argv:check.service?.argv;
  if(!Array.isArray(argv)||typeof argv[0]!=='string')continue;
  const executable=path.normalize(argv[0]);
  if(inventory.unavailable.includes(argv[0])||(!inventory.managedPython&&!managedPythonPlanned&&/^\.runtime\/venv\/bin\/python(?:\d+(?:\.\d+)*)?$/.test(executable)))
   throw Error('Unavailable interpreter in '+check.id+': '+argv[0]+'. Select a verified interpreter: '+JSON.stringify(inventory.available.map(item=>item.command)));
 }
}
