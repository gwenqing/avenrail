import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {supervisorDiagnosticRoots,supervisorEvidenceRefs,runtimeRepairChanges} from '../../src/orchestration/supervisor-policy.js';

test('stopped-task diagnosis may inspect and cite its exact durable workspace, including the root listing',async t=>{
 const base=await fs.mkdtemp(path.join(tmpdir(),'avenrail-unified-evidence-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const data=path.join(base,'records'),runtime=path.join(base,'runtime'),attempt=path.join(base,'attempt');
 const id='run',root=path.join(data,'runs',id),work=path.join(data,'workspaces',id);
 for(const dir of [runtime,attempt,root,work])await fs.mkdir(dir,{recursive:true});
 await fs.writeFile(path.join(work,'partial.txt'),'retained effects');
 const roots=await supervisorDiagnosticRoots(runtime,attempt,data,{id,root,work,stopConfirmed:true});
 assert.ok(roots.includes(await fs.realpath(work)));
 await supervisorEvidenceRefs([work,path.join(work,'partial.txt'),root],attempt,roots);
 const other=path.join(data,'workspaces','other-run');await fs.mkdir(other);
 await assert.rejects(supervisorEvidenceRefs([other],attempt,roots),/escaped/);
 for(const state of [{id,root,work,stopConfirmed:false},{id,root,work:other,stopConfirmed:true}]){
  const rejected=await supervisorDiagnosticRoots(runtime,attempt,data,state);
  assert.equal(rejected.includes(work),false);assert.equal(rejected.includes(other),false);
 }
});

test('a recorded workspace cannot expand supervisor reads through a symlink',async t=>{
 const base=await fs.mkdtemp(path.join(tmpdir(),'avenrail-unified-symlink-'));t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const data=path.join(base,'records'),outside=path.join(base,'outside'),id='run';
 await fs.mkdir(path.join(data,'workspaces'),{recursive:true});await fs.mkdir(outside);
 const work=path.join(data,'workspaces',id);await fs.symlink(outside,work,'dir');
 await assert.rejects(supervisorDiagnosticRoots(base,base,data,{id,root:path.join(data,'runs',id),work,stopConfirmed:true}),/identity escaped/);
});

test('runtime repair cannot weaken the merged scope, implementation or checker gates',()=>{
 for(const file of ['src/acceptance/scope-audit.ts','src/agents/implementation-handoff.ts','src/acceptance/plan-preflight.ts']){
  assert.throws(()=>runtimeRepairChanges({[file]:'original'},{[file]:'weakened'}),/protected/);
  assert.throws(()=>runtimeRepairChanges({[file]:'original'},{}),/protected/);
 }
});
