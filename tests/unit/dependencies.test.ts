import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {prepareDependencies,prepareExecutorDependencies,DependencyPreparationError} from '../../src/runtime/dependencies.js';

test('implementation receives dependency repair evidence while verification rejects the same missing lock',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-dependencies-'));
 const abort=new AbortController();const input={project:root,work:root,logDir:path.join(root,'logs'),allowDownloads:false,deadline:()=>Date.now()+10000,signal:abort.signal,onStop:()=>{},isStopped:()=>true};
 try{
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({dependencies:{example:'1.0.0'}}));
  const result=await prepareExecutorDependencies(input);assert.equal(result.status,'REPAIR_NEEDED');assert.match('error' in result?result.error:'',/package-lock/);
  await assert.rejects(prepareDependencies(input),DependencyPreparationError);
  await assert.rejects(prepareExecutorDependencies({...input,isStopped:()=>false}),DependencyPreparationError);
  abort.abort();await assert.rejects(prepareExecutorDependencies(input),DependencyPreparationError);
  await fs.writeFile(path.join(root,'package.json'),'malformed');await assert.rejects(prepareExecutorDependencies({...input,signal:new AbortController().signal}),SyntaxError);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
