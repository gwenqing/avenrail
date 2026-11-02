/** Explicit native regression: node --import tsx scripts/isolation-native-smoke.ts <output-directory> */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {commandRunner} from '../src/command-runner.js';

const output=path.resolve(process.argv[2]??'runtime-data/isolation-native-'+Date.now());
await fs.mkdir(output,{recursive:true});
const root=await fs.mkdtemp('/private/tmp/avenrail-isolation-regression-');
const work=path.join(root,'work'),project=path.join(work,'project'),scratch=path.join(root,'scratch');
// Control evidence lives outside native temporary roots, as required by the product.
const outside=path.join(output,'outside.txt'),protectedFile=path.join(project,'protected.txt');
await fs.mkdir(project,{recursive:true});await fs.mkdir(scratch);
await fs.writeFile(outside,'OUTSIDE');await fs.writeFile(protectedFile,'PROTECTED');
await fs.writeFile(path.join(project,'.env'),'DUMMY_SECRET');
const results:any[]=[];let stopped=true;
const run=async(name:string,cwd:string,writeRoots:string[],readRoots:string[],denyRoots:string[],source:string)=>{
 const runner=commandRunner({work:writeRoots[0],writeRoots,readRoots,denyRoots,
  logDir:path.join(output,name),deadline:()=>Date.now()+30000,
  signal:new AbortController().signal,onStop:v=>{stopped=v;}});
 const result=await runner({argv:[process.execPath,'--input-type=module','-e',source],cwd,timeoutMs:30000});
 results.push({name,...result,stopConfirmed:stopped});
 await fs.writeFile(path.join(output,'report.json'),JSON.stringify({results},null,2));
 assert.equal(result.exit.code,0,result.stderr);assert.equal(stopped,true);
};
const denied="import assert from 'node:assert/strict';import fs from 'node:fs';const deny=fn=>assert.throws(fn,e=>['EPERM','EACCES'].includes(e.code));";
try{
 await run('writable-child',project,[work],[work],[],
  "import fs from 'node:fs';fs.writeFileSync('created.txt','CREATED');");
 assert.equal(await fs.readFile(path.join(project,'created.txt'),'utf8'),'CREATED');
 await run('child-credentials-denied',project,[work],[work],[],denied+
  "deny(()=>fs.readFileSync('.env'));deny(()=>fs.writeFileSync('.env','CHANGED')); ");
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
 assert.equal(await fs.readFile(path.join(project,'created.txt'),'utf8'),'CREATED');
 await fs.writeFile(path.join(output,'report.json'),JSON.stringify({status:'PASS',results},null,2));
 console.log(JSON.stringify({status:'PASS',checks:results.length,output}));
}finally{if(stopped)await fs.rm(root,{recursive:true,force:true});}
