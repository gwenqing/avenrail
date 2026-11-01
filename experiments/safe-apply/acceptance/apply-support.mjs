// Supplemental native harness helpers. Only freshly marked copy fixtures are mutated.
import path from 'node:path';
import sync from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {fs,ownedFixture,within,hash} from './support.mjs';
export async function ownedApplyFixture(parent,env){
 const owned=await ownedFixture(parent,env),dir=path.join(owned.root,'fixture-command-logs');await owned.fs.mkdir(dir);let sequence=0;
 owned.git=(cwd,...args)=>{
  assert.ok(within(owned.root,cwd));assert.equal(JSON.parse(sync.readFileSync(path.join(owned.root,'OWNED_FIXTURE.json'),'utf8')).token,owned.token);
  let at=cwd;while(at!==owned.root){assert.ok(!sync.lstatSync(at).isSymbolicLink());at=path.dirname(at);}
  const argv=['/usr/bin/git','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],startedAt=Date.now();
  const r=spawnSync(argv[0],argv.slice(1),{cwd,env,encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024});
  const name=String(++sequence).padStart(5,'0'),record={kind:'TEST/COPY fixture setup command',argv,cwd,startedAt,endedAt:Date.now(),exit:{code:r.status,signal:r.signal},error:r.error?String(r.error):null,stdout:r.stdout,stderr:r.stderr};
  sync.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(record,null,2)+'\n',{flag:'wx'});sync.writeFileSync(path.join(dir,name+'.stdout.txt'),r.stdout??'',{flag:'wx'});sync.writeFileSync(path.join(dir,name+'.stderr.txt'),r.stderr??'',{flag:'wx'});
  assert.ifError(r.error);assert.equal(r.signal,null);assert.ok(r.status===0||args.includes('--no-index')&&r.status===1,r.stderr);return r.stdout;
 };return owned;
}
// Never read a FIFO/device while documenting a rejected input; never follow a link.
export async function snapshot(root){const out={};async function walk(d){for(const n of (await fs.readdir(d)).sort()){
 const p=path.join(d,n),s=await fs.lstat(p),k=path.relative(root,p);
 out[k]=s.isSymbolicLink()?['LINK',s.mode&511,await fs.readlink(p)]:s.isDirectory()?['DIR',s.mode&511]:s.isFile()?['FILE',s.mode&511,hash(await fs.readFile(p))]:['SPECIAL',s.mode,s.isFIFO()?'FIFO':'OTHER'];if(s.isDirectory())await walk(p);
 }}await walk(root);return out;}
