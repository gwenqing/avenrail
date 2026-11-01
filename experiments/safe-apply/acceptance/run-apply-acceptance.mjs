#!/usr/bin/env node
// Native only. No adapter, unrestricted fallback, dependency download or real target option.
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {fs,options,absoluteDirectory,within,ownedFixture,snapshot,command} from './support.mjs';
if(process.argv.includes('--help')){console.log('node acceptance/run-apply-acceptance.mjs --source /absolute/project --dependencies /absolute/existing/node_modules --output-parent /absolute/existing/temp\nNative TEST/COPY only. Exit 0=PASS, 1=FAIL, 2=PENDING_EXTERNAL_NATIVE_RUN.');process.exit(0);}
const opt=options(process.argv.slice(2),['--source','--dependencies','--output-parent']);
const source=await absoluteDirectory(opt['--source']),deps=await absoluteDirectory(opt['--dependencies']),parent=await absoluteDirectory(opt['--output-parent']);
assert.ok(!within(source,parent)&&!within(parent,source)&&!within(source,deps));
const before=await snapshot(source),owned=await ownedFixture(parent),out=owned.root,copy=path.join(out,'product'),checks=path.join(out,'checks'),node=process.execPath;
const result={kind:'TEST/COPY',status:'RUNNING',productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN',startedAt:Date.now(),source,dependencies:deps,output:out,commands:[],noRealAuthorizationCreated:true};
const env={PATH:path.dirname(node)+':'+path.join(deps,'.bin')+':/usr/bin:/bin:/usr/sbin:/sbin',HOME:path.join(out,'home'),TMPDIR:path.join(out,'tmp'),LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
console.log('PREPARED_APPLY_ACCEPTANCE_OUTPUT '+out);
try{
 await owned.fs.mkdir(env.HOME);await owned.fs.mkdir(env.TMPDIR);await owned.fs.mkdir(checks);await owned.fs.cp(source,copy,{recursive:true});await owned.fs.symlink(deps,path.join(copy,'node_modules'),'dir');
 const build=await command([node,'--run','build'],copy,env,path.join(out,'build'),120000);result.commands.push(build);assert.equal(build.exit.code,0,build.stderr);assert.equal(build.confirmed,true);
 const run=await command([node,fileURLToPath(new URL('./apply-acceptance.mjs',import.meta.url)),'--cli',path.join(copy,'lib/apply-cli.js'),'--output-parent',checks],source,env,path.join(out,'native'),1500000);result.commands.push(run);console.log(run.stdout);
 assert.equal(run.confirmed,true);assert.equal(run.timedOut,false);assert.equal(run.exit.signal,null);
 if(run.exit.code===2){result.status='PENDING_EXTERNAL_NATIVE_RUN';process.exitCode=2;}else{assert.equal(run.exit.code,0,run.stderr+'\n'+run.stdout);result.status='PASS';result.productionAcceptance='PASS';}
}catch(e){result.status='FAIL';result.error=e.stack??String(e);process.exitCode=1;}
finally{
 await owned.fs.rm(copy,{recursive:true,force:true});result.temporaryBuildRemoved=true;
 try{assert.deepEqual(await snapshot(source),before);result.sourceUnchanged=true;}catch(e){result.status='FAIL';result.error=String(e);process.exitCode=1;}
 result.endedAt=Date.now();result.elapsedMs=result.endedAt-result.startedAt;await owned.fs.writeFile(path.join(out,'summary.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:result.status,productionAcceptance:result.productionAcceptance,summary:path.join(out,'summary.json')}));
}
