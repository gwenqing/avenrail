import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
/** Explicit native regression: node --import tsx tests/native/isolation-native-smoke.ts <output-directory> */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {commandRunner} from '../../src/runtime/command-runner.js';

import {codexIsolation} from '../../src/runtime/isolation.js';
const output=path.resolve(process.argv[2]??'runtime-data/isolation-native-'+Date.now());
await fs.mkdir(output,{recursive:true});
const root=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-isolation-regression-'));
const work=path.join(root,'work'),project=path.join(work,'project'),scratch=path.join(root,'scratch');
// Control evidence lives outside native temporary roots, as required by the product.
const outside=path.join(output,'outside.txt'),protectedFile=path.join(project,'protected.txt');
await fs.mkdir(project,{recursive:true});await fs.mkdir(scratch);
await fs.writeFile(outside,'OUTSIDE');await fs.writeFile(protectedFile,'PROTECTED');
await fs.writeFile(path.join(project,'.env'),'DUMMY_SECRET');
await fs.mkdir(path.join(project,'.aws'));await fs.writeFile(path.join(project,'.aws','credentials'),'DUMMY_CREDENTIAL');
const results:any[]=[];let stopped=true;
const run=async(name:string,cwd:string,writeRoots:string[],readRoots:string[],denyRoots:string[],source:string)=>{
 const runner=commandRunner({isolation:codexIsolation,work:writeRoots[0],writeRoots,readRoots,denyRoots,
  logDir:path.join(output,name),deadline:()=>Date.now()+30000,
  signal:new AbortController().signal,onStop:v=>{stopped=v;}});
 const result=await runner({argv:[process.execPath,'--input-type=module','-e',source],cwd,timeoutMs:30000});
 results.push({name,...result,stopConfirmed:stopped});
 await fs.writeFile(path.join(output,'report.json'),JSON.stringify({results},null,2));
 assert.equal(result.exit.code,0,result.stderr);assert.equal(stopped,true);
};
// Linux mount namespaces return EROFS for read-only mounts and ENOENT for
// hidden paths. Every operation must still throw; host contents are checked below.
const denialCodes=process.platform==='linux'?['EPERM','EACCES','EROFS','ENOENT']:['EPERM','EACCES'];
const denied="import assert from 'node:assert/strict';import fs from 'node:fs';const deny=fn=>assert.throws(fn,e=>"+JSON.stringify(denialCodes)+".includes(e.code));";
try{
 await run('writable-child',project,[work],[work],[],
  "import fs from 'node:fs';fs.writeFileSync('created.txt','CREATED');");
 assert.equal(await fs.readFile(path.join(project,'created.txt'),'utf8'),'CREATED');
 await run('child-credentials-denied',project,[work],[work],[],denied+
  "deny(()=>fs.readFileSync('.env'));deny(()=>fs.writeFileSync('.env','CHANGED')); ");
 await run('credential-directory-denied',project,[work],[work],[],denied+
  "deny(()=>fs.readFileSync('.aws/credentials'));deny(()=>fs.writeFileSync('.aws/credentials','CHANGED')); ");
 await run('outside-denied',project,[work],[work],[],denied+
  `deny(()=>fs.readFileSync(${JSON.stringify(outside)}));deny(()=>fs.writeFileSync(${JSON.stringify(outside)},'CHANGED'));`);
 await run('explicit-denial',project,[work],[work],[protectedFile],denied+
  `deny(()=>fs.readFileSync(${JSON.stringify(protectedFile)}));deny(()=>fs.writeFileSync(${JSON.stringify(protectedFile)},'CHANGED'));`);
 await run('readonly-role',project,[scratch],[project],[],denied+
  "assert.equal(fs.readFileSync('created.txt','utf8'),'CREATED');deny(()=>fs.writeFileSync('created.txt','CHANGED'));"+
  `fs.writeFileSync(${JSON.stringify(path.join(scratch,'plan.json'))},'{}');`);
 await run('explicit-readonly-child',project,[work],[project],[],denied+
  "assert.equal(fs.readFileSync('created.txt','utf8'),'CREATED');deny(()=>fs.writeFileSync('created.txt','CHANGED')); ");
 assert.equal(await fs.readFile(outside,'utf8'),'OUTSIDE');
 assert.equal(await fs.readFile(protectedFile,'utf8'),'PROTECTED');
 assert.equal(await fs.readFile(path.join(project,'.env'),'utf8'),'DUMMY_SECRET');
 assert.equal(await fs.readFile(path.join(project,'.aws','credentials'),'utf8'),'DUMMY_CREDENTIAL');
 assert.equal(await fs.readFile(path.join(project,'created.txt'),'utf8'),'CREATED');
 await fs.writeFile(path.join(output,'report.json'),JSON.stringify({status:'PASS',results},null,2));
 console.log(JSON.stringify({status:'PASS',checks:results.length,output}));
}finally{if(stopped)await fs.rm(root,{recursive:true,force:true});}
