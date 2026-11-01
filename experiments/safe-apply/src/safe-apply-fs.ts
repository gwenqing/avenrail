// Deliberately conservative filesystem subset for application. No project scripts are executed.
import {promises as fs, constants} from 'node:fs';
import path from 'node:path';
import {digest} from './project.js';
export const canonical=(v:any):string=>JSON.stringify(v&&typeof v==='object'?Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v);
export const sum=(v:any)=>digest(canonical(v));
export function must(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
export const within=(a:string,b:string)=>a===b||b.startsWith(a+path.sep);
export function rel(p:string){must(typeof p==='string'&&/^[a-zA-Z0-9._/-]+$/.test(p)&&!path.isAbsolute(p)&&p.split('/').every(n=>n&&n!=='.'&&n!=='..'&&n!=='__proto__'),'UNSAFE_PATH '+p);return p;}
export const omitted=(n:string)=>['.git','node_modules','.aws','.codex','.agents','runtime-data','evidence','releases','.ssh','.gnupg','.npmrc','.pypirc','.netrc','.config'].includes(n)||n==='.env'||n.startsWith('.env.')||/\.(pem|key|p12|pfx)$/.test(n);
export async function safe(p:string,missing=false){
 must(typeof p==='string'&&path.isAbsolute(p)&&p===path.normalize(p)&&!/[\x00-\x1f\x7f]/.test(p)&&!p.split('/').includes('..'),'ABSOLUTE_NORMALIZED_PATH_REQUIRED');
 let at=path.parse(p).root;for(const n of p.split(path.sep).filter(Boolean)){at=path.join(at,n);try{const s=await fs.lstat(at);must(!s.isSymbolicLink(),'SYMLINK '+at);must(s.isFile()||s.isDirectory(),'UNSUPPORTED_TYPE '+at);}catch(e){if(missing&&(e as NodeJS.ErrnoException).code==='ENOENT')return p;throw e;}}
 must(await fs.realpath(p)===p,'NONCANONICAL_PATH '+p);return p;
}
export function stat(s:import('node:fs').Stats){return {dev:s.dev,ino:s.ino,mode:s.mode,size:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,nlink:s.nlink,uid:s.uid,gid:s.gid};}
export type Tree=Record<string,any>;
// Excluded files are observed by metadata only. Never read credential contents.
export async function tree(root:string):Promise<Tree>{
 await safe(root);const out:Tree=Object.create(null),rootStat=await fs.stat(root);out['.']={type:'dir',dev:rootStat.dev,ino:rootStat.ino,mode:rootStat.mode,uid:rootStat.uid,gid:rootStat.gid};
 async function walk(d:string,opaque=false){for(const n of (await fs.readdir(d)).sort()){
  const p=path.join(d,n),k=path.relative(root,p),s=await fs.lstat(p);must(!s.isSymbolicLink(),'SYMLINK '+p);must(s.isDirectory()||s.isFile(),'UNSUPPORTED_TYPE '+p);
  const skip=opaque||omitted(n);must(s.isDirectory()||s.nlink===1,'HARDLINK '+p);
  out[k]=s.isDirectory()?{type:'dir',dev:s.dev,ino:s.ino,mode:s.mode,uid:s.uid,gid:s.gid}:s.isFile()?{type:'file',...stat(s),...(skip?{opaque:true}:{sha256:digest(await fs.readFile(p))})}:null;
  if(s.isDirectory()){
   must(!['.aws','.ssh','.gnupg','.codex','.agents','.config'].includes(n),'OPAQUE_CREDENTIAL_DIRECTORY_UNSUPPORTED '+p);
   await walk(p,skip);
  }
 }}await walk(root);return out;
}
export async function entry(root:string,p:string){rel(p);await safe(path.dirname(path.join(root,p)),true);try{const s=await fs.lstat(path.join(root,p));must(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,'UNSAFE_FILE '+p);return {type:'file',...stat(s),sha256:digest(await fs.readFile(path.join(root,p)))};}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}}
export async function durable(p:string,v:any,flag:'wx'|'a'='wx'){await safe(path.dirname(p));const h=await fs.open(p,constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW|(flag==='wx'?constants.O_EXCL:constants.O_APPEND),0o600);try{await h.writeFile(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v,null,2)+'\n');await h.sync();}finally{await h.close();}}
export async function json(p:string){await safe(p);return JSON.parse(await fs.readFile(p,'utf8'));}
export function exactKeys(v:any,keys:string[]){must(v&&typeof v==='object'&&!Array.isArray(v)&&canonical(Object.keys(v).sort())===canonical([...keys].sort()),'UNKNOWN_OR_MISSING_FIELDS');}
export function patchPaths(bytes:Buffer,changes:any[]){
 // Narrow, auditable text patch subset. Both diff and file headers must bind the same planned path.
 const headers:string[]=[],byPath=new Map(changes.map(c=>[c.path,c]));let current='',inHunk=false,oldSeen=false,newSeen=false;
 const end=()=>{if(current)must(oldSeen&&newSeen,'MISSING_PATCH_FILE_HEADERS');};
 for(const line of bytes.toString('utf8').split('\n')){
  if(line.startsWith('diff --git ')){
   end();const m=/^diff --git a\/(baseline|project)\/([a-zA-Z0-9._/-]+) b\/(baseline|project)\/([a-zA-Z0-9._/-]+)$/.exec(line);must(m&&m[2]===m[4],'UNSUPPORTED_PATCH_HEADER');
   current=rel(m[2]);must(byPath.has(current)&&!current.split('/').some(omitted),'EXCLUDED_OR_UNPLANNED_PATCH_PATH '+current);headers.push(current);inHunk=false;oldSeen=false;newSeen=false;continue;
  }
  if(!line)continue;must(current,'UNRECOGNIZED_PATCH_PREAMBLE');
  if(line.startsWith('@@ ')){must(oldSeen&&newSeen,'MISSING_PATCH_FILE_HEADERS');inHunk=true;continue;}
  if(inHunk){must([' ','+','-'].includes(line[0])||line==='\\ No newline at end of file','UNSUPPORTED_PATCH_HUNK');continue;}
  if(line.startsWith('--- ')||line.startsWith('+++ ')){
   const old=line.startsWith('--- '),c=byPath.get(current),name=line.slice(4),nullExpected=old?c.kind==='ADD':c.kind==='DELETE';
   must(old?!oldSeen:!newSeen,'DUPLICATE_PATCH_FILE_HEADER');
   if(nullExpected)must(name==='/dev/null','PATCH_NULL_PATH_MISMATCH');else{
    const prefix=old?'a/baseline/':'b/project/';must(name===prefix+current,'PATCH_FILE_PATH_MISMATCH');
   }
   if(old)oldSeen=true;else newSeen=true;continue;
  }
  if(/^(old mode|new mode|new file mode|deleted file mode) /.test(line)){must(/^(old mode|new mode|new file mode|deleted file mode) 100(644|755)$/.test(line),'UNSUPPORTED_PATCH_MODE');continue;}
  must(/^index [a-f0-9]+\.\.[a-f0-9]+(?: 100(?:644|755))?$/.test(line),'UNSUPPORTED_PATCH_KIND');
 }
 end();must(headers.length===changes.length&&new Set(headers).size===headers.length&&canonical([...headers].sort())===canonical(changes.map(c=>c.path).sort()),'PATCH_SCOPE_MISMATCH');
 for(const c of changes){rel(c.path);must(!c.path.split('/').some(omitted),'EXCLUDED_PATCH_PATH '+c.path);}
}
