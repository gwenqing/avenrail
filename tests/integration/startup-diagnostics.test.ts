import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {commandRunner} from '../../src/runtime/command-runner.js';
import {browserCacheRoot} from '../../src/verification/browser.js';
import {withService,serviceStartupDiagnostic} from '../../src/runtime/service-runner.js';
import {projectFacts} from '../../src/workspace/project.js';
import {buildDecisionContext} from '../../src/orchestration/decision-context.js';
import {decisionOutputSchema} from '../../src/orchestration/decision-schema.js';

// Direct process isolation is a test double; these checks do not prove sandbox enforcement.
const direct={id:'test-direct',launch:(input:any)=>({executable:input.argv[0],argv:input.argv.slice(1)})};
test('isolated command keeps private HOME and receives only the trusted browser cache',async()=>{
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-browser-env-'));let roots:string[]=[];
 try{
  const context={work,deadline:()=>Date.now()+10000,signal:new AbortController().signal,onStop:()=>{},isolation:{...direct,launch:(i:any)=>{roots=i.readRoots;return direct.launch(i);}}};
  const run=commandRunner(context);
  const r=await run({argv:[process.execPath,'-e','console.log(JSON.stringify({home:process.env.HOME,cache:process.env.PLAYWRIGHT_BROWSERS_PATH,key:process.env.OPENAI_API_KEY}))'],cwd:work,timeoutMs:3000});
  assert.equal(r.exit.code,0);assert.deepEqual(JSON.parse(r.stdout),{home:work,cache:browserCacheRoot()});assert(roots.includes(browserCacheRoot()));
  await assert.rejects(run({argv:[process.execPath],cwd:work,timeoutMs:1000,env:{PLAYWRIGHT_BROWSERS_PATH:'/untrusted'}}),/Unauthorized/);
 }finally{await fs.rm(work,{recursive:true,force:true});}
});
test('early service failure preserves actual stdout error, exit status and confirmed cleanup',async()=>{
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-service-error-'));
 try{
  const r=await withService({work,deadline:()=>Date.now()+10000,signal:new AbortController().signal,onStop:()=>{},isolation:direct},work,{argv:[process.execPath,'-e',`console.log(JSON.stringify({stage:'browser-launch',error:'Executable does not exist'}));console.error('generic warning');process.exit(17)`],readyPath:'/',readyStatus:200,timeoutMs:3000},async()=>assert.fail('unready service must never be observed'));
  assert.match(r.error!,/Executable does not exist/);assert.match(r.error!,/17/);assert.equal(r.service.ready,false);assert.equal(r.service.closed,true);assert.equal(r.service.cleanup.exit.code,17);
 }finally{await fs.rm(work,{recursive:true,force:true});}
});
test('explicit root inspection is not starved by generated copies',async()=>{
 const project=await fs.mkdtemp(path.join(tmpdir(),'avenrail-inspect-'));
 try{
  for(let i=0;i<30;i++){const dir=path.join(project,'.local','copy-'+i);await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'README.md'),'nested');}
  await fs.mkdir(path.join(project,'src'));await fs.writeFile(path.join(project,'src/lifecycle.ts'),'ROOT_DIAGNOSTIC');
  const facts=await projectFacts(project,'Read project/src/lifecycle.ts, exclude .local copies');assert.equal(facts.contents['src/lifecycle.ts'],'ROOT_DIAGNOSTIC');assert.equal(Object.keys(facts.contents).length,1);
 }finally{await fs.rm(project,{recursive:true,force:true});}
});
test('controller sees service launch evidence and schema disallows empty contract updates',()=>{
 const observation={status:'ERROR',services:[{ready:false,closed:true,cleanup:{exit:{code:1},stdout:'REAL_BROWSER_FAILURE',stderr:'warning',stdoutFile:'/raw/stdout'}}]};
 const state={root:'/records',history:[],calls:[],verification:{observations:[observation]},taskView:{requirements:[]}};
 const v=buildDecisionContext(state,{files:{}},'/facts');assert.equal(v.verification!.observations[0].services[0].cleanup.stdoutTail,'REAL_BROWSER_FAILURE');
 const schema=decisionOutputSchema({original:'Return 2.',revision:0,candidateId:'',verificationId:'',canFinalize:false,previousQuotes:[],reusableIds:[]});
 assert.equal(schema.properties.taskView.anyOf.find((b:any)=>b.type==='object').properties.requirements.minItems,1);
});

test('browser path and nested launch failures produce distinct actionable diagnostics',()=>{
 assert.equal(serviceStartupDiagnostic("browserType.launch: Executable doesn't exist at /scratch/chrome",'').category,'BROWSER_EXECUTABLE_MISSING');
 const nested=serviceStartupDiagnostic('','bootstrap_check_in org.chromium.Chromium.MachPortRendezvousServer: Permission denied');
 assert.equal(nested.category,'NESTED_BROWSER_DENIED');assert.match(nested.nextAction,/runtime-managed/);assert.match(nested.nextAction,/Do not disable/);
});
