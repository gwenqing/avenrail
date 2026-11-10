import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
import {test} from 'node:test';import assert from 'node:assert/strict';import {promises as fs} from 'node:fs';import {readPlanArtifact} from '../../src/acceptance/plan-artifact.js';
test('verifier artifact seals actual JSON and rejects unsafe or malformed sources',async()=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-test-'));
 try{
  const raw=JSON.stringify({coverage:'actual scope',checks:[{id:'real',argv:['node','-e','process.exit(1)']}]});
  await fs.writeFile(scratch+'/plan.json',raw);assert.equal(await readPlanArtifact(scratch,{planFile:'plan.json'}),raw);
  await assert.rejects(readPlanArtifact(scratch,{planFile:'../other.json'}));
  await fs.writeFile(scratch+'/plan.json','{}');await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
  await fs.writeFile(scratch+'/plan.json','bad JSON');await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
  await fs.unlink(scratch+'/plan.json');await fs.symlink('/etc/hosts',scratch+'/plan.json');await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
 }finally{await fs.rm(scratch,{recursive:true,force:true});}
});
