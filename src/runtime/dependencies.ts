import {promises as fs} from 'node:fs';
import path from 'node:path';
import {commandRunner} from './command-runner.js';
import {fileManifest,sameFiles} from '../workspace/project.js';

type DependencyInput={project:string;work:string;logDir:string;allowDownloads:boolean;deadline:()=>number;signal:AbortSignal;onStop:(v:boolean)=>void};
export type DependencyFailure={command:'npm-ci';code:'ENOTCACHED';stderrFile:string};
export class DependencyPreparationError extends Error {
 readonly dependencyFailure?:DependencyFailure;
 constructor(message:string,dependencyFailure?:DependencyFailure){super(message);this.dependencyFailure=dependencyFailure;}
}
/** Implementation must be able to repair an absent or invalid lockfile. Verification remains strict. */
export async function prepareExecutorDependencies(input:DependencyInput & {isStopped:()=>boolean}) {
 try{return await prepareDependencies(input);}
 catch(error){
  if(!(error instanceof DependencyPreparationError)||!input.isStopped()||input.signal.aborted||Date.now()>=input.deadline())throw error;
  return {status:'REPAIR_NEEDED',error:String(error),instruction:'Dependency preparation failed. Repair the project dependency declarations/lockfile and install reproducibly before implementing or testing. This is not acceptance evidence; independent verification will require successful preparation from the lockfiles.'};
 }
}
export function pythonLockRoots(files:Record<string,string>){
 return ['','backend'].filter(dir=>Object.hasOwn(files,path.join(dir,'uv.lock')));
}
export async function prepareDependencies(input:DependencyInput) {
 const before=await fileManifest(input.project);
 const run=commandRunner({work:input.work,logDir:input.logDir,deadline:input.deadline,signal:input.signal,onStop:input.onStop});
 const pkg=await fs.readFile(path.join(input.project,'package.json'),'utf8').then(JSON.parse).catch((e:any)=>{if(e.code==='ENOENT')return null;throw e;});
 const receipts:{source:string;stdoutFile?:string;stderrFile?:string}[]=[];
 const timeout=()=>Math.min(300000,input.deadline()-Date.now());
 const assertReady=(source:string,result:Awaited<ReturnType<typeof run>>)=>{
  if(result.timedOut||result.exit.code!==0){
   const offlineMiss=source==='npm-ci'&&!input.allowDownloads&&!result.timedOut&&result.stderrFile&&
    /^npm (?:error|ERR!) code ENOTCACHED\s*$/im.test(result.stderr);
   throw new DependencyPreparationError(source+' failed'+(input.allowDownloads?'':' (offline)')+
    ': '+result.stderr.slice(0,3000)+' Evidence: '+result.stderrFile,offlineMiss?{command:'npm-ci',code:'ENOTCACHED',stderrFile:result.stderrFile!}:undefined);
  }
  receipts.push({source,stdoutFile:result.stdoutFile,stderrFile:result.stderrFile});
 };
 if(pkg&&Object.keys({...pkg.dependencies,...pkg.devDependencies}).length){
  if(!Object.hasOwn(before,'package-lock.json'))throw new DependencyPreparationError('Dependency preparation requires package-lock.json for reproducible npm ci');
  assertReady('npm-ci',await run({argv:['npm','ci','--no-audit','--no-fund','--cache',path.join(input.work,'dependency-cache'),
   ...(input.allowDownloads?['--prefer-offline']:['--offline'])],cwd:input.project,
   network:input.allowDownloads?'dependencies':'none',timeoutMs:timeout()}));
 }
 // Support a root Python project or the conventional backend of a split application.
 const pythonProjects=pythonLockRoots(before);
 if(pythonProjects.length>1)throw new DependencyPreparationError('Use one uv workspace lock for Python dependency preparation');
 for(const dir of pythonProjects){
  if(!Object.hasOwn(before,path.join(dir,'pyproject.toml')))throw new DependencyPreparationError('uv.lock requires its corresponding pyproject.toml');
  const venv=path.join(input.project,'.runtime','venv');
  for(const folder of [path.dirname(venv),venv]){
   const entry=await fs.lstat(folder).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
   if(entry&&!entry.isDirectory())throw new DependencyPreparationError('Python runtime path must be a local directory: '+folder);
  }
  const python=process.env.AVENRAIL_UV_PYTHON;
  if(python&&!path.isAbsolute(python))throw new DependencyPreparationError('AVENRAIL_UV_PYTHON must be an absolute interpreter path');
  const argv=['env','UV_PROJECT_ENVIRONMENT='+venv,'UV_CACHE_DIR='+path.join(input.work,'dependency-cache','uv'),
   'uv','--no-config','sync','--locked','--no-build','--no-install-project','--no-python-downloads','--link-mode','copy',
   ...(python?['--python',python]:[])];
  const cwd=path.join(input.project,dir);
  const cached=await run({argv:[...argv,'--offline'],cwd,network:'none',timeoutMs:timeout()});
  if(cached.exit.code===0||cached.timedOut||!input.allowDownloads||!/(offline|cache|network was disabled)/i.test(cached.stderr)){
   assertReady('uv-sync-offline',cached);
  }else{
   assertReady('uv-sync',await run({argv,cwd,network:'python-dependencies',timeoutMs:timeout()}));
  }
 }
 if(!receipts.length)return {status:'NOT_NEEDED'};
 const after=await fileManifest(input.project);
 if(!sameFiles(before,Object.fromEntries(Object.keys(before).filter(f=>f in after).map(f=>[f,after[f]]))))
  throw Error('Dependency installation changed existing source files');
 return {status:'READY',...receipts[0],steps:receipts,network:input.allowDownloads?'package registries only':'offline'};
}
