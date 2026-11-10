import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {prepareDependencies} from '../../src/runtime/dependencies.js';
import {fileManifest,sameFiles,writePatch} from '../../src/workspace/project.js';
import {loadTaskEnvironment} from '../../src/runtime/task-environment.js';
const output=path.resolve(process.argv[2]);await fs.mkdir(output,{recursive:false});const project=path.join(output,'project');await fs.mkdir(project);
const report:any={scope:'Actual bounded npm install, explicit environment, streamed large binary patch and fresh patch application',startedAt:Date.now()};
const deadline=Date.now()+300000;let stopped=true;const context={work:output,deadline:()=>deadline,signal:new AbortController().signal,onStop:(v:boolean)=>{stopped=v;},logDir:path.join(output,'commands')};
try{
 await fs.writeFile(path.join(project,'package.json'),JSON.stringify({name:'avenrail-runtime-install-check',version:'1.0.0',private:true,type:'module',dependencies:{kleur:'4.1.5'}}));
 const run=commandRunner(context);
 report.lock=await run({argv:['npm','install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund','--cache',path.join(output,'dependency-cache')],cwd:project,network:'dependencies',timeoutMs:120000});assert.equal(report.lock.exit.code,0,report.lock.stderr);
 report.install=await prepareDependencies({project,work:output,logDir:path.join(output,'install'),allowDownloads:true,deadline:()=>deadline,signal:context.signal,onStop:context.onStop});
 const config=path.join(output,'task.env');await fs.writeFile(config,'APP_TEST_VALUE=runtime-config-verified\n');const env=await loadTaskEnvironment(config);
 const configured=commandRunner({...context,taskEnvironment:env.values});
 report.import=await configured({argv:[process.execPath,'--input-type=module','-e',"import assert from 'node:assert/strict';import kleur from 'kleur';assert.equal(typeof kleur.red,'function');assert.equal(process.env.APP_TEST_VALUE,'runtime-config-verified');console.log('DEPENDENCY_AND_ENVIRONMENT_PASS')"],cwd:project,timeoutMs:15000});assert.equal(report.import.exit.code,0,report.import.stderr);
 const patches=path.join(output,'patches');await fs.mkdir(path.join(patches,'baseline'),{recursive:true});await fs.mkdir(path.join(patches,'project'));await fs.writeFile(path.join(patches,'project','binary.dat'),randomBytes(27*1024*1024));
 const patchFile=path.join(patches,'change.patch'),patchRun=commandRunner({...context,work:patches});report.patch=await writePatch(patches,patchFile,patchRun);assert.ok(report.patch.bytes>32*1024*1024);
 const applied=path.join(patches,'applied');await fs.mkdir(applied);report.apply=await patchRun({argv:['git','apply','-p2',patchFile],cwd:applied,timeoutMs:30000});assert.equal(report.apply.exit.code,0,report.apply.stderr);assert.equal(sameFiles(await fileManifest(applied),await fileManifest(path.join(patches,'project'))),true);assert.equal(stopped,true);
 report.status='PASS';
}catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
report.endedAt=Date.now();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({output,status:report.status,error:report.error}));
