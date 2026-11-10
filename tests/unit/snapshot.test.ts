import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {copySnapshot,fileManifest,copyInput,observeInput} from '../../src/workspace/project.js';

test('snapshots exclude nested installed dependencies but reject source symlinks',async()=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-snapshot-'));
 try{
  const source=path.join(root,'project'), destination=path.join(root,'snapshot');
  const bin=path.join(source,'packages','app','node_modules','.bin');
  await fs.mkdir(bin,{recursive:true});
  await fs.symlink('../playwright/cli.js',path.join(bin,'playwright'));
  await fs.writeFile(path.join(source,'package-lock.json'),'{}');
  await fs.mkdir(path.join(source,'.local'));
  await fs.symlink('../package-lock.json',path.join(source,'.local','generated'));
  await fs.writeFile(path.join(source,'.local','runtime.json'),'private local configuration');
  await fs.writeFile(path.join(source,'.env.example'),'DB_PASSWORD=placeholder');
  const manifest=await fileManifest(source);
  assert.deepEqual(Object.keys(manifest),['.env.example','package-lock.json']);
  await copySnapshot(source,destination);
  await assert.rejects(fs.lstat(path.join(destination,'packages','app','node_modules')),{code:'ENOENT'});
  assert.deepEqual(await fileManifest(destination),manifest);
  await assert.rejects(fs.lstat(path.join(destination,'.local')),{code:'ENOENT'});
  const input=await copyInput(source,path.join(root,'input'));
  assert.deepEqual(input.files,manifest);
  assert.deepEqual((await observeInput(source)).files,manifest);
  await fs.symlink('package-lock.json',path.join(source,'source-link'));
  await assert.rejects(fileManifest(source),/Unsupported symbolic link/);
  await assert.rejects(copySnapshot(source,path.join(root,'invalid')),/Unsupported symbolic link/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
