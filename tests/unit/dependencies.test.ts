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

test('the Python lock requires a project declaration and a real local environment directory',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-uv-input-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const backend=path.join(root,'backend');await fs.mkdir(backend);
 await fs.writeFile(path.join(backend,'uv.lock'),'version = 1\n');
 const input={project:root,work:root,logDir:path.join(root,'logs'),allowDownloads:false,
  deadline:()=>Date.now()+10000,signal:new AbortController().signal,onStop:()=>{}};
 await assert.rejects(prepareDependencies(input),/uv.lock requires its corresponding pyproject.toml/);
 await fs.writeFile(path.join(backend,'pyproject.toml'),'[project]\nname="fixture"\nversion="1.0"\n');
 const runtime=path.join(root,'.runtime');await fs.mkdir(runtime);
 await fs.symlink(backend,path.join(runtime,'venv'),'dir');
 await assert.rejects(prepareDependencies(input),/Python runtime path must be a local directory/);
});

test('the reserved Python environment is omitted without dropping other project files',async t=>{
 const {fileManifest,copySnapshot}=await import('../../src/workspace/project.js');
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-uv-manifest-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),copy=path.join(root,'copy');
 await fs.mkdir(path.join(source,'.runtime','venv'),{recursive:true});
 await fs.writeFile(path.join(source,'.runtime','venv','generated'),'not source');
 await fs.writeFile(path.join(source,'.runtime','contract.txt'),'keep');
 assert.deepEqual(Object.keys(await fileManifest(source)),[path.join('.runtime','contract.txt')]);
 await copySnapshot(source,copy);
 assert.equal(await fs.readFile(path.join(copy,'.runtime','contract.txt'),'utf8'),'keep');
 await assert.rejects(fs.stat(path.join(copy,'.runtime','venv')),{code:'ENOENT'});
});
