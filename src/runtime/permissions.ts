import path from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {realpathSync,mkdirSync,statSync,lstatSync} from 'node:fs';
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
/** Codex Linux protects .aws as directory metadata. Materialize only a missing
 * directory so its read-only default and our stronger deny mask agree on type.
 * Existing files/directories are never changed or read. */
export function prepareIsolationRoots(writeRoots:string[]){
 if(process.platform!=='linux')return;
 for(const root of new Set(writeRoots)){
  try{if(!statSync(root).isDirectory())continue;}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
  try{mkdirSync(path.join(root,'.aws'),{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 }
}
export function scopedFilesystem(input:{readRoots:string[];writeRoots:string[];readOnlyRoots?:string[];executables?:string[];denyRoots?:string[];credentialRoots?:string[]}){
 const entries=new Map<string,string>([[':minimal','read']]);
 for(const root of [...(process.platform==='linux'?['/usr','/bin','/sbin','/lib','/lib64','/etc/ssl','/etc/ld.so.cache','/etc/resolv.conf','/etc/nsswitch.conf','/etc/hosts','/etc/passwd','/etc/group']:['/System','/usr','/bin','/sbin','/Library','/private/etc','/dev','/opt/homebrew']),path.join(homedir(),'.pyenv'),path.join(homedir(),'.codex','tmp'),path.join(product,'lib'),path.join(product,'node_modules'),path.join(product,'package.json')])entries.set(root,'read');
 for(const executable of input.executables??[])entries.set(path.dirname(path.dirname(executable)),'read');
 for(const dir of (process.env.PATH??'').split(path.delimiter))if(path.isAbsolute(dir)&&dir!==homedir()&&dir!=='/'&&!homedir().startsWith(dir+path.sep)){
  const marker=dir.indexOf('/dependencies/');entries.set(marker>=0?dir.slice(0,marker)+'/dependencies':dir,'read');
 }
 for(const root of input.readRoots)entries.set(path.resolve(root),'read');for(const root of input.writeRoots)entries.set(path.resolve(root),'write');
 for(const root of input.readOnlyRoots??[])entries.set(path.resolve(root),'read');
 // Linux resolver files may be symlinks into /run (systemd/WSL). Bind only their
 // actual targets; exposing all of /run would also expose unrelated services.
 if(process.platform==='linux')for(const file of ['/etc/resolv.conf','/etc/hosts']){
  try{const target=realpathSync(file);if(target!==file){entries.delete(file);entries.set(target,'read');}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 }
 for(const root of new Set([...input.readRoots,...input.credentialRoots??[]])){
  // Supervisor evidence can be an individual read-only file. Its children
  // cannot exist, and Linux cannot install a mount underneath a file.
  if(process.platform==='linux' && entries.get(path.resolve(root))==='read'){
   try{if(lstatSync(root).isFile())continue;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
  for(const name of ['.env','.env.local','.npmrc','.netrc','.aws','.ssh','.gnupg'])entries.set(path.join(path.resolve(root),name),'none');
 }
 const codexHome=process.env.CODEX_HOME??path.join(homedir(),'.codex');
 for(const root of [path.join(homedir(),'.ssh'),path.join(homedir(),'.aws'),path.join(homedir(),'.gnupg'),path.join(homedir(),'.npmrc'),path.join(homedir(),'.netrc'),path.join(homedir(),'.config','gcloud'),path.join(homedir(),'Library','Keychains'),path.join(codexHome,'auth.json'),path.join(codexHome,'credentials.json'),path.join(codexHome,'shell_snapshots'),'/private/etc/npmrc','/etc/npmrc','/opt/homebrew/etc/npmrc',...(input.executables??[]).map(e=>path.join(path.dirname(path.dirname(e)),'etc','npmrc'))])entries.set(root,'none');
 for(const root of input.denyRoots??[])entries.set(path.resolve(root),'none');
 // A missing child of a read-only mount is already inaccessible and cannot be
 // created by the command. Linux cannot create a mask target in that mount.
 // Keep masks for existing paths, symlinks, and every writable location.
 if(process.platform==='linux')for(const [file,access] of entries){
  if(access!=='none'||input.denyRoots?.some(root=>path.resolve(root)===file))continue;
  try{lstatSync(file);continue;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const parent=[...entries].filter(([root])=>path.isAbsolute(root)&&file.startsWith(root+path.sep)).sort((a,b)=>b[0].length-a[0].length)[0];
  if(parent?.[1]==='read'){
   try{if(statSync(parent[0]).isDirectory())entries.delete(file);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  }
 }
 return '{'+[...entries].map(([key,value])=>JSON.stringify(key)+'='+JSON.stringify(value)).join(',')+'}';
}
