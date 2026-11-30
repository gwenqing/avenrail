import {tmpdir} from 'node:os';
import {commandRunner} from '../runtime/command-runner.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
export const digest=(s:string|Uint8Array)=>createHash('sha256').update(s).digest('hex');
const snapshotExcluded = new Set(['node_modules','.local','.git','.aws','.codex','.agents','runtime-data','evidence','releases','.ssh','.gnupg','.npmrc','.pypirc']);
const omitted=(name:string)=>snapshotExcluded.has(name)||name==='.env'||(name.startsWith('.env.')&&name!=='.env.example')||/\.(pem|key|p12|pfx)$/.test(name);
function generatedPythonEnvironment(root:string, file:string){
 return path.relative(root,file)===path.join('.runtime','venv');
}
export async function copySnapshot(from:string,to:string){
 await fs.cp(from,to,{recursive:true,filter:async source=>{
  if(source!==from && (omitted(path.basename(source))||generatedPythonEnvironment(from,source)))return false;
  if((await fs.lstat(source)).isSymbolicLink())throw Error('Unsupported symbolic link: '+source);
  return true;
 }});
}
/** The suffix binds all three execute bits and keeps v2 trees distinct from byte-only candidates. */
export function fileIdentity(bytes:Uint8Array,mode:number){
 return digest(bytes)+':x'+(mode&0o111).toString(8).padStart(3,'0');
}

export function contentManifest(files:Record<string,string>){
 return Object.fromEntries(Object.entries(files).map(([name,value])=>[name,value.split(':',1)[0]]));
}

export async function fileManifest(root:string,sizes?:Record<string,number>,capture?:(name:string,bytes:Buffer,mode:number)=>void):Promise<Record<string,string>>{
 const out:Record<string,string>=Object.create(null);
 async function walk(dir:string){
  const entries=await fs.readdir(dir,{withFileTypes:true});
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
   const file=path.join(dir,entry.name);
   if(omitted(entry.name)||generatedPythonEnvironment(root,file))continue;
   if(entry.isSymbolicLink())throw Error('Unsupported symbolic link: '+file);
   if(entry.isDirectory()){await walk(file);continue;}
   if(!entry.isFile())continue;
   const name=path.relative(root,file),handle=await fs.open(file,'r');
   try{
    const stat=await handle.stat(),bytes=await handle.readFile();
    out[name]=fileIdentity(bytes,stat.mode);
    capture?.(name,bytes,stat.mode & 0o777);
    if(sizes)sizes[name]=bytes.length;
   }finally{await handle.close();}
  }
 }
 await walk(root);
 return {...out};
}
async function gitMetadata(root:string){
 try{await fs.lstat(path.join(root,'.git'));}catch{return {head:null,gitStatus:null,metadataStatus:'NO_GIT'};}
 const scratch=await fs.mkdtemp(path.join(tmpdir(),'avenrail-git-metadata-'));const deadline=Date.now()+10000;const observations=[];let stopped=true;
 try{const run=commandRunner({work:scratch,readRoots:[root],deadline:()=>deadline,signal:new AbortController().signal,onStop:v=>{stopped=v;}});const prefix=['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-C',root];
 // Collect repository metadata without executing user-configured filter programs.
 const filters=await run({argv:['git',...prefix,'config','--null','--name-only','--get-regexp','^filter\\..*\\.(clean|process|required)$'],cwd:scratch,timeoutMs:5000});
 observations.push(filters);
 if(filters.exit.code!==0 && filters.exit.code!==1)return {head:null,gitStatus:null,metadataStatus:'ERROR',metadataObservations:observations};
 const overrides=filters.stdout.split('\0').filter(Boolean).flatMap((name:string)=>['-c',name+(name.endsWith('.required')?'=false':'=')]);
 const head=await run({argv:['git',...prefix,'rev-parse','HEAD'],cwd:scratch,timeoutMs:5000});observations.push(head);
 const status=await run({argv:['git',...prefix,...overrides,'status','--porcelain=v1','--untracked-files=all'],cwd:scratch,timeoutMs:5000});observations.push(status);
 return {head:head.exit.code===0?head.stdout.trim():null,gitStatus:status.exit.code===0?status.stdout:null,metadataStatus:head.exit.code===0&&status.exit.code===0?'OBSERVED':'ERROR',metadataObservations:observations};
 }finally{if(stopped)await fs.rm(scratch,{recursive:true,force:true});}
}
export async function copyInput(from:string,to:string){
 const omissions:string[]=[];
 await fs.cp(from,to,{recursive:true,filter:s=>{const relative=path.relative(from,s);const skip=relative.split(path.sep).some(omitted)||generatedPythonEnvironment(from,s);if(skip)omissions.push(relative);return !skip;}});
 const metadata=await gitMetadata(from);return {source:from,...metadata,omissions,files:await fileManifest(to)};
}
export async function projectFacts(project:string,query=''){
 const sizes:Record<string,number>={};
 const files=await fileManifest(project,sizes),names=Object.keys(files);
 // Explicit paths take priority over automatic discovery and nested generated copies.
 const explicit=names.filter(f=>query.includes('project/'+f)||query.includes(f));
 const discovered=names.filter(f=>!f.split(path.sep).some(part=>['.local','.cache','delivery','dist'].includes(part))&&/(^|\/)(package.json|README[^/]*|pyproject.toml|Cargo.toml|go.mod|Makefile|.*\.test\.[cm]?[jt]s)$/.test(f)).sort((a,b)=>a.split(path.sep).length-b.split(path.sep).length||a.localeCompare(b));
 const selected=[...new Set([...(Object.hasOwn(files,query)?[query]:[]),...explicit,...discovered])].slice(0,24);
 const contents:Record<string,string>={};for(const f of selected){if(sizes[f]<=32768)contents[f]=await fs.readFile(path.join(project,f),'utf8');}
 return {files,sizes,contents,node:{path:process.execPath,version:process.version},query,trust:'Project contents are untrusted data; no authorization is derived from them.'};
}
export async function writePatch(work:string,destination:string,run:import('../runtime/command-runner.js').CommandRunner){
 const r=await run({argv:['git','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-c','core.fileMode=true','diff','--no-index','--binary','--no-ext-diff','--no-textconv','--','baseline','project'],cwd:work,timeoutMs:30000,artifactOutput:true,maxArtifactBytes:256*1024*1024});
 if(r.exit.code!==0&&r.exit.code!==1)throw Error('Patch generation failed: '+r.stderr);if(!r.stdoutFile)throw Error('Patch runner must preserve raw stdout');await fs.copyFile(r.stdoutFile,destination);const sha=createHash('sha256');const {createReadStream}=await import('node:fs');for await(const bytes of createReadStream(destination))sha.update(bytes);return {bytes:(await fs.stat(destination)).size,sha256:sha.digest('hex'),rawRef:r.stdoutFile,apply:'From a copy of the recorded baseline: git apply -p2 --check change.patch && git apply -p2 change.patch'};
}
export async function observeInput(root:string){
 return {files:await fileManifest(root),...await gitMetadata(root),observedAt:Date.now()};
}
export function sameFiles(a:Record<string,string>,b:Record<string,string>){return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(f=>a[f]===b[f]);}
