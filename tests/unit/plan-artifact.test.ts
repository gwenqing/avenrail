import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
import {test} from 'node:test';import assert from 'node:assert/strict';import {promises as fs} from 'node:fs';import {collectPlanFragments,readPlanArtifact} from '../../src/acceptance/plan-artifact.js';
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

test('a manifest seals inline and standalone checks in declared dependency order with literal program text',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-check-manifest-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const write=(name:string,value:unknown)=>fs.writeFile(joinTempPath(scratch,name),JSON.stringify(value));
 const source='// A "quoted" longer observation\n'.repeat(5000);
 await fs.writeFile(joinTempPath(scratch,'check-observe.js'),source);
 const observe={id:'observe',method:'command',argv:['node','-e',{sourceFile:'check-observe.js'}]};
 const inline={id:'independent',method:'command',argv:['node','--version']};
 const verify={id:'verify',method:'command',dependsOn:['observe'],argv:['node','--version']};
 await write('item-a.json',verify);await write('item-z.json',observe);
 await write('item-unused.json',inline);
 const metadata={coverage:'one flow',contractDigest:'bound',reuseGuards:['interface.ts']};
 await write('plan.json',{...metadata,checks:[{checkFile:'item-z.json'},inline,{checkFile:'item-a.json'}]});
 const sealed=JSON.parse(await readPlanArtifact(scratch,{planFile:'plan.json'}));
 assert.deepEqual(sealed,{...metadata,checks:[{...observe,argv:['node','-e',source]},inline,verify]});
});

test('manifest entries reject escaping paths, mixed metadata, nested references, duplicates, symlinks and hardlinks',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-invalid-manifest-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const write=(name:string,value:unknown)=>fs.writeFile(joinTempPath(scratch,name),JSON.stringify(value));
 const check={id:'probe',method:'command',argv:['node','--version']};
 await write('item-valid.json',check);await write('item-origin.json',check);
 await fs.link(joinTempPath(scratch,'item-origin.json'),joinTempPath(scratch,'item-hardlink.json'));
 await fs.symlink(joinTempPath(scratch,'item-valid.json'),joinTempPath(scratch,'item-link.json'));
 await write('item-nested.json',{...check,checkFile:'item-valid.json'});
 await write('item-indirect.json',{checkFile:'item-valid.json'});
 const ref={checkFile:'item-valid.json'};
 for(const checks of [[{...ref,required:true}],[ref,ref],
   ...['../item-valid.json',joinTempPath(scratch,'item-valid.json'),'item-link.json','item-hardlink.json',
      'item-indirect.json','item-nested.json','check-instead.json','item-unknown.json'].map(checkFile=>[{checkFile}])]){
  await write('plan.json',{coverage:'scope',checks});
  await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
 }
});

test('stopped calls recover independent complete checks and unreferenced literal sources despite incomplete or unsafe siblings',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-fragments-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const file=(name:string)=>joinTempPath(scratch,name);
 const write=(name:string,value:unknown)=>fs.writeFile(file(name),JSON.stringify(value));
 const code='throw Error("must stay unexecuted");\n';
 const check={id:'complete',method:'command',argv:['node','-e',{sourceFile:'check-complete.js'}]};
 await write('item-b.json',check);await fs.writeFile(file('check-complete.js'),code);
 await fs.writeFile(file('plan.json'),'{"checks":[');await fs.writeFile(file('item-a.json'),'{"id":');
 await write('item-c.json',{id:'unfinished',method:'command'});
 await write('item-d.json',{...check,id:'bad',argv:['node','-e',{sourceFile:'../check-secret'}]});
 await write('item-e.json',check);
 await fs.writeFile(file('check-orphan.py'),'raise RuntimeError("unexecuted")\n');
 await fs.writeFile(file('check-invalid.bin'),Buffer.from([0xff,0xfe]));
 await fs.writeFile(file('check-nul.data'),Buffer.from([65,0,66]));
 await fs.symlink(file('check-orphan.py'),file('check-soft.py'));
 await fs.link(file('item-a.json'),file('check-hard.js'));
 const result=await collectPlanFragments(scratch);
 assert.deepEqual(result,{checks:[{...check,argv:['node','-e',code]}],sources:{'check-orphan.py':'raise RuntimeError("unexecuted")\n'}});
 await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
});

test('oversized fragments cannot consume the recovery budget or suppress another small item, and confirmed manifests share a total size bound',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-fragment-budget-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const file=(name:string)=>joinTempPath(scratch,name);
 const write=(name:string,value:unknown)=>fs.writeFile(file(name),JSON.stringify(value));
 await fs.writeFile(file('item-a.json'),'x'.repeat(2*1024*1024+1));
 const probe={id:'b',method:'command',argv:['node','--version']};
 await write('item-b.json',probe);
 await fs.writeFile(file('check-a.js'),'\\'.repeat(1100000));
 await fs.writeFile(file('check-b.js'),'y'.repeat(1200000));
 await fs.writeFile(file('check-c.py'),'z'.repeat(1200000));
 await fs.writeFile(file('check-d.py'),'small');
 const archive=await collectPlanFragments(scratch);
 assert.ok(Buffer.byteLength(JSON.stringify(archive))<=2*1024*1024);
 assert.deepEqual(archive.checks,[probe]);
 assert.deepEqual(Object.keys(archive.sources),['check-b.js','check-d.py']);
 await write('item-c.json',{...probe,id:'c',argv:['node','-e',{sourceFile:'check-b.js'}]});
 await write('item-d.json',{...probe,id:'d',argv:['node','-e',{sourceFile:'check-c.py'}]});
 await write('plan.json',{coverage:'scope',checks:[{checkFile:'item-c.json'},{checkFile:'item-d.json'}]});
 await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
});

test('source arguments retain literal program bytes at sealing and run without the planning workspace',async t=>{
 const {spawnSync}=await import('node:child_process');
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-literal-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const source=String.raw`const assert=require("node:assert/strict");
assert.match("row 2: invalid", /row 2\b/);
assert.equal('a"b', "a\u0022b");`+'\n';
 await fs.writeFile(joinTempPath(scratch,'check-match.js'),source);
 const plan={coverage:'sample',checks:[{id:'match',method:'command',argv:[process.execPath,'-e',{sourceFile:'check-match.js'}]}]};
 await fs.writeFile(joinTempPath(scratch,'plan.json'),JSON.stringify(plan));
 const sealed=JSON.parse(await readPlanArtifact(scratch,{planFile:'plan.json'}));
 await fs.unlink(joinTempPath(scratch,'check-match.js'));
 assert.equal(sealed.checks[0].argv[2],source);
 const r=spawnSync(process.execPath,sealed.checks[0].argv.slice(1),{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});

test('source arguments only read regular role-owned files within the plan budget',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-read-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 const original=joinTempPath(scratch,'check-original.js');
 await fs.writeFile(original,'some bytes');
 await fs.link(original,joinTempPath(scratch,'check-hard.js'));
 await fs.symlink(original,joinTempPath(scratch,'check-symlink.js'));
 await fs.writeFile(joinTempPath(scratch,'check-large.py'),'x'.repeat(1100000));
 for(const argv of [
  ['node','-e',{sourceFile:'../check-outside.js'}],['node','-e',{sourceFile:original}],
  ['node','-e',{sourceFile:'check-hard.js'}],['node','-e',{sourceFile:'check-symlink.js'}],
  [{sourceFile:'check-large.py'}],['python','-c',{sourceFile:'check-large.py'},{sourceFile:'check-large.py'}]
 ]){
  await fs.writeFile(joinTempPath(scratch,'plan.json'),JSON.stringify({coverage:'test',checks:[{method:'command',argv}]}));
  await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}));
 }
});

test('embedded Node source requires an evaluation argument',async t=>{
 const scratch=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-plan-node-'));
 t.after(()=>fs.rm(scratch,{recursive:true,force:true}));
 await fs.writeFile(joinTempPath(scratch,'check-example.js'),'process.exit(0);');
 const check={method:'command',argv:[process.execPath,{sourceFile:'check-example.js'}]};
 await fs.writeFile(joinTempPath(scratch,'plan.json'),JSON.stringify({coverage:'example',checks:[check]}));
 await assert.rejects(readPlanArtifact(scratch,{planFile:'plan.json'}),/first argument as a script filename/);
});
