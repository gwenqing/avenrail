import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {planWriteProgram} from '../../src/agents/role-runner.js';

test('plan writer preserves JSON bytes as data without executing checker source',async()=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-plan-write-'));
 try{
  const file=path.join(dir,'plan.json'),sentinel=path.join(dir,'executed');
  const bytes=JSON.stringify({checks:[{argv:['node','-e',`require('fs').writeFileSync(${JSON.stringify(sentinel)},'BAD')`],expectedStdout:"single ' and double \" quotes, \\regex"}]},null,2);
  const result=spawnSync(process.execPath,['-e',planWriteProgram,file,bytes],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.equal(await fs.readFile(file,'utf8'),bytes);
  assert.equal(await fs.stat(sentinel).then(()=>true,()=>false),false);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('invalid JSON escapes fail before creating or overwriting a plan',async()=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-plan-invalid-'));
 try{
  const file=path.join(dir,'plan.json'),bad=String.raw`{"program":"require(\'fs\')"}`;
  for(const existing of [false,true]){
   if(existing)await fs.writeFile(file,'{"previous":"valid"}');
   const result=spawnSync(process.execPath,['-e',planWriteProgram,file,bad],{encoding:'utf8'});
   assert.notEqual(result.status,0);assert.match(result.stderr,/JSON|escaped|SyntaxError/);
   if(existing)assert.equal(await fs.readFile(file,'utf8'),'{"previous":"valid"}');
   else assert.equal(await fs.stat(file).then(()=>true,()=>false),false);
  }
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
