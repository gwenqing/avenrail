import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';

export {fs};
export const hash=b=>createHash('sha256').update(b).digest('hex');
export const canonical=v=>JSON.stringify(v&&typeof v==='object'?Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v);
export const sum=v=>hash(canonical(v));
export const within=(base,p)=>p===base||p.startsWith(base+path.sep);
export const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
export async function snapshot(root){
 const out={};
 async function walk(d){for(const n of (await fs.readdir(d)).sort()){
  const p=path.join(d,n),s=await fs.lstat(p),k=path.relative(root,p);
  out[k]=s.isSymbolicLink()?['LINK',s.mode&511,await fs.readlink(p)]:s.isDirectory()?['DIR',s.mode&511]:['FILE',s.mode&511,hash(await fs.readFile(p))];
  if(s.isDirectory())await walk(p);
 }}
 await walk(root);return out;
}
export async function manifest(root,omitGit=false){
 const out={};
 async function walk(d){for(const n of (await fs.readdir(d)).sort((a,b)=>a.localeCompare(b))){
  if(omitGit&&d===root&&n==='.git')continue;
  const p=path.join(d,n),s=await fs.lstat(p);assert.ok(!s.isSymbolicLink(),'manifest link '+p);
  if(s.isDirectory())await walk(p);else{assert.ok(s.isFile());out[path.relative(root,p)]=hash(await fs.readFile(p));}
 }}await walk(root);return out;
}
export function options(argv,allowed){
 const out={};for(let i=0;i<argv.length;i+=2){const k=argv[i];assert.ok(allowed.includes(k)&&!Object.hasOwn(out,k),'未知或重复参数 '+k);assert.ok(argv[i+1]&&!argv[i+1].startsWith('--'),'参数缺值 '+k);out[k]=argv[i+1];}return out;
}
export async function absoluteDirectory(p){assert.ok(p&&path.isAbsolute(p),'必须提供绝对目录');const real=await fs.realpath(p);assert.ok((await fs.stat(real)).isDirectory());return real;}

// The mutation API is confined to this newly allocated, UUID-marked root.
// lstat ancestors prevents accidental writes through any symlink created by a negative case.
export async function ownedFixture(parent,env={}){
 const root=await fs.mkdtemp(path.join(parent,'preflight-acceptance-FIXTURE-')),token=randomUUID();
 const marker=path.join(root,'OWNED_FIXTURE.json');await fs.writeFile(marker,JSON.stringify({kind:'OWNED_PREFLIGHT_ACCEPTANCE',token})+'\n',{flag:'wx'});
 async function guard(p){
  assert.equal((await read(marker)).token,token,'fixture ownership marker changed');
  assert.ok(path.isAbsolute(p)&&within(root,path.resolve(p))&&p!==root,'write outside owned fixture '+p);
  let cursor=path.dirname(path.resolve(p));
  while(cursor!==root){try{assert.ok(!(await fs.lstat(cursor)).isSymbolicLink(),'write through symlink '+cursor);}catch(e){if(e.code!=='ENOENT')throw e;}cursor=path.dirname(cursor);}
 }
 const mutations=new Set(['writeFile','appendFile','mkdir','mkdtemp','rm','chmod']);
 const confined=new Proxy(fs,{get(target,key){
  if(mutations.has(key))return async(p,...args)=>{if(key==='mkdir'&&p===root&&args[0]?.recursive){assert.equal((await read(marker)).token,token);return;}await guard(p);if(['writeFile','appendFile','chmod'].includes(key)){try{assert.ok(!(await fs.lstat(p)).isSymbolicLink(),'write to symlink '+p);}catch(e){if(e.code!=='ENOENT')throw e;}}return target[key](p,...args);};
  if(['cp','copyFile','symlink'].includes(key))return async(from,to,...args)=>{await guard(to);return target[key](from,to,...args);};
  return typeof target[key]==='function'?target[key].bind(target):target[key];
 }});
 const git=(cwd,...args)=>{
  assert.ok(within(root,cwd),'Git outside fixture');
  const argv=['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args];
  const r=spawnSync('git',argv,{cwd,env,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});
  assert.ifError(r.error);assert.equal(r.signal,null);assert.ok(r.status===0||args.includes('--no-index')&&r.status===1,r.stderr);return r.stdout;
 };
 return {root,token,fs:confined,git,guard};
}

// Independent process lifecycle; retain raw bytes even on timeout/startup failure.
export async function command(argv,cwd,env,logs,timeoutMs=150000){
 await fs.mkdir(logs,{recursive:true});
 const stdoutFile=path.join(logs,'stdout.txt'),stderrFile=path.join(logs,'stderr.txt');
 const out=await fs.open(stdoutFile,'wx'),err=await fs.open(stderrFile,'wx');
 const record={argv,cwd,startedAt:Date.now(),stdoutFile,stderrFile,timedOut:false};
 let child,timer;
 try{
  child=spawn(argv[0],argv.slice(1),{cwd,env,shell:false,detached:true,stdio:['ignore',out.fd,err.fd]});record.pid=child.pid;
  const kill=()=>{try{if(child.pid)process.kill(-child.pid,'SIGKILL');}catch(e){if(e.code!=='ESRCH')throw e;}};
  timer=setTimeout(()=>{record.timedOut=true;kill();},timeoutMs);
  child.once('error',e=>{record.spawnError=String(e);});
  record.exit=await new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  // Also stop descendants after a leader exits; never accept a leaked process group.
  kill();record.groupActive=false;
  if(child.pid){for(let i=0;i<120;i++){try{process.kill(-child.pid,0);record.groupActive=true;}catch(e){if(e.code==='ESRCH'){record.groupActive=false;break;}throw e;}await new Promise(r=>setTimeout(r,25));}}
  record.closed=true;record.confirmed=!record.groupActive;
 }finally{clearTimeout(timer);await out.close();await err.close();}
 record.endedAt=Date.now();record.stdout=await fs.readFile(stdoutFile,'utf8');record.stderr=await fs.readFile(stderrFile,'utf8');
 await fs.writeFile(path.join(logs,'invocation.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});return record;
}
