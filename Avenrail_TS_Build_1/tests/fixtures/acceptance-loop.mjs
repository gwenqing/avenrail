// Runtime wiring test only. Model, sandbox and process ownership are explicit stubs.
// This does NOT establish native Codex performance, model judgment or macOS isolation.
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import vm from 'node:vm';
import * as nodeModule from 'node:module';
const src=fileURLToPath(new URL('../../src/',import.meta.url));
const hash=value=>createHash('sha256').update(value).digest('hex');
async function manifest(root){
 const files={};
 async function walk(dir){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const f=path.join(dir,e.name);if(e.isDirectory())await walk(f);else files[path.relative(root,f)]=hash(await fs.readFile(f));
 }}
 await walk(root);return files;
}
const atomic=async(file,value)=>{await fs.writeFile(file+'.tmp',JSON.stringify(value));await fs.rename(file+'.tmp',file);};
async function scenario(name){
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-loop-')),workspaces=[];
 const originalRepo=['existing-repo','claude-existing-repo'].includes(name)?path.join(root,'original'):undefined;
 if(originalRepo){await fs.mkdir(originalRepo);await fs.writeFile(path.join(originalRepo,'app.mjs'),'console.log(1);\n');await fs.writeFile(path.join(originalRepo,'untouched.txt'),'keep\n');}
 const originalFiles=originalRepo?await manifest(originalRepo):null;
 const automatic=name.startsWith('auto-')||name.startsWith('reuse-')||name.startsWith('claude-');
 const reuse=name.startsWith('reuse-')||name==='claude-repair';
 const design=name==='design'||name==='auto-design',omission=name==='omission'||name==='auto-omission';
 const original=design?'Only write a design document.':omission?'Return 2. Preserve input.':'Return 2.';
 const requirements=[{id:'R1',text:design?'Only write a design document.':'Return 2.',sourceQuote:design?original:'Return 2.',evidenceKind:design?'semantic':'behavior'}];
 if(omission)requirements.push({id:'R2',text:'Preserve input.',sourceQuote:'Preserve input.',evidenceKind:'behavior'});
 const steps=name==='no-contract'?['delegate','stop']:(name==='stale'||name==='syntax-repair')?['delegate','verify','verify','finalize','stop']:name==='downgrade'?['delegate','verify','delegate','stop']:['delegate','verify','finalize','stop'];
 let index=0,verifiers=0,executors=0,state,leasesReleased=0,commands=0,syntaxProbes=0;const roles=[],requestTrace=[];
 const initialListeners={sigint:process.listenerCount('SIGINT'),sigterm:process.listenerCount('SIGTERM')};
 const persist=async(file,value)=>{if(name==='metrics-write-error'&&path.basename(file)==='metrics.json')throw Error('Injected metrics write failure');if(name==='persistence-error'&&path.basename(file)==='run.json'&&value.calls?.some(c=>/executor$/.test(c.dir)))throw Error('Injected state persistence failure');return atomic(file,value);};
 const context=vm.createContext({process,console:{...console,log(){}},setTimeout,clearTimeout,AbortController,structuredClone,Buffer});
 const mappedFs={...fs,mkdtemp:async prefix=>{
  const dir=await fs.mkdtemp(prefix.startsWith('/private/tmp/avenrail-next-')?path.join(tmpdir(),'avenrail-loop-work-'):prefix);
  if(prefix.startsWith('/private/tmp/avenrail-next-'))workspaces.push(dir);return dir;
 }};
 const commandRunner=input=>async request=>{
  input.onStop(false);
  if(request.argv[2]?.includes('inside-canary')){
   await fs.writeFile(path.join(request.cwd,'inside-canary'),'OK');input.onStop(true);
   return {exit:{code:0},stdout:'OUTSIDE_READ_AND_WRITE_DENIED',stderr:'',timedOut:false};
  }
  if(request.argv[1]==='--check')syntaxProbes++;else commands++; // Parse-only diagnostics are not product checks.
  const r=spawnSync(request.argv[0],request.argv.slice(1),{cwd:request.cwd,encoding:'utf8',timeout:5000});
  const stdoutFile=path.join(root,'command-'+Date.now()+'-'+Math.random()+'.log');await fs.writeFile(stdoutFile,r.stdout??'');
  input.onStop(true);return {argv:request.argv,stdoutFile,exit:{code:r.status},stdout:r.stdout,stderr:r.stderr,timedOut:Boolean(r.error)};
 };
 async function execute(input){
  const role=path.basename(input.dir).replace(/^\d+-/,'');roles.push(role);requestTrace.push({role,promptBytes:Buffer.byteLength(input.prompt,'utf8'),sandbox:input.sandbox,scoped:input.scoped,loopback:input.loopback,threadId:input.threadId??null,hasSchema:Boolean(input.schema)});let response;
  if(role==='controller'){
   state=JSON.parse(input.prompt.slice(input.prompt.lastIndexOf('State:\n')+7));
   let kind=steps[index++]??'stop';
   if(automatic && name!=='auto-disabled')kind=index===1?'delegate':reuse&&index===2?'delegate':'stop';
   let taskView=null;
   if(index===1&&name!=='no-contract')taskView={requirements,preserve:[],unknowns:[],nextWork:[]};
   if(name==='downgrade'&&index===3)taskView={requirements:requirements.map(r=>({...r,evidenceKind:'semantic'})),preserve:[],unknowns:[],nextWork:[]};
   response={basedOnRevision:state.revision,reason:'Deterministic integration fixture',evidenceRefs:[],expectedObservation:'',kind,request:'Fixture action',candidateId:state.candidateId,verificationId:state.verificationId,session:'fresh',taskView,onSuccess:automatic?(kind==='delegate'?'verify-and-finalize':kind==='verify'?'finalize':'return'):'return',reuseVerificationId:reuse&&index===2?(state.reusablePlans[0]?.verificationId??'missing'):''};
   if(name==='reuse-tampered'&&index===2){const runRoot=path.resolve(input.dir,'../..');await fs.appendFile(path.join(runRoot,'verifications',response.reuseVerificationId,'plan.json'),' ');}
   if(name==='auto-forged')response.origin='controller-authorized-follow-up';
  }else if(role==='executor'){
   executors++;await fs.writeFile(path.join(input.work,'project',design?'DESIGN.md':'app.mjs'),design?'Interface: local function. Tradeoff: minimal scope.\n':reuse&&executors===1||name==='auto-fail'?'console.log(3);\n':'console.log(2);\n');
   if(name==='reuse-guard'&&executors===2)await fs.writeFile(path.join(input.work,'project','package.json'),'{}');
   response='Fixture artifact written';
  }else if(role==='verifier'){
   verifiers++;
   const persisted=JSON.parse(await fs.readFile(path.join(path.resolve(input.dir,'../..'),'run.json'),'utf8'));state.acceptanceContract=persisted.acceptanceContract;
   const plan={contractDigest:name==='stale'&&verifiers===2?'stale-contract':state.acceptanceContract.digest,coverage:'Fixture coverage',reuseGuards:[],checks:requirements.map(r=>({
    id:'check-'+r.id,requirement:r.text,sourceRefs:[design?'DESIGN.md':'app.mjs'],sourceQuote:r.sourceQuote,required:true,
    requirementIds:[r.id],evidenceKind:r.evidenceKind,assertion:{subject:design?'DESIGN.md':'app.mjs',exercise:design?'Read design':'Run program',expected:r.text},
    method:design?'semantic':'command',argv:design?[]:[process.execPath,'app.mjs'],expectedExit:0,expectedStdout:name==='downgrade'?'NOT_PRESENT':'2',timeoutMs:5000,service:null,steps:[]
   }))};
   if(name==='syntax-repair')plan.checks[0].argv=verifiers===1?[process.execPath,'-e','const broken = /unterminated(;']:[process.execPath,'--input-type=module','-e',"await import('./app.mjs')"];
   await fs.writeFile(path.join(input.scratch,'plan.json'),JSON.stringify(plan));response={planFile:'plan.json'};
  }else if(role==='semantic'){
   response={verdict:'PASS',evidencePaths:['DESIGN.md'],scope:'Fixture semantic judgment',limitations:'Stub, not a real model review'};
  }else if(role==='coverage'){
   if(name==='source-changed')await fs.writeFile(path.join(workspaces[0],'project','app.mjs'),'console.log(3);\n');
   response={complete:true,unverified:[],conflicts:[],corrections:[],requirements:(omission?requirements.slice(0,1):requirements).map(r=>({
    requirementId:r.id,text:r.text,sourceQuote:r.sourceQuote,method:design?'semantic':'machine',checkIds:['check-'+r.id],evidencePaths:design?['DESIGN.md']:[],verdict:'PASS',limitation:''
   }))};
  }else throw Error('Unexpected fixture role: '+role);
  await fs.writeFile(path.join(input.dir,'stdout.jsonl'),JSON.stringify({type:'item.completed',item:{type:'agent_message',text:typeof response==='string'?response:JSON.stringify(response)}})+'\n');
  if(role==='executor'&&(name==='stop-unconfirmed'||name==='auto-stop-unconfirmed'))return {work:input.work,status:'STOP_UNCONFIRMED',stopConfirmed:false,threadId:'fixture-thread'};
  if(role==='executor'&&(name==='partial-artifact'||name==='auto-partial'))return {work:input.work,status:'BLOCKED',stopConfirmed:true,threadId:'fixture-thread',failure:{category:'FIXTURE_INTERRUPTION'}};
  return {work:input.work,status:'GENERATED',stopConfirmed:true,threadId:'fixture-thread'};
 }
 const stubs={
  'node:fs':{promises:mappedFs},'node:path':{default:path},'node:url':{fileURLToPath},'node:crypto':{createHash},'node:child_process':{spawn},
  './plan-artifact.js':{readPlanArtifact:async(scratch,response)=>fs.readFile(path.join(scratch,response.planFile),'utf8')},
  './verification-tools.js':{planSchema:{required:['checks'],properties:{checks:{items:{required:['id'],properties:{id:{type:'string'}}}}}},webCheck:async()=>{throw Error('Unexpected web fixture');}},
  './command-runner.js':{commandRunner},
  './project.js':{digest:hash,fileManifest:manifest,projectFacts:async project=>({files:await manifest(project)}),sameFiles:(a,b)=>JSON.stringify(a)===JSON.stringify(b),copyInput:async(from,to)=>{await fs.cp(from,to,{recursive:true});return {source:from,head:null,gitStatus:null,metadataStatus:'NO_GIT',omissions:[],files:await manifest(to)};},writePatch:async(work,destination,run)=>{const result=await run({argv:['git','diff','--no-index','--binary','--','baseline','project'],cwd:work,timeoutMs:5000});if(![0,1].includes(result.exit.code))throw Error(result.stderr);await fs.writeFile(destination,result.stdout);return {bytes:Buffer.byteLength(result.stdout),sha256:hash(result.stdout),rawRef:result.stdoutFile,apply:'git apply -p2 change.patch'};},observeInput:async root=>({files:await manifest(root),head:null,gitStatus:null,metadataStatus:'NO_GIT'})},
  './executors/backend.js':{getBackend:id=>({id,execute:async input=>{const r=await execute(input);r.backend=id;const stream=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');r.outputMessage=JSON.parse(stream.trim()).item.text;return r;}})},
  './executors/codex.js':{execute,codexPath:process.execPath},'./process.js':{monitorOwned:()=>{}},
  './workspace.js':{acquireLease:async()=>({release:async()=>{leasesReleased++;}}),assertControlLocation:async()=>{}},'./run.js':{atomic:persist}
 };
 const modules=new Map();
 async function load(id){
  if(modules.has(id))return modules.get(id);
  let module;
  if(id==='node:perf_hooks') stubs[id]=await import(id);
  if(id==='node:module') stubs[id]=nodeModule;
  if(stubs[id]){const values=stubs[id];module=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value] of Object.entries(values))this.setExport(key,value);},{context});}
  else{
   const allowed=['role-limits','acceptance','coverage','plan-syntax','decision-schema','role-runner','verification','delivery','runtime-metrics','decision-context','run-store','follow-up','plan-reuse','executors/types','executors/output'];
   const name=id==='entry'?'next':allowed.find(name=>id==='./'+name+'.js');
   if(!name)throw Error('Unexpected module: '+id);
   const file=path.join(src,name+'.ts');const source=await fs.readFile(file,'utf8');
   const output=nodeModule.stripTypeScriptTypes?nodeModule.stripTypeScriptTypes(source,{mode:'strip',sourceUrl:file}):(await import('esbuild')).transformSync(source,{loader:'ts',format:'esm',target:'es2022',sourcefile:file}).code;
   module=new vm.SourceTextModule(output,{context,identifier:file,initializeImportMeta:meta=>{meta.url=new URL(file,'file:').href;}});
  }
  modules.set(id,module);return module;
 }
 try{
  const entry=await load('entry');await entry.link(id=>load(id));await entry.evaluate();
  const result=await entry.namespace.runNext({prompt:original,repo:originalRepo,maxSeconds:60,maxDecisions:name==='auto-budget'?1:24,followUps:name!=='auto-disabled',executor:name.startsWith('claude-')?'claude':'codex',dataDir:path.join(root,'data')});
  const saved=JSON.parse(await fs.readFile(path.join(result.root,'run.json'),'utf8'));
  const metrics=await fs.readFile(path.join(result.root,'metrics.json'),'utf8').then(JSON.parse).catch(()=>null);
  return {status:result.status,savedStatus:saved.status,executors,verifiers,commands,syntaxProbes,executorBackend:saved.executorBackend,executorSession:saved.executorSession,planRecords:saved.planRecords,contractDigest:saved.acceptanceContract?.digest,
   originalUnchanged:originalRepo?JSON.stringify(originalFiles)===JSON.stringify(await manifest(originalRepo)):null,
   patchExists:result.delivery&&originalRepo?await fs.stat(path.join(result.delivery,'change.patch')).then(s=>s.size>0,()=>false):false,
   metricsWarning:saved.metricsWarning??null,roles,requestTrace,metrics,stopConfirmed:result.stopConfirmed,leasesReleased,partial:result.partial??null,
   listenerDelta:{sigint:process.listenerCount('SIGINT')-initialListeners.sigint,sigterm:process.listenerCount('SIGTERM')-initialListeners.sigterm},
   candidateDigest:result.delivery?hash(JSON.stringify(await manifest(path.join(result.delivery,'source')))):null,
   callCount:result.calls.length,originalDeadline:result.deadline,startedAt:result.startedAt,
   history:JSON.parse(JSON.stringify(result.history)),verificationId:result.verificationId,
   artifactExists:result.delivery?await fs.stat(path.join(result.delivery,'report.json')).then(()=>true,()=>false):false};
 }catch(error){if(name!=='persistence-error')throw error;return {thrown:String(error),roles,leasesReleased,listenerDelta:{sigint:process.listenerCount('SIGINT')-initialListeners.sigint,sigterm:process.listenerCount('SIGTERM')-initialListeners.sigterm}};
 }finally{await fs.rm(root,{recursive:true,force:true});for(const workspace of workspaces)await fs.rm(workspace,{recursive:true,force:true});}
}
const names=['happy','design','omission','no-contract','stale','downgrade',...(process.argv.includes('--completion')?['syntax-repair','auto-happy','auto-design','auto-omission','auto-fail','auto-stop-unconfirmed','auto-partial','auto-budget','auto-disabled','reuse-repair','reuse-guard','reuse-tampered','claude-loop','claude-repair','claude-existing-repo']:[]),...(process.argv.includes('--p1')?['stop-unconfirmed','partial-artifact','persistence-error','existing-repo','metrics-write-error','source-changed']:[])];
const result={};for(const name of names)result[name]=await scenario(name);
console.log(JSON.stringify(result));
