import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inlineNodeSyntaxProbe} from '../../src/acceptance/plan-syntax.js';

test('syntax probe parses real valid/invalid generated code without executing it',async()=>{
 const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-syntax-'));
 try{
  const sentinel=path.join(dir,'must-not-exist');
  const source=`require('node:fs').writeFileSync(${JSON.stringify(sentinel)},'EXECUTED');process.exit(9);`;
  const probe=inlineNodeSyntaxProbe(['node','-e',source])!;
  const file=path.join(dir,'source.cjs');await fs.writeFile(file,probe.source);
  const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,0,result.stderr);
  await assert.rejects(fs.access(sentinel));
  const invalid=inlineNodeSyntaxProbe(['node','-e','const broken = /unterminated(;'])!;
  await fs.writeFile(file,invalid.source);
  const error=spawnSync(process.execPath,['--check',file],{encoding:'utf8',timeout:5000});
  assert.notEqual(error.status,0);assert.match(error.stderr,/SyntaxError/);
  const module=inlineNodeSyntaxProbe([process.execPath,'--input-type=module','--eval','export const value = await Promise.resolve(1);'])!;
  assert.deepEqual(module.formats,['mjs']);const esmFile=path.join(dir,'source.mjs');await fs.writeFile(esmFile,module.source);
  const esm=spawnSync(process.execPath,['--check',esmFile],{encoding:'utf8',timeout:5000});
  assert.equal(esm.status,0,esm.stderr);
  const typedSupport=spawnSync(process.execPath,['-e','const value: number = 1;'],{encoding:'utf8',timeout:5000});
  if(typedSupport.status===0){
   const typed=inlineNodeSyntaxProbe(['node','-e','const value: number = 1;'+source])!;
   assert.equal(typed.typeErasure,true);const typedFile=path.join(dir,'typed.cjs');await fs.writeFile(typedFile,typed.source);
   const parsed=spawnSync(process.execPath,['--check',typedFile],{encoding:'utf8',timeout:5000});
   assert.equal(parsed.status,0,parsed.stderr);await assert.rejects(fs.access(sentinel));
  }
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('syntax probe never treats application arguments or alternate executables as Node source',()=>{
 for(const argv of [['node','app.mjs','--eval','not source'],['python','-e','code'],['./node','-e','code'],['node','--require','side-effects.cjs','-e','code']])
  assert.equal(inlineNodeSyntaxProbe(argv),undefined);
});
