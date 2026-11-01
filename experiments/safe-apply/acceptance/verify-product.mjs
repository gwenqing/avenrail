#!/usr/bin/env node
// Full existing package build and regression suite, with dependencies only in an owned external copy.
import path from 'node:path';
import assert from 'node:assert/strict';
import {fs,snapshot,hash,options,absoluteDirectory,within,ownedFixture,command} from './support.mjs';

if(process.argv.includes('--help')){console.log('node acceptance/verify-product.mjs --source /absolute/project --dependencies /absolute/existing/node_modules --output-parent /absolute/existing/temp');process.exit(0);}
const opt=options(process.argv.slice(2),['--source','--dependencies','--output-parent']);
const source=await absoluteDirectory(opt['--source']),deps=await absoluteDirectory(opt['--dependencies']),parent=await absoluteDirectory(opt['--output-parent']);
assert.ok(!within(source,parent)&&!within(parent,source),'输出父目录与源码必须互不包含');assert.ok(!within(source,deps));
const before=await snapshot(source);
for(const [p,v]of Object.entries(before)){
 assert.notEqual(v[0],'LINK','delivery contains link '+p);
 assert.ok(!p.split(path.sep).some(n=>['node_modules','.pytest_cache','__pycache__','.cache'].includes(n)),'delivery contains dependency/cache '+p);
}
const node=process.execPath,owned=await ownedFixture(parent),out=owned.root,copy=path.join(out,'product');
console.log('VERIFICATION_OUTPUT '+out);
const env={PATH:path.dirname(node)+':'+path.join(deps,'.bin')+':/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',HOME:path.join(out,'home'),TMPDIR:path.join(out,'tmp'),LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
const result={status:'RUNNING',source,deps,output:out,startedAt:Date.now(),commands:[],productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN'};
const json=async(p,v)=>owned.fs.writeFile(p,JSON.stringify(v,null,2)+'\n');
try{
 await owned.fs.mkdir(env.HOME);await owned.fs.mkdir(env.TMPDIR);await owned.fs.cp(source,copy,{recursive:true});
 // Unique copy is created by this invocation, so dependency linking cannot collide with an old run.
 await owned.fs.symlink(deps,path.join(copy,'node_modules'),'dir');
 for(const [name,argv,timeout]of [['build',[node,'--run','build'],120000],['regressions',[node,'--run','test'],240000]]){
  const r=await command(argv,copy,env,path.join(out,name),timeout);result.commands.push(r);
  assert.equal(r.exit.code,0,r.stderr+'\n'+r.stdout);assert.equal(r.exit.signal,null);assert.equal(r.confirmed,true);assert.equal(r.timedOut,false);assert.ok(!r.spawnError);
  if(name==='regressions'){
   for(const label of ['fail','skipped','cancelled'])assert.match(r.stdout,new RegExp('# '+label+' 0(?:\\s|$)'));
   result.testCount=Number(r.stdout.match(/# tests (\d+)/)?.[1]);assert.ok(result.testCount>0);
   assert.equal((await fs.readdir(path.join(copy,'tests'))).filter(n=>n.endsWith('.test.ts')).length,8);
  }
 }
 const compiled=[];
 for(const p of Object.keys(before).filter(p=>p.startsWith('src/')&&p.endsWith('.ts'))){
  const target='lib/'+p.slice(4,-3)+'.js';assert.equal(hash(await fs.readFile(path.join(copy,target))),hash(await fs.readFile(path.join(source,target))),'shipped build differs '+target);compiled.push(target);
 }
 result.compiledModules=compiled;result.status='PASS_BUILD_AND_EXISTING_REGRESSIONS';
}catch(e){result.status='FAIL';result.error=e.stack??String(e);process.exitCode=1;}
finally{
 await owned.fs.rm(copy,{recursive:true,force:true});result.temporaryBuildRemoved=true;
 try{assert.deepEqual(await snapshot(source),before,'delivery input changed');result.sourceUnchanged=true;}catch(e){result.status='FAIL';result.error=String(e);process.exitCode=1;}
 result.endedAt=Date.now();await json(path.join(out,'summary.json'),result);
 console.log(JSON.stringify({status:result.status,testCount:result.testCount,summary:path.join(out,'summary.json')}));
}
