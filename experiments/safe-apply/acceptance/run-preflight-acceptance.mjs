#!/usr/bin/env node
// Prepare dependencies in an external disposable build copy, then run the standalone driver.
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {fs,options,absoluteDirectory,within,ownedFixture,snapshot,command} from './support.mjs';

if(process.argv.includes('--help')){console.log('node acceptance/run-preflight-acceptance.mjs --source /absolute/project --dependencies /absolute/existing/node_modules --output-parent /absolute/existing/temp [--mode native|adapter|both]\n默认 native；只构建副本、不重复既有回归。完整既有回归另用 verify-product.mjs。');process.exit(0);}
const opt=options(process.argv.slice(2),['--source','--dependencies','--output-parent','--mode']);
const source=await absoluteDirectory(opt['--source']),deps=await absoluteDirectory(opt['--dependencies']),parent=await absoluteDirectory(opt['--output-parent']),mode=opt['--mode']??'native';
assert.ok(['native','adapter','both'].includes(mode));assert.ok(!within(source,parent)&&!within(parent,source));assert.ok(!within(source,deps));
const before=await snapshot(source),owned=await ownedFixture(parent),out=owned.root,copy=path.join(out,'product'),checks=path.join(out,'checks-output'),node=process.execPath;
const json=async(p,v)=>owned.fs.writeFile(p,JSON.stringify(v,null,2)+'\n');
const result={source,dependencies:deps,mode,output:out,status:'RUNNING',productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN',startedAt:Date.now(),commands:[]};
const env={PATH:path.dirname(node)+':'+path.join(deps,'.bin')+':/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',HOME:path.join(out,'home'),TMPDIR:path.join(out,'tmp'),LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
console.log('PREPARED_ACCEPTANCE_OUTPUT '+out);
try{
 await owned.fs.mkdir(env.HOME);await owned.fs.mkdir(env.TMPDIR);await owned.fs.mkdir(checks);await owned.fs.cp(source,copy,{recursive:true});
 await owned.fs.symlink(deps,path.join(copy,'node_modules'),'dir');
 const build=await command([node,'--run','build'],copy,env,path.join(out,'build'),120000);result.commands.push(build);
 assert.equal(build.exit.code,0,build.stderr);assert.equal(build.confirmed,true);assert.equal(build.timedOut,false);
 for(const selected of mode==='both'?['adapter','native']:[mode]){
  const argv=[node,fileURLToPath(new URL('./preflight-acceptance.mjs',import.meta.url)),'--cli',path.join(copy,'lib','cli.js'),'--output-parent',checks,'--mode',selected];
  const r=await command(argv,source,env,path.join(out,selected),600000);result.commands.push(r);
  console.log(r.stdout);assert.equal(r.confirmed,true);assert.equal(r.timedOut,false);assert.equal(r.exit.signal,null);
  if(selected==='native'&&r.exit.code===2){result.status='PENDING_EXTERNAL_NATIVE_RUN';process.exitCode=2;}
  else{assert.equal(r.exit.code,0,r.stdout+'\n'+r.stderr);if(selected==='native')result.productionAcceptance='PASS';}
 }
 if(result.status==='RUNNING')result.status=mode==='adapter'?'PASS_TEST_ONLY_RUNNER':'PASS';
}catch(e){result.status='FAIL';result.error=e.stack??String(e);process.exitCode=1;}
finally{
 // Logs, reports, and marked case fixtures remain; only the dependency build copy is disposable.
 await owned.fs.rm(copy,{recursive:true,force:true});result.temporaryBuildRemoved=true;
 try{assert.deepEqual(await snapshot(source),before);result.sourceUnchanged=true;}catch(e){result.status='FAIL';result.error=String(e);process.exitCode=1;}
 result.endedAt=Date.now();await json(path.join(out,'summary.json'),result);
 console.log(JSON.stringify({status:result.status,productionAcceptance:result.productionAcceptance,summary:path.join(out,'summary.json')}));
}
