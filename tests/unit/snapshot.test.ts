import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {contentManifest,copySnapshot,digest,fileManifest,copyInput,observeInput} from '../../src/workspace/project.js';
import {restoreWorkspace,saveCheckpoint,upgradeCheckpointIdentity} from '../../src/state/checkpoint.js';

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

test('candidate identity binds each execute bit and restores it from checkpoints',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-execute-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const project=path.join(root,'project'),file=path.join(project,'tool');
 await fs.mkdir(project);await fs.writeFile(file,'#!/bin/sh\nexit 0\n');
 const ids=new Set<string>();
 for(const bits of [0,1,0o10,0o11,0o100,0o101,0o110,0o111]){
  await fs.chmod(file,0o644|bits);
  const manifest=await fileManifest(project);
  ids.add(digest(JSON.stringify(manifest)));
  await fs.chmod(file,0o600|bits);
  assert.deepEqual(await fileManifest(project),manifest);
 }
 assert.equal(ids.size,8);
 const saved=await saveCheckpoint(root,project),work=path.join(root,'restored');
 await restoreWorkspace({root,durableCheckpoint:saved,stopConfirmed:true},work);
 assert.equal((await fs.stat(path.join(work,'project/tool'))).mode&0o111,0o111);
 await fs.chmod(path.join(root,'checkpoints',saved.id,'source/tool'),0o644);
 await assert.rejects(restoreWorkspace({root,durableCheckpoint:saved,stopConfirmed:true},work+'2'),/checkpoint changed/);
});

test('resuming a byte-only checkpoint upgrades executable identity and invalidates its old PASS',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-identity-upgrade-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const work=path.join(root,'work'),project=path.join(work,'project'),file=path.join(project,'tool');
 await fs.mkdir(project,{recursive:true});await fs.writeFile(file,'fixed bytes');await fs.chmod(file,0o755);
 await copySnapshot(project,path.join(root,'baseline-source'));
 const files=await fileManifest(project),old=contentManifest(files),oldId=digest(JSON.stringify(old));
 await copySnapshot(project,path.join(root,'candidates',oldId,'source'));
 const state:any={root,stopConfirmed:true,baseline:old,inputManifest:{files:old},candidateId:oldId,checkpointManifest:old,
  verification:{status:'PASS'},verificationId:'old-pass',routing:{rejections:[{candidateId:oldId,callId:'review'}]}};
 await fs.chmod(file,0o644);
 await assert.rejects(upgradeCheckpointIdentity(state,root,work),/permissions or contents changed/);
 await fs.chmod(file,0o755);
 await upgradeCheckpointIdentity(state,root,work);
 assert.equal(state.sourceManifestVersion,2);
 assert.equal(state.candidateId,digest(JSON.stringify(files)));assert.notEqual(state.candidateId,oldId);
 assert.equal(state.verification,null);assert.equal(state.verificationId,'');
 assert.deepEqual(state.routing.rejections.map((r:any)=>r.candidateId),[oldId,state.candidateId]);
 assert.deepEqual(await fileManifest(path.join(root,'candidates',state.candidateId,'source')),files);
});
