import {promises as fs} from 'node:fs';
import path from 'node:path';
import {commandRunner} from './command-runner.js';
import {fileManifest,sameFiles} from '../workspace/project.js';

type DependencyInput={project:string;work:string;logDir:string;allowDownloads:boolean;deadline:()=>number;signal:AbortSignal;onStop:(v:boolean)=>void};
export class DependencyPreparationError extends Error {}
/** Implementation must be able to repair an absent or invalid lockfile. Verification remains strict. */
export async function prepareExecutorDependencies(input:DependencyInput & {isStopped:()=>boolean}) {
 try{return await prepareDependencies(input);}
 catch(error){
  if(!(error instanceof DependencyPreparationError)||!input.isStopped()||input.signal.aborted||Date.now()>=input.deadline())throw error;
  return {status:'REPAIR_NEEDED',error:String(error),instruction:'Dependency preparation failed. Repair the project dependency declarations/lockfile and install reproducibly before implementing or testing. This is not acceptance evidence; independent verification will require successful npm ci.'};
 }
}
export async function prepareDependencies(input:DependencyInput) {
 const packageFile=path.join(input.project,'package.json');
 const pkg=await fs.readFile(packageFile,'utf8').then(JSON.parse).catch((e:any)=>{if(e.code==='ENOENT')return null;throw e;});
 if(!pkg||!Object.keys({...pkg.dependencies,...pkg.devDependencies}).length)return {status:'NOT_NEEDED'};
 if(!await fs.stat(path.join(input.project,'package-lock.json')).then(()=>true,()=>false))throw new DependencyPreparationError('Dependency preparation requires package-lock.json for reproducible npm ci');
 const before=await fileManifest(input.project);
 const run=commandRunner({work:input.work,logDir:input.logDir,deadline:input.deadline,signal:input.signal,onStop:input.onStop});
 const result=await run({argv:['npm','ci','--no-audit','--no-fund','--cache',path.join(input.work,'dependency-cache'),...input.allowDownloads?['--prefer-offline']:['--offline']],cwd:input.project,network:input.allowDownloads?'dependencies':'none',timeoutMs:Math.min(300000,input.deadline()-Date.now())});
 if(result.timedOut||result.exit.code!==0)throw new DependencyPreparationError('Dependency preparation failed'+(input.allowDownloads?'':' (offline; explicitly enable --install-dependencies for npm registry access)')+': '+result.stderr.slice(0,3000)+' Evidence: '+result.stderrFile);
 const after=await fileManifest(input.project);
 if(!sameFiles(before,Object.fromEntries(Object.keys(before).filter(f=>f in after).map(f=>[f,after[f]]))))throw Error('Dependency installation changed existing source files');
 return {status:'READY',source:'npm-ci',network:input.allowDownloads?'registry.npmjs.org':'offline',stdoutFile:result.stdoutFile,stderrFile:result.stderrFile};
}
