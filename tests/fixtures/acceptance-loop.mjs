// Runtime wiring test only. Model, sandbox and process ownership are explicit stubs.
// This does NOT establish native Codex performance, model judgment or macOS isolation.
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import vm from 'node:vm';
import * as nodeModule from 'node:module';
const layout={"cli": "cli/cli", "doctor": "cli/doctor", "preview-next": "cli/preview-next", "next": "orchestration/next", "run": "orchestration/run", "supervisor": "orchestration/supervisor", "supervisor-worker": "orchestration/supervisor-worker", "supervisor-runtime": "orchestration/supervisor-runtime", "supervisor-policy": "orchestration/supervisor-policy", "supervisor-progress": "orchestration/supervisor-progress", "supervisor-watchdog": "orchestration/supervisor-watchdog", "recovery": "orchestration/recovery", "crash-recovery": "orchestration/crash-recovery", "follow-up": "orchestration/follow-up", "decision-context": "orchestration/decision-context", "decision-schema": "orchestration/decision-schema", "feedback": "orchestration/feedback", "failure-diagnosis": "orchestration/failure-diagnosis", "role-runner": "agents/role-runner", "role-limits": "agents/role-limits", "native-tools": "agents/native-tools", "implementation-handoff": "agents/implementation-handoff", "acceptance": "acceptance/acceptance", "coverage": "acceptance/coverage", "scope-audit": "acceptance/scope-audit", "plan-artifact": "acceptance/plan-artifact", "plan-syntax": "acceptance/plan-syntax", "plan-preflight": "acceptance/plan-preflight", "plan-batches": "acceptance/plan-batches", "plan-reuse": "acceptance/plan-reuse", "review-evidence": "acceptance/review-evidence", "success-marker": "acceptance/success-marker", "verification": "verification/verification", "verification-tools": "verification/verification-tools", "verification-recovery": "verification/verification-recovery", "browser": "verification/browser", "browser-actions": "verification/browser-actions", "web": "verification/web", "errors": "runtime/errors", "process": "runtime/process", "process-scope": "runtime/process-scope", "permissions": "runtime/permissions", "isolation": "runtime/isolation", "command-runner": "runtime/command-runner", "service-runner": "runtime/service-runner", "static-server": "runtime/static-server", "deadline-timer": "runtime/deadline-timer", "task-environment": "runtime/task-environment", "dependencies": "runtime/dependencies", "workspace": "workspace/workspace", "project": "workspace/project", "delivery": "delivery/delivery", "run-store": "state/run-store", "runtime-metrics": "state/runtime-metrics", "checkpoint": "state/checkpoint", "operator-observations": "state/operator-observations", "executors/output": "backends/output", "executors/types": "backends/types", "executors/events": "backends/events", "executors/claude": "backends/claude", "executors/tool-broker": "backends/tool-broker", "executors/codex": "backends/codex", "executors/backend": "backends/backend"};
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
 const routed=name.startsWith('routing-');
 const stagedDelivery=name.startsWith('staged-delivery-');
 const originalRepo=(stagedDelivery||['existing-repo','claude-existing-repo'].includes(name))?path.join(root,'original'):undefined;
 if(originalRepo){await fs.mkdir(originalRepo);await fs.writeFile(path.join(originalRepo,'app.mjs'),'console.log(1);\n');await fs.writeFile(path.join(originalRepo,'untouched.txt'),'keep\n');}
 const originalFiles=originalRepo?await manifest(originalRepo):null;
 const automatic=name.startsWith('auto-')||name.startsWith('reuse-')||name.startsWith('claude-');
 const reuse=name.startsWith('reuse-')||name==='claude-repair';
 const design=name==='design'||name==='auto-design'||name==='document-audit',omission=name==='omission'||name==='auto-omission';
 const scopeCase=name==='scope-missing'||name==='scope-repair';
 const deliveryQuote='Avenrail delivers the source snapshot and input-baseline patch.';
 const original=stagedDelivery?'Return 2. '+deliveryQuote:design?(name==='document-audit'?'Produce an audit report.':'Only write a design document.'):(omission||scopeCase)?'Return 2. Preserve input.':'Return 2.';
 const requirements=[{id:'R1',text:design?(name==='document-audit'?'Produce an audit report.':'Only write a design document.'):'Return 2.',sourceQuote:design?original:'Return 2.',evidenceKind:design?'semantic':'behavior'}];
 if(omission||scopeCase)requirements.push({id:'R2',text:'Preserve input.',sourceQuote:'Preserve input.',evidenceKind:'behavior'});
 const unlimitedResume=name==='unlimited-resume';
 const steps=name==='routing-quality'?['delegate','delegate','verify','finalize']:name==='plan-stall'?['delegate','verify','inspect','verify','verify','verify']:name==='plan-feedback-repair'?['delegate','verify','verify','finalize']:name==='audit-only'?['delegate','verify','stop']:name==='audit-repair'?['delegate','delegate','verify','finalize']:name==='scope-missing'?['delegate','stop']:name==='scope-repair'?['delegate','delegate','verify','finalize']:unlimitedResume?['delegate','delegate','verify','finalize']:name==='no-contract'?['delegate','stop']:(name==='stale'||name==='syntax-repair')?['delegate','verify','verify','finalize','stop']:name==='downgrade'?['delegate','verify','delegate','stop']:['delegate','verify','finalize','stop'];
 let executorWorkspace;let index=0,verifiers=0,executors=0,state,leasesReleased=0,commands=0,syntaxProbes=0;const roles=[],requestTrace=[];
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
  if(name==='staged-delivery-bad-patch'&&request.argv[0]==='git'&&request.argv[1]==='apply'){
   await fs.writeFile(request.argv.at(-1),'invalid patch content');
  }
  if(request.argv[1]==='--check')syntaxProbes++;else commands++; // Parse-only diagnostics are not product checks.
  const r=spawnSync(request.argv[0],request.argv.slice(1),{cwd:request.cwd,encoding:'utf8',timeout:5000});
  const stdoutFile=path.join(root,'command-'+Date.now()+'-'+Math.random()+'.log');await fs.writeFile(stdoutFile,r.stdout??'');
  input.onStop(true);return {argv:request.argv,stdoutFile,exit:{code:r.status},stdout:r.stdout,stderr:r.stderr,timedOut:Boolean(r.error)};
 };
 async function execute(input){
  const role=path.basename(input.dir).replace(/^\d+-/,'');roles.push(role);requestTrace.push({role,promptBytes:Buffer.byteLength(input.prompt,'utf8'),sandbox:input.sandbox,scoped:input.scoped,loopback:input.loopback,threadId:input.threadId??null,hasSchema:Boolean(input.schema),model:input.model??null,unlimited:input.deadline===Infinity});let response;
  if(role==='controller'){
   state=JSON.parse(input.prompt.slice(input.prompt.lastIndexOf('State:\n')+7));
   let kind=steps[index++]??'stop';
   if(automatic && name!=='auto-disabled')kind=index===1?'delegate':reuse&&index===2?'delegate':'stop';
   let taskView=null;
   if(index===1&&name!=='no-contract')taskView={requirements,preserve:[],unknowns:[],nextWork:[]};
   if(scopeCase&&index===1)taskView={requirements:requirements.slice(0,1),preserve:[],unknowns:[],nextWork:[]};
   if(name==='scope-repair'&&index===2)taskView={requirements,preserve:[],unknowns:[],nextWork:[]};
   if(name==='stale'&&index===3){const dir=path.join(path.resolve(input.dir,'../..'),'plan-batches');for(const entry of await fs.readdir(dir,{withFileTypes:true}))if(entry.isDirectory()){const file=path.join(dir,entry.name,'0.json');const plan=JSON.parse(await fs.readFile(file,'utf8'));plan.contractDigest='stale-contract';await fs.writeFile(file,JSON.stringify(plan));}}
   if(name==='downgrade'&&index===3)taskView={requirements:requirements.map(r=>({...r,evidenceKind:'semantic'})),preserve:[],unknowns:[],nextWork:[]};
   response={basedOnRevision:state.revision,reason:'Deterministic integration fixture',evidenceRefs:[],expectedObservation:'',kind,request:'Fixture action',candidateId:state.candidateId,verificationId:state.verificationId,session:unlimitedResume&&index===2?'reuse':'fresh',taskView,onSuccess:automatic?(kind==='delegate'?'verify-and-finalize':kind==='verify'?'finalize':'return'):'return',reuseVerificationId:reuse&&index===2?(state.reusablePlans[0]?.verificationId??'missing'):''};
   if(name==='reuse-tampered'&&index===2){const runRoot=path.resolve(input.dir,'../..');await fs.appendFile(path.join(runRoot,'verifications',response.reuseVerificationId,'plan.json'),' ');}
   if(name==='routing-quality'&&index===2)Object.assign(response,{nextExecutor:'claude',reason:'Repair the missing implementation',expectedObservation:'app.mjs exists',evidenceRefs:state.qualityEvidence});
   if(name==='auto-forged')response.origin='controller-authorized-follow-up';
  }else if(role==='scope-audit'){
   const persisted=JSON.parse(await fs.readFile(path.join(path.resolve(input.dir,'../..'),'run.json'),'utf8'));
   const registered=persisted.acceptanceContract.requirements;
   const missing=scopeCase?requirements.filter(r=>!registered.some(x=>x.id===r.id)):[];
   response={reviewedRequirementIds:registered.map(r=>r.id),missing,limitations:[],deliverables:[{id:'product',kind:design?'document':'implementation',description:stagedDelivery?'Program that returns 2':original,sourceQuote:stagedDelivery?'Return 2.':original,requirementIds:[...registered,...missing].map(r=>r.id)}]};
   if(stagedDelivery)response.deliverables.push({id:'bundle',kind:'implementation',stage:'cli-delivery',description:deliveryQuote,sourceQuote:deliveryQuote,requirementIds:['R1']});
  }else if(role==='candidate-readiness'){
   if(stagedDelivery){
    const schema=JSON.parse(await fs.readFile(input.schema,'utf8'));
    if(Object.hasOwn(schema.properties,'contractProblems')||input.prompt.includes('"id":"bundle"'))throw Error('Execution findings or CLI artifacts leaked into the structural review contract');
   }
   const product=path.join(input.work,'project');
   const expected=design?'DESIGN.md':'app.mjs';
   const present=await fs.readFile(path.join(product,expected),'utf8').then(s=>s.trim().length>0,()=>false);
   response={contractProblems:[],deliverables:[{deliverableId:'product',present,artifactKind:present?(design?'document':'implementation'):'document',evidencePaths:present?[expected]:[],reason:present?'Read the requested artifact':'Only audit output exists; executable artifact is missing'}]};
  }else if(role==='executor'){
   executorWorkspace=input.work;executors++;
   if(name==='routing-quality'&&executors===1||name==='audit-only'||name==='audit-repair'&&executors===1||name==='staged-delivery-no-source'){
    if(name==='staged-delivery-no-source')await fs.unlink(path.join(input.work,'project','app.mjs'));
    await fs.writeFile(path.join(input.work,'project','scope-audit.json'),JSON.stringify({complete:false}));
    response='Audit complete; implementation claimed ready';
   }else {await fs.writeFile(path.join(input.work,'project',design?'DESIGN.md':'app.mjs'),design?'Interface: local function. Tradeoff: minimal scope.\n':reuse&&executors===1||name==='auto-fail'?'console.log(3);\n':'console.log(2);\n');
   if(name==='reuse-guard'&&executors===2)await fs.writeFile(path.join(input.work,'project','package.json'),'{}');
   response='Fixture artifact written';}

  }else if(role==='verifier'){
   if(stagedDelivery){
    const runRoot=path.resolve(input.dir,'../..');
    if((await fs.readdir(runRoot)).some(file=>file.startsWith('delivery-preparation-')))throw Error('Delivery prepared before independent verification');
   }
   verifiers++;
   const persisted=JSON.parse(await fs.readFile(path.join(path.resolve(input.dir,'../..'),'run.json'),'utf8'));state.acceptanceContract=persisted.acceptanceContract;
   const retryCase=name==='plan-stall'||name==='plan-feedback-repair';
   const badDraft=retryCase && (name==='plan-stall'||verifiers<=2);
   if(retryCase && verifiers>1){
    const ref=input.prompt.match(/Read the rejected draft and its diagnostic for this planning group at (.+?)\. Correct the draft/);
    if(!ref)throw Error('Missing rejected draft reference');
    const feedback=JSON.parse(await fs.readFile(ref[1],'utf8'));
    if(!feedback.error.includes(state.acceptanceContract.digest)||feedback.draft.contractDigest!=='wrong-'+(verifiers-1))throw Error('Draft not paired with its actual diagnostic');
   }
   const plan={contractDigest:badDraft?'wrong-'+verifiers:name==='stale'&&verifiers>=2?'stale-contract':state.acceptanceContract.digest,coverage:'Fixture coverage',reuseGuards:[],checks:requirements.map(r=>({
    id:'check-'+r.id,requirement:r.text,sourceRefs:[design?'DESIGN.md':'app.mjs'],sourceQuote:r.sourceQuote,required:true,
    requirementIds:[r.id],evidenceKind:r.evidenceKind,assertion:{subject:design?'DESIGN.md':'app.mjs',exercise:design?'Read design':'Run program',expected:r.text},
    method:design?'semantic':'command',argv:design?[]:[process.execPath,'app.mjs'],expectedExit:0,expectedStdout:name==='downgrade'?'NOT_PRESENT':'2',timeoutMs:5000,service:null,steps:[]
   }))};
   if(name==='syntax-repair')plan.checks[0].argv=verifiers===1?[process.execPath,'-e','const broken = /unterminated(;']:[process.execPath,'--input-type=module','-e',"await import('./app.mjs')"];
   await fs.writeFile(path.join(input.scratch,'plan.json'),JSON.stringify(plan));response={planFile:'plan.json'};
  }else if(role==='semantic'){
   response={verdict:'PASS',evidencePaths:['DESIGN.md'],scope:'Fixture semantic judgment',limitations:'Stub, not a real model review'};
  }else if(role==='coverage'){
   if(name==='source-changed')await fs.writeFile(path.join(executorWorkspace,'project','app.mjs'),'console.log(3);\n');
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
  './process-scope.js':{inProcessScope:async(_scope,body)=>body()},
  './crash-recovery.js':{recoverInterruptedRun:async()=>{}},
  './dependencies.js':{prepareDependencies:async()=>({status:'NOT_NEEDED'}),prepareExecutorDependencies:async()=>({status:'NOT_NEEDED'})},
  'node:fs':{promises:mappedFs},'node:path':{default:path},'node:url':{fileURLToPath},'node:crypto':{createHash,randomUUID},'node:child_process':{spawn},
  './plan-artifact.js':{readPlanArtifact:async(scratch,response)=>fs.readFile(path.join(scratch,response.planFile),'utf8')},
  './verification-tools.js':{planSchema:{required:['checks'],properties:{checks:{items:{required:['id'],properties:{id:{type:'string'}}}}}},webCheck:async()=>{throw Error('Unexpected web fixture');}},
  './command-runner.js':{commandRunner},
  './project.js':{copySnapshot:(from,to)=>fs.cp(from,to,{recursive:true}),digest:hash,fileManifest:manifest,projectFacts:async project=>({files:await manifest(project)}),sameFiles:(a,b)=>JSON.stringify(a)===JSON.stringify(b),copyInput:async(from,to)=>{await fs.cp(from,to,{recursive:true});return {source:from,head:null,gitStatus:null,metadataStatus:'NO_GIT',omissions:[],files:await manifest(to)};},writePatch:async(work,destination,run)=>{const result=await run({argv:['git','diff','--no-index','--binary','--','baseline','project'],cwd:work,timeoutMs:5000});if(![0,1].includes(result.exit.code))throw Error(result.stderr);await fs.writeFile(destination,result.stdout);return {bytes:Buffer.byteLength(result.stdout),sha256:hash(result.stdout),rawRef:result.stdoutFile,apply:'git apply -p2 change.patch'};},observeInput:async root=>({files:await manifest(root),head:null,gitStatus:null,metadataStatus:'NO_GIT'})},
  './executors/backend.js':{getBackend:id=>({id,execute:async input=>{
   if(name==='routing-unknown-stop'&&input.dir.endsWith('-executor'))return {backend:id,work:input.work,status:'STOP_UNCONFIRMED',stopConfirmed:false,failure:{category:'NETWORK'}};
   if(name==='routing-fallback'&&id==='claude'&&input.dir.endsWith('-controller'))return {backend:id,status:'BLOCKED',stopConfirmed:true,work:input.work,failure:{category:'QUOTA'}};
   const r=await execute(input);r.backend=id;const stream=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');r.outputMessage=JSON.parse(stream.trim()).item.text;return r;}})},
  './executors/codex.js':{execute,codexPath:process.execPath},'./process.js':{monitorOwned:()=>{}},
  './workspace.js':{acquireLease:async()=>({release:async()=>{leasesReleased++;}}),assertControlLocation:async()=>{}},'./run.js':{atomic:persist}
 };
 const modules=new Map();
 async function load(id,reference){
  // Resolve new relative source modules without editing a frozen module list.
  // Existing stubs stay explicit; imports outside src and unknown builtins fail.
  const known=id==='entry'?'next':Object.keys(layout).find(name=>id==='./'+name+'.js');
  const sourceFile=known?path.join(src,layout[known]+'.ts'):
   reference&&/^\.{1,2}\/.+\.js$/.test(id)?path.resolve(path.dirname(reference.identifier),id.replace(/\.js$/,'.ts')):null;
  const key=stubs[id]?id:sourceFile??id;
  if(modules.has(key))return modules.get(key);
  let module;
  if(id==='node:perf_hooks'||id==='node:util') stubs[id]=await import(id);
  if(id==='node:module') stubs[id]=nodeModule;
  if(stubs[id]){const values=stubs[id];module=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value] of Object.entries(values))this.setExport(key,value);},{context});}
  else{
   if(!sourceFile||!sourceFile.startsWith(src))throw Error('Unexpected module: '+id);
   const file=await fs.realpath(sourceFile);
   if(!file.startsWith(await fs.realpath(src)+path.sep))throw Error('Source module escaped fixture root: '+id);
   const source=await fs.readFile(file,'utf8');
   const normalized=source.replace(/(['"])(\.{1,2}\/[^'"]+\.js)\1/g,(full,q,ref)=>{const target=path.relative(src,path.resolve(path.dirname(file),ref)).replace(/\.js$/, '');const old=Object.keys(layout).find(key=>layout[key]===target);return old?q+'./'+old+'.js'+q:full;});
   const output=nodeModule.stripTypeScriptTypes?nodeModule.stripTypeScriptTypes(normalized,{mode:'strip',sourceUrl:file}):(await import('esbuild')).transformSync(normalized,{loader:'ts',format:'esm',target:'es2022',sourcefile:file}).code;
   module=new vm.SourceTextModule(output,{context,identifier:file,initializeImportMeta:meta=>{meta.url=new URL(file,'file:').href;}});
  }
  modules.set(key,module);return module;
 }
 try{
  const entry=await load('entry');await entry.link((id,reference)=>load(id,reference));await entry.evaluate();
  const dataDir=path.join(root,'data');
  let result=await entry.namespace.runNext({prompt:original,repo:originalRepo,maxSeconds:60,unlimited:name==='plan-stall',
    maxDecisions:name==='auto-budget'||unlimitedResume?1:24,maxWork:unlimitedResume?1:undefined,
    model:unlimitedResume?'fixture-first':undefined,followUps:name!=='auto-disabled',
    ...routed?{rolePolicy:{version:1,maxCalls:26,maxSwitches:2,independentReview:name!=='routing-quality',independentRepairReview:false,
        allow:{codex:['source','task-evidence'],claude:['source','task-evidence']},roles:{
          controller:(name==='routing-fallback'?['claude','codex']:['codex']).map(backend=>({backend})),
          executor:[{backend:'codex'},{backend:'claude'}],verifier:[{backend:'claude'}],reviewer:[{backend:name==='routing-conflict'?'codex':'claude'}],supervisor:[{backend:'codex'}]}}}
        :{executor:name.startsWith('claude-')?'claude':'codex'},dataDir});
  let stoppedBeforeResume;
  const runFile=path.join(result.root,'run.json');
  if(unlimitedResume){
   stoppedBeforeResume=result.status;
   const initial=JSON.parse(await fs.readFile(runFile,'utf8'));
   initial.deadline=Date.now()-1;
   await atomic(runFile,initial);
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,unlimited:true,model:'fixture-second',dataDir});
  }
  if(name==='routing-success'&&process.argv.includes('--export-routed-review')){
   const out=process.argv[process.argv.indexOf('--export-routed-review')+1];
   if(!out||!result.delivery)throw Error('Expected output directory and successful fixture delivery');
   await fs.mkdir(out,{recursive:false});
   await fs.cp(result.delivery,out,{recursive:true});
  }
  const saved=JSON.parse(await fs.readFile(runFile,'utf8'));
  const metrics=await fs.readFile(path.join(result.root,'metrics.json'),'utf8').then(JSON.parse).catch(()=>null);
  return {routeCalls:saved.calls.map(c=>c.route).filter(Boolean),routeChanges:saved.routeChanges,rejections:saved.routing?.rejections,error:saved.error,status:result.status,savedStatus:saved.status,stoppedBeforeResume,unlimited:saved.unlimited,model:saved.executorModel,executors,verifiers,commands,syntaxProbes,executorBackend:saved.executorBackend,executorSession:saved.executorSession,planRecords:saved.planRecords,contractDigest:saved.acceptanceContract?.digest,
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
const names=process.argv.includes('--routes')?['routing-success','routing-fallback','routing-quality','routing-conflict','routing-unknown-stop']:process.argv.includes('--staged-delivery')?['staged-delivery-valid','staged-delivery-bad-patch','staged-delivery-no-source']:['happy','design','omission','no-contract','stale','downgrade',...(process.argv.includes('--completion')?['plan-stall','plan-feedback-repair','audit-only','audit-repair','document-audit','scope-missing','scope-repair','unlimited-resume','syntax-repair','auto-happy','auto-design','auto-omission','auto-fail','auto-stop-unconfirmed','auto-partial','auto-budget','auto-disabled','reuse-repair','reuse-guard','reuse-tampered','claude-loop','claude-repair','claude-existing-repo']:[]),...(process.argv.includes('--p1')?['stop-unconfirmed','partial-artifact','persistence-error','existing-repo','metrics-write-error','source-changed']:[])];
const result={};for(const name of names)result[name]=await scenario(name);
console.log(JSON.stringify(result));
