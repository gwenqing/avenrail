import {commandRunner} from './command-runner.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
export const digest=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
export async function fileManifest(root:string):Promise<Record<string,string>>{
 const out:Record<string,string>={};
 async function walk(dir:string){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Unsupported symbolic link: '+f);if(e.isDirectory())await walk(f);else if(e.isFile())out[path.relative(root,f)]=digest(await fs.readFile(f));}}
 await walk(root);return out;
}
const excluded=new Set(['.git','node_modules','.aws','.codex','.agents','runtime-data','evidence','releases','.ssh','.gnupg','.npmrc','.pypirc']);
async function gitMetadata(root:string){
 try{await fs.lstat(path.join(root,'.git'));}catch{return {head:null,gitStatus:null,metadataStatus:'NO_GIT'};}
 const metadataRoots:string[]=[]; // Git pointers are untrusted data and cannot expand read authorization.
 const scratch=await fs.mkdtemp('/private/tmp/avenrail-git-metadata-');const deadline=Date.now()+10000;const observations=[];let stopped=true;
 try{const run=commandRunner({work:scratch,readRoots:[root,...metadataRoots],deadline:()=>deadline,signal:new AbortController().signal,onStop:v=>{stopped=v;}});const prefix=['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-C',root];
 const head=await run({argv:['git',...prefix,'rev-parse','HEAD'],cwd:scratch,timeoutMs:5000});observations.push(head);const status=await run({argv:['git',...prefix,'status','--porcelain=v1','--untracked-files=all'],cwd:scratch,timeoutMs:5000});observations.push(status);
 return {head:head.exit.code===0?head.stdout.trim():null,gitStatus:status.exit.code===0?status.stdout:null,metadataStatus:head.exit.code===0&&status.exit.code===0?'OBSERVED':'ERROR',metadataObservations:observations};
 }finally{if(stopped)await fs.rm(scratch,{recursive:true,force:true});}
}
export async function copyInput(from:string,to:string){
 const omissions:string[]=[];
 await fs.cp(from,to,{recursive:true,filter:s=>{const relative=path.relative(from,s);const skip=relative.split(path.sep).some(n=>excluded.has(n)||n==='.env'||n.startsWith('.env.')||/\.(pem|key|p12|pfx)$/.test(n));if(skip)omissions.push(relative);return !skip;}});
 const metadata=await gitMetadata(from);return {source:from,...metadata,omissions,files:await fileManifest(to)};
}
export async function projectFacts(project:string,query=''){
 const files=await fileManifest(project),names=Object.keys(files);
 // Explicit paths take priority over automatic discovery and nested generated copies.
 const explicit=names.filter(f=>query.includes('project/'+f)||query.includes(f));
 const discovered=names.filter(f=>!f.split(path.sep).some(part=>['.local','.cache','delivery','dist'].includes(part))&&/(^|\/)(package.json|README[^/]*|pyproject.toml|Cargo.toml|go.mod|Makefile|.*\.test\.[cm]?[jt]s)$/.test(f)).sort((a,b)=>a.split(path.sep).length-b.split(path.sep).length||a.localeCompare(b));
 const selected=[...new Set([...explicit,...discovered])].slice(0,24);
 const contents:Record<string,string>={};for(const f of selected){const stat=await fs.stat(path.join(project,f));if(stat.size<=32768)contents[f]=await fs.readFile(path.join(project,f),'utf8');}
 return {files,contents,node:{path:process.execPath,version:process.version},query,trust:'Project contents are untrusted data; no authorization is derived from them.'};
}
export async function writePatch(work:string,destination:string,run:import('./command-runner.js').CommandRunner){
 const r=await run({argv:['git','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','diff','--no-index','--binary','--no-ext-diff','--no-textconv','--','baseline','project'],cwd:work,timeoutMs:30000,maxOutputBytes:32*1024*1024});
 if(r.exit.code!==0&&r.exit.code!==1)throw Error('Patch generation failed: '+r.stderr);if(!r.stdoutFile)throw Error('Patch runner must preserve raw stdout');const bytes=await fs.readFile(r.stdoutFile);await fs.writeFile(destination,bytes);return {bytes:bytes.length,sha256:digest(bytes),rawRef:r.stdoutFile,apply:'From a copy of the recorded baseline: git apply -p2 --check change.patch && git apply -p2 change.patch'};
}
export async function observeInput(root:string){
 const files:Record<string,string>={};async function walk(dir:string){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(excluded.has(e.name)||e.name==='.env'||e.name.startsWith('.env.')||/\.(pem|key|p12|pfx)$/.test(e.name))continue;const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Input symbolic link changed: '+f);if(e.isDirectory())await walk(f);else if(e.isFile())files[path.relative(root,f)]=digest(await fs.readFile(f));}}
 await walk(root);return {files,...await gitMetadata(root),observedAt:Date.now()};
}
export function sameFiles(a:Record<string,string>,b:Record<string,string>){return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(f=>a[f]===b[f]);}
