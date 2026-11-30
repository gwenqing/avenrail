// Runtime wiring test only. Model, sandbox and process ownership are explicit stubs.
// This does NOT establish native Codex performance, model judgment or macOS isolation.
import {constants as fsConstants,promises as fs,realpathSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import vm from 'node:vm';
import * as nodeModule from 'node:module';
const layout={"atomic":"state/atomic","cli": "cli/cli", "doctor": "cli/doctor", "preview-next": "cli/preview-next", "next": "orchestration/next", "run": "orchestration/run", "supervisor": "orchestration/supervisor", "supervisor-worker": "orchestration/supervisor-worker", "supervisor-runtime": "orchestration/supervisor-runtime", "supervisor-policy": "orchestration/supervisor-policy", "supervisor-progress": "orchestration/supervisor-progress", "supervisor-watchdog": "orchestration/supervisor-watchdog", "recovery": "orchestration/recovery", "crash-recovery": "orchestration/crash-recovery", "follow-up": "orchestration/follow-up", "decision-context": "orchestration/decision-context", "decision-schema": "orchestration/decision-schema", "feedback": "orchestration/feedback", "failure-diagnosis": "orchestration/failure-diagnosis", "role-runner": "agents/role-runner", "role-limits": "agents/role-limits", "native-tools": "agents/native-tools", "implementation-handoff": "agents/implementation-handoff", "acceptance": "acceptance/acceptance", "coverage": "acceptance/coverage", "scope-audit": "acceptance/scope-audit", "plan-artifact": "acceptance/plan-artifact", "plan-syntax": "acceptance/plan-syntax", "plan-preflight": "acceptance/plan-preflight", "plan-batches": "acceptance/plan-batches", "plan-reuse": "acceptance/plan-reuse", "review-evidence": "acceptance/review-evidence", "success-marker": "acceptance/success-marker", "verification": "verification/verification", "verification-tools": "verification/verification-tools", "verification-recovery": "verification/verification-recovery", "browser": "verification/browser", "browser-actions": "verification/browser-actions", "web": "verification/web", "errors": "runtime/errors", "process": "runtime/process", "process-scope": "runtime/process-scope", "permissions": "runtime/permissions", "isolation": "runtime/isolation", "command-runner": "runtime/command-runner", "service-runner": "runtime/service-runner", "static-server": "runtime/static-server", "deadline-timer": "runtime/deadline-timer", "task-environment": "runtime/task-environment", "dependencies": "runtime/dependencies", "workspace": "workspace/workspace", "project": "workspace/project", "delivery": "delivery/delivery", "run-store": "state/run-store", "runtime-metrics": "state/runtime-metrics", "checkpoint": "state/checkpoint", "operator-observations": "state/operator-observations", "executors/output": "backends/output", "executors/types": "backends/types", "executors/events": "backends/events", "executors/claude": "backends/claude", "executors/tool-broker": "backends/tool-broker", "executors/codex": "backends/codex", "executors/backend": "backends/backend"};
const src=fileURLToPath(new URL('../../src/',import.meta.url));
const hash=value=>createHash('sha256').update(value).digest('hex');
async function manifest(root,sizes,capture){
 const files={};
 async function walk(dir){for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const f=path.join(dir,e.name);
  if(e.isDirectory())await walk(f);
  else {const bytes=await fs.readFile(f),mode=(await fs.stat(f)).mode,name=path.relative(root,f);files[name]=hash(bytes)+':x'+(mode&0o111).toString(8).padStart(3,'0');capture?.(name,bytes,mode&0o777);}
 }}
 await walk(root);return files;
}
const atomic=async(file,value)=>{await fs.writeFile(file+'.tmp',JSON.stringify(value));await fs.rename(file+'.tmp',file);};
async function scenario(name,workerDirectory){
 const workerInput=workerDirectory?JSON.parse(await fs.readFile(path.join(workerDirectory,'request.json'),'utf8')):undefined;
 const root=workerDirectory??await fs.mkdtemp(path.join(tmpdir(),'avenrail-loop-')),workspaces=[];
 const routed=name.startsWith('routing-');
 const reviewAttachments=process.argv.includes('--review-attachments');
 let reviewedAttachments;
 const reviewResume=name==='role-review-resume';
 const supervisorObserve=name.startsWith('supervisor-observe-');
 const intentRetry=name.startsWith('intent-retry-');
 const failureRole=supervisorObserve||intentRetry?'verifier':reviewResume?'executor':name.startsWith('role-supervision-')?name.slice('role-supervision-'.length):undefined;
 const scopeProbe=name.startsWith('scope-probe-');
 const diagnosticRecovery=name.startsWith('scope-probe-auto-recovery');
 const observationProbe=name==='scope-probe-observe',observationViews=[];
 const probeCommands=[],probeSnapshots=[];
 let invalidScopeDecision;
 const reviewEvents=[];
 let injectedRoleFailure=false;
 const schemaCheckpoint=name==='schema-checkpoint'||name==='routing-schema-checkpoint';
 const definitionRecovery=name==='scope-probe-definition-recovery';
 const protocolRecovery=name.startsWith('verifier-protocol-');
 const planningTimeout=name==='verifier-empty-timeout';
 const fragmentPlanning=name==='verifier-fragment-completes'||name==='verifier-fragment-stalls';
 const fragmentCalls=[];
 const planningCalls=[];
 const stagedDelivery=name.startsWith('staged-delivery-');
 const greenPatch=name==='greenfield-managed-patch';
 const originalRepo=(stagedDelivery||['existing-repo','claude-existing-repo'].includes(name))?path.join(root,'original'):undefined;
 if(originalRepo){await fs.mkdir(originalRepo);await fs.writeFile(path.join(originalRepo,'app.mjs'),'console.log(1);\n');await fs.writeFile(path.join(originalRepo,'untouched.txt'),'keep\n');}
 const originalFiles=originalRepo?await manifest(originalRepo):null;
 const automatic=name.startsWith('auto-')||name.startsWith('reuse-')||name.startsWith('claude-');
 const reuse=name.startsWith('reuse-')||name==='claude-repair';
 const design=name==='design'||name==='auto-design'||name==='document-audit',omission=name==='omission'||name==='auto-omission';
 const scopeCase=name==='scope-missing'||name==='scope-repair';
 const deliveryQuote='Avenrail delivers the source snapshot and input-baseline patch.';
 const quotedSchema=name==='routing-schema-checkpoint';
 const original=scopeProbe?'Return 2. Return 3 in second mode.':quotedSchema?'Return the text "2".':greenPatch?'Return 2. Deliver changes as a patch.':stagedDelivery?'Return 2. '+deliveryQuote:design?(name==='document-audit'?'Produce an audit report.':'Only write a design document.'):(omission||scopeCase||planningTimeout||failureRole==='verifier')?'Return 2. Preserve input.':'Return 2.';
 const requirements=[{id:'R1',text:design?(name==='document-audit'?'Produce an audit report.':'Only write a design document.'):'Return 2.',sourceQuote:design||quotedSchema?original:'Return 2.',evidenceKind:design?'semantic':'behavior'}];
 if(scopeProbe)requirements.push({id:'R2',text:'Return 3 in second mode.',sourceQuote:'Return 3 in second mode.',evidenceKind:'behavior'});
 if(greenPatch)requirements.push({id:'patch',text:'Deliver changes as a patch.',sourceQuote:'Deliver changes as a patch.',evidenceKind:'artifact'});
 if(omission||scopeCase||planningTimeout||failureRole==='verifier')requirements.push({id:'R2',text:'Preserve input.',sourceQuote:'Preserve input.',evidenceKind:'behavior'});
 const unlimitedResume=name==='unlimited-resume';
 const probeSteps=diagnosticRecovery?['delegate','verify','verify','stop']:observationProbe?['delegate','observe','observe','finalize','verify','finalize','stop']:name==='scope-probe-complete'?['delegate','verify','finalize','verify','finalize','stop']:['delegate','verify','finalize','stop'];
 const steps=intentRetry?['delegate','verify','verify','stop']:supervisorObserve?['delegate','verify','verify','finalize','stop']:scopeProbe?probeSteps:failureRole==='executor'?['delegate','stop']:failureRole==='verifier'?['delegate','verify','stop']:name==='live-return-to-controller'?['delegate','delegate','verify','finalize']:name.startsWith('routing-quality')?['delegate','delegate','verify','finalize']:name==='plan-stall'?['delegate','verify','inspect','verify','verify','verify']:name==='plan-feedback-repair'?['delegate','verify','verify','finalize']:name==='audit-only'?['delegate','verify','stop']:name==='audit-repair'?['delegate','delegate','verify','finalize']:name==='scope-missing'?['delegate','stop']:name==='scope-repair'?['delegate','delegate','verify','finalize']:unlimitedResume?['delegate','delegate','verify','finalize']:name==='no-contract'?['delegate','stop']:(name==='stale'||name==='syntax-repair')?['delegate','verify','verify','finalize','stop']:name==='downgrade'?['delegate','verify','delegate','stop']:['delegate','verify','finalize','stop'];
 if(name==='verifier-protocol-repeat')steps.splice(2,steps.length,'stop');
 if(definitionRecovery)steps.splice(0,steps.length,'delegate','verify','verify','verify','verify','verify','stop');
 let executorWorkspace;let index=workerInput?.resumeId?2:0,verifiers=0,executors=0,state,leasesReleased=0,commands=0,syntaxProbes=0;const roles=[],requestTrace=[];
 const handoffs=[];
 const initialListeners={sigint:process.listenerCount('SIGINT'),sigterm:process.listenerCount('SIGTERM')};
 const persist=async(file,value)=>{if(name==='metrics-write-error'&&path.basename(file)==='metrics.json')throw Error('Injected metrics write failure');if(name==='persistence-error'&&path.basename(file)==='run.json'&&value.calls?.some(c=>/executor$/.test(c.dir)))throw Error('Injected state persistence failure');return atomic(file,value);};
 const context=vm.createContext({process,console:{...console,log(){}},setTimeout,clearTimeout,setInterval,clearInterval,AbortController,AbortSignal,structuredClone,Buffer,TextDecoder});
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
  if(request.argv[1]==='--check')syntaxProbes++;else if(path.basename(input.logDir??'')!=='interpreter-probes')commands++; // Parse-only diagnostics are not product checks.
  if(scopeProbe&&request.argv[1]==='app.mjs')probeCommands.push(request.argv[2]);
  const r=spawnSync(request.argv[0],request.argv.slice(1),{cwd:request.cwd,encoding:'utf8',timeout:5000});
  const logDir=input.logDir && path.join(input.logDir,randomUUID());
  const stdoutFile=logDir && path.join(logDir,'stdout.log'),stderrFile=logDir && path.join(logDir,'stderr.log');
  if(logDir){
   await fs.mkdir(logDir,{recursive:true});
   await Promise.all([fs.writeFile(stdoutFile,r.stdout??''),fs.writeFile(stderrFile,r.stderr??'')]);
  }
  input.onStop(true);return {argv:request.argv,stdoutFile,stderrFile,exit:{code:r.status},stdout:r.stdout,stderr:r.stderr,timedOut:Boolean(r.error)};
 };
 async function execute(input){
  const role=path.basename(input.dir).replace(/^\d+-/,'');roles.push(role);requestTrace.push({role,promptBytes:Buffer.byteLength(input.prompt,'utf8'),sandbox:input.sandbox,scoped:input.scoped,loopback:input.loopback,threadId:input.threadId??null,hasSchema:Boolean(input.schema),model:input.model??null,unlimited:input.deadline===Infinity});let response;
  if(role==='controller'){
   state=JSON.parse(input.prompt.slice(input.prompt.lastIndexOf('State:\n')+7));
   let kind=steps[index++]??'stop';
   if(schemaCheckpoint&&index>=3)kind='finalize';
   if(automatic && name!=='auto-disabled')kind=index===1?'delegate':reuse&&index===2?'delegate':'stop';
   let taskView=null;
   if(index===1&&name!=='no-contract')taskView={requirements,preserve:[],unknowns:[],nextWork:[]};
   if(scopeCase&&index===1)taskView={requirements:requirements.slice(0,1),preserve:[],unknowns:[],nextWork:[]};
   if(name==='scope-repair'&&index===2)taskView={requirements,preserve:[],unknowns:[],nextWork:[]};
   if(name==='stale'&&index===3){const dir=path.join(path.resolve(input.dir,'../..'),'plan-batches');for(const entry of await fs.readdir(dir,{withFileTypes:true}))if(entry.isDirectory()){const file=path.join(dir,entry.name,'0.json');const plan=JSON.parse(await fs.readFile(file,'utf8'));plan.contractDigest='stale-contract';await fs.writeFile(file,JSON.stringify(plan));}}
   if(name==='downgrade'&&index===3)taskView={requirements:requirements.map(r=>({...r,evidenceKind:'semantic'})),preserve:[],unknowns:[],nextWork:[]};
   response={basedOnRevision:state.revision,reason:'Deterministic integration fixture',evidenceRefs:[],expectedObservation:'',kind,request:kind==='inspect'?'app.mjs':'Fixture action',candidateId:state.candidateId,verificationId:state.verificationId,session:unlimitedResume&&index===2?'reuse':'fresh',taskView,onSuccess:automatic?(kind==='delegate'?'verify-and-finalize':kind==='verify'?'finalize':'return'):'return',reuseVerificationId:reuse&&index===2?(state.reusablePlans[0]?.verificationId??'missing'):''};
   if(intentRetry&&kind==='verify'){
    response.expectedObservation=index===2||name==='intent-retry-same'?'The primary output is visible.':'The alternate output is visible.';
    const {kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,...metadata}=response;
    response={...metadata,action:{kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,verificationRequirementIds:['R1']}};
   }
   if(scopeProbe){
    if(index>=3){
     const runRoot=path.resolve(input.dir,'../..'),saved=JSON.parse(await fs.readFile(path.join(runRoot,'run.json'),'utf8'));
     probeSnapshots.push({kind,formal:saved.verificationId,plans:saved.planRecords.length,delivered:Boolean(saved.delivery)});
    }
    if(observationProbe&&index>=3){
     const report=state.candidateObservations.at(-1),runRoot=path.resolve(input.dir,'../..');
     observationViews.push({kind,verifiers,report,hasExactRef:input.readRoots.includes(report?.rawRef),
      hasObservationDir:input.readRoots.some(p=>path.join(runRoot,'observations').startsWith(p+path.sep)||p===path.join(runRoot,'observations')),
      formalReports:(await fs.readdir(path.join(runRoot,'verifications')).catch(()=>[])).length});
    }
    if(kind==='observe'){
     const {kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,...metadata}=response;
     response={...metadata,action:{kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,
      verificationRequirementIds:['R1'],observation:{kind:'file',path:'app.mjs'}}};
    }
    if(kind==='verify'&&(definitionRecovery?[3,5].includes(index):diagnosticRecovery?index===3:index===2)){
     if(definitionRecovery)response.expectedObservation='Observe the first mode returning two.';
     const selected=name==='scope-probe-unknown'?['missing']:name==='scope-probe-duplicate'?['R1','R1']:['R1'];
     const {kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,...metadata}=response;
     response={...metadata,action:{kind,request,candidateId,verificationId,onSuccess,reuseVerificationId,verificationRequirementIds:selected}};
     if(name==='scope-probe-unknown'||name==='scope-probe-duplicate')invalidScopeDecision=response;
    }
   }
   if(name==='reuse-tampered'&&index===2){const runRoot=path.resolve(input.dir,'../..');await fs.appendFile(path.join(runRoot,'verifications',response.reuseVerificationId,'plan.json'),' ');}
   if(name==='routing-quality'&&index===2)Object.assign(response,{nextExecutor:'claude',reason:'Repair the missing implementation',expectedObservation:'app.mjs exists',evidenceRefs:state.qualityEvidence});
   if(name==='routing-quality-verifier'&&index===2)Object.assign(response,{nextBinding:'verifier:1',reason:'Use the second verification model on repaired output',expectedObservation:'app.mjs exists',evidenceRefs:state.qualityEvidence});
   if(name==='auto-forged')response.origin='controller-authorized-follow-up';
  }else if(role==='controller-format'&&invalidScopeDecision){
   // A repeated invalid selection must be rejected after a confirmed native stop.
   response=invalidScopeDecision;
  }else if(role==='scope-audit'){
   const persisted=JSON.parse(await fs.readFile(path.join(path.resolve(input.dir,'../..'),'run.json'),'utf8'));
   const registered=persisted.acceptanceContract.requirements;
   const missing=scopeCase?requirements.filter(r=>!registered.some(x=>x.id===r.id)):[];
   response={reviewedRequirementIds:registered.map(r=>r.id),missing,limitations:[],deliverables:[{id:'product',kind:design?'document':'implementation',description:stagedDelivery?'Program that returns 2':original,sourceQuote:stagedDelivery?'Return 2.':original,requirementIds:[...registered,...missing].map(r=>r.id)}]};
   if(greenPatch)Object.assign(response,{repositoryPatchRequirementIds:['patch'],repositoryPatchRequestQuote:'Deliver changes as a patch.'});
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
   if(name.startsWith('routing-quality')&&executors===1||name==='audit-only'||name==='audit-repair'&&executors===1||name==='staged-delivery-no-source'){
    if(name==='staged-delivery-no-source')await fs.unlink(path.join(input.work,'app.mjs'));
    await fs.writeFile(path.join(input.work,'scope-audit.json'),JSON.stringify({complete:false}));
    response='Audit complete; implementation claimed ready';
   }else {await fs.writeFile(path.join(input.work,design?'DESIGN.md':'app.mjs'),design?'Interface: local function. Tradeoff: minimal scope.\n':reuse&&executors===1||name==='auto-fail'?'console.log(3);\n':'console.log(2);\n');
   if(scopeProbe){
    const firstValue=name==='scope-probe-fails'?1:2;
    await fs.writeFile(path.join(input.work,'app.mjs'),"console.log(process.argv[2] === '--second' ? 3 : "+firstValue+");\n");
   }
   if(name==='reuse-guard'&&executors===2)await fs.writeFile(path.join(input.work,'package.json'),'{}');
   if(name.startsWith('auto-browser-handoff')){
    if(!input.prompt.includes('BROWSER HANDOFF'))throw Error('Missing managed browser handoff instructions');
    if(!input.signal.aborted){
     const stopped=new Promise(resolve=>input.signal.addEventListener('abort',resolve,{once:true}));
     await fs.writeFile(path.join(input.scratch,'browser-handoff.json'),JSON.stringify({reason:'BROWSER_ENVIRONMENT_UNAVAILABLE'}));
     await stopped;
    }
    await fs.writeFile(path.join(input.dir,'stdout.jsonl'),JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Local browser unavailable'}})+'\n');
    return name.endsWith('-unconfirmed')?{work:input.work,status:'STOP_UNCONFIRMED',stopConfirmed:false}:
     {work:input.work,status:'CANCELLED',stopConfirmed:true};
   }
   response='Fixture artifact written';}

  }else if(role==='verifier'){
   if(stagedDelivery){
    const runRoot=path.resolve(input.dir,'../..');
    if((await fs.readdir(runRoot)).some(file=>file.startsWith('delivery-preparation-')))throw Error('Delivery prepared before independent verification');
   }
   if(observationProbe){
    const ref=observationViews.at(-1)?.report?.rawRef;
    observationViews.push({kind:'verifier',hasExactRef:input.readRoots.includes(ref),promptIncludesRef:input.prompt.includes(ref)});
   }
   verifiers++;
   const persisted=JSON.parse(await fs.readFile(path.join(path.resolve(input.dir,'../..'),'run.json'),'utf8'));state.acceptanceContract=persisted.acceptanceContract;
   let assigned=requirements;
   if(planningTimeout||fragmentPlanning||scopeProbe||intentRetry){
    const context=JSON.parse(input.prompt.split('Independent runtime context:\n').at(-1).split('\nIndependently derive acceptance checks')[0]);
    assigned=context.requirements;
    const ids=assigned.map(r=>r.id);
    planningCalls.push(ids);
    if(definitionRecovery&&ids.length===2){
     const timeout={work:input.work,status:'DEADLINE',stopConfirmed:true};
     await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(timeout));
     return timeout;
    }
    if(fragmentPlanning){
     const source="await import('./app.mjs');\n",file=path.join(input.scratch,'check-entry.js');
     const restored=await fs.readFile(file,'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;});
     fragmentCalls.push({ids,restored:restored===source,priorDecisions:persisted.calls.filter(c=>c.role==='verifier').map(c=>c.recoveryDecision?.action)});
     if(verifiers===1){
      if(restored!==undefined)throw Error('Unexpected fragment in first call');
      await fs.writeFile(file,source,{flag:'wx'});
     }else if(restored!==source)throw Error('The original script was not seeded into the next Verifier scratch');
    }
    if(planningTimeout&&(ids.length>1||(ids[0]==='R2'&&persisted.limits.roleSeconds.verifier===5))||
       fragmentPlanning&&(verifiers===1||name==='verifier-fragment-stalls')){
     const timeout={work:input.work,status:'DEADLINE',stopConfirmed:true};
     await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(timeout));
     return timeout;
    }
   }
   const retryCase=name==='plan-stall'||name==='plan-feedback-repair';
   const badDraft=retryCase && (name==='plan-stall'||verifiers<=2);
   if(retryCase && verifiers>1){
    const ref=input.prompt.match(/Read the rejected draft and its diagnostic for this planning group at (.+?)\. Correct the draft/);
    if(!ref)throw Error('Missing rejected draft reference');
    const feedback=JSON.parse(await fs.readFile(ref[1],'utf8'));
    if(!feedback.error.includes(state.acceptanceContract.digest)||feedback.draft.contractDigest!=='wrong-'+(verifiers-1))throw Error('Draft not paired with its actual diagnostic');
   }
   const plan={contractDigest:badDraft?'wrong-'+verifiers:name==='stale'&&verifiers>=2?'stale-contract':state.acceptanceContract.digest,coverage:'Fixture coverage',reuseGuards:[],checks:assigned.filter(r=>!greenPatch||r.id!=='patch').map(r=>({
    id:'check-'+r.id,requirement:r.text,sourceRefs:[design?'DESIGN.md':'app.mjs'],sourceQuote:r.sourceQuote,required:true,
    requirementIds:[r.id],evidenceKind:r.evidenceKind,assertion:{subject:design?'DESIGN.md':'app.mjs',exercise:design?'Read design':'Run program',expected:r.text},
    method:design?'semantic':'command',argv:design?[]:[process.execPath,'app.mjs'],expectedExit:0,expectedStdout:name==='downgrade'?'NOT_PRESENT':'2',timeoutMs:5000,service:null,steps:[]
   }))};
   if(scopeProbe){
    for(const c of plan.checks){
     c.argv=[process.execPath,'app.mjs',c.requirementIds[0]==='R1'?'--first':'--second'];
     c.expectedStdout=c.requirementIds[0]==='R1'?'2':'3';
     if(diagnosticRecovery&&verifiers===1&&(c.requirementIds[0]==='R1'||name.endsWith('-incomplete'))){
      c.expectedStdout='BROKEN_CHECKER';
     }
     if(definitionRecovery&&process.argv.includes('--failed-diagnostic')&&assigned.length===1)c.expectedStdout='missing';
     if(name==='scope-probe-overreach')c.requirementIds=['R2'];
    }
   }
   if(name==='syntax-repair')plan.checks[0].argv=verifiers===1?[process.execPath,'-e','const broken = /unterminated(;']:[process.execPath,'--input-type=module','-e',"await import('./app.mjs')"];
   if(fragmentPlanning){
    const check=plan.checks[0];
    check.argv=[process.execPath,'--input-type=module','-e',{sourceFile:'check-entry.js'}];
    await fs.writeFile(path.join(input.scratch,'item-entry.json'),JSON.stringify(check));
    plan.checks=[{checkFile:'item-entry.json'}];
   }
   if(protocolRecovery){
    if(verifiers>1&&!input.prompt.includes('Browser evidence must be one argv string'))
     throw Error('Verifier retry did not receive the concrete rejection');
    if(name==='verifier-protocol-repeat'||verifiers===1)
     plan.checks[0].argv.push({browserEvidence:'fixture'});
   }
   await fs.writeFile(path.join(input.scratch,'plan.json'),JSON.stringify(plan));response={planFile:'plan.json'};
  }else if(role==='semantic'){
   response={verdict:'PASS',evidencePaths:['DESIGN.md'],scope:'Fixture semantic judgment',limitations:'Stub, not a real model review'};
  }else if(role==='coverage'){
   if(name==='source-changed')await fs.writeFile(path.join(executorWorkspace,'app.mjs'),'console.log(3);\n');
   const sourceRoot=JSON.parse(input.prompt.match(/Read-only project snapshot: ("[^"\n]+")/)[1]);
   const indexFile=JSON.parse(input.prompt.match(/First open the coverage input index at ("[^"\n]+")/)[1]);
   const reviewInputs=JSON.parse(await fs.readFile(indexFile,'utf8'));
   const unavailable=name==='review-access-blocked'||(name==='review-access-retry'&&roles.filter(r=>r==='coverage').length===1);
   if(!unavailable){
    await fs.access(path.join(sourceRoot,design?'DESIGN.md':'app.mjs'));
    for(const row of reviewInputs.checks){
     const {definition,observation}=JSON.parse(await fs.readFile(row.file,'utf8'));
     if(definition && (definition.id!==row.check||observation.verificationId!==reviewInputs.verificationId))throw Error('Wrong sealed evidence');
    }
    if(reviewAttachments){
     const reviewDir=path.dirname(reviewInputs.deliveryAttachmentIndex);
     const staging=path.dirname(reviewDir);
     const runRoot=path.resolve(input.dir,'../..');
     const published=path.join(runRoot,'delivery-'+reviewInputs.verificationId);
     if(input.sandbox!=='read-only'||!input.readRoots.includes(staging))throw Error('Coverage has no scoped read access to staged delivery');
     if(await fs.stat(published).then(()=>true,()=>false)||await fs.stat(path.join(staging,'report.json')).then(()=>true,()=>false))
      throw Error('Delivery was published before coverage approval');
     reviewedAttachments=JSON.parse(await fs.readFile(reviewInputs.deliveryAttachmentIndex,'utf8'));
     for(const key of ['candidateId','contractDigest','verificationId','planDigest']){
      if(reviewedAttachments[key]!==reviewInputs[key])throw Error('Unbound staged attachments');
     }
     const planned=JSON.parse(await fs.readFile(path.join(reviewDir,reviewedAttachments.plan),'utf8'));
     const packed=reviewedAttachments.checks.find(check=>check.check==='check-R1');
     const record=JSON.parse(await fs.readFile(path.join(reviewDir,packed.record),'utf8'));
     if(record.record.status!=='PASS'||!planned.checks.some(check=>check.id===packed.replay[4])||
        await fs.readFile(path.join(reviewDir,packed.logs[0]),'utf8')!=='2\n')
      throw Error('Coverage did not receive the executed check and attachment');
     if(name==='routing-attachment-tampered')await fs.appendFile(path.join(reviewDir,packed.logs[0]),'changed');
    }
   }
   const bindingSchema=quotedSchema?JSON.parse(input.prompt.split('Return the review object directly.\n').at(-1)):undefined;
   response={readReceipt:unavailable?'':reviewInputs.readReceipt,unreadInputs:unavailable?[sourceRoot]:[],
    complete:true,unverified:[],conflicts:[],corrections:[],requirements:(omission?requirements.slice(0,1):requirements).map(r=>({
    requirementId:r.id,text:r.text,sourceQuote:bindingSchema?.properties.requirements.items.anyOf[0].properties.sourceQuote.enum[0]??r.sourceQuote,method:design?'semantic':'machine',checkIds:planningTimeout?reviewInputs.checks.filter(c=>c.check.endsWith('-check-'+r.id)).map(c=>c.check):[greenPatch&&r.id==='patch'?'cli-patch-patch':'check-'+r.id],evidencePaths:design?['DESIGN.md']:[],verdict:'PASS',limitation:''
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
  './dependencies.js':{pythonLockRoots:()=>[],DependencyPreparationError:class extends Error {},prepareDependencies:async()=>({status:'NOT_NEEDED'}),prepareExecutorDependencies:async()=>({status:'NOT_NEEDED'})},
  'node:fs':{constants:fsConstants,promises:mappedFs,realpathSync},'node:path':{default:path},'node:url':{fileURLToPath},'node:crypto':{createHash,randomUUID},'node:child_process':{spawn},
  './verification-tools.js':{collectOfflinePage:async()=>{throw Error('Unexpected offline-page fixture');},planSchema:{required:['checks'],properties:{checks:{items:{required:['id'],properties:{id:{type:'string'}}}}}},webCheck:async()=>{throw Error('Unexpected web fixture');}},
  './command-runner.js':{commandRunner},
  './project.js':{fileIdentity:(bytes,mode)=>hash(bytes)+':x'+(mode&0o111).toString(8).padStart(3,'0'),contentManifest:files=>Object.fromEntries(Object.entries(files).map(([k,v])=>[k,v.split(':')[0]])),copySnapshot:(from,to)=>fs.cp(from,to,{recursive:true}),digest:hash,fileManifest:manifest,projectFacts:async project=>({files:await manifest(project)}),sameFiles:(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(name=>a[name]===b[name]),copyInput:async(from,to)=>{await fs.cp(from,to,{recursive:true});return {source:from,head:null,gitStatus:null,metadataStatus:'NO_GIT',omissions:[],files:await manifest(to)};},writePatch:async(work,destination,run)=>{const result=await run({argv:['git','diff','--no-index','--binary','--','baseline','project'],cwd:work,timeoutMs:5000});if(![0,1].includes(result.exit.code))throw Error(result.stderr);await fs.writeFile(destination,result.stdout);return {bytes:Buffer.byteLength(result.stdout),sha256:hash(result.stdout),rawRef:result.stdoutFile,apply:'git apply -p2 change.patch'};},observeInput:async root=>({files:await manifest(root),head:null,gitStatus:null,metadataStatus:'NO_GIT'})},
  './executors/backend.js':{getBackend:id=>({id,execute:async input=>{
   if(schemaCheckpoint&&input.dir.endsWith('-coverage')&&JSON.parse(await fs.readFile(input.schema,'utf8')).properties.requirements.items.anyOf){
    roles.push('coverage');
    const message="Invalid schema for response_format 'codex_output_schema': At schema path /properties/corrections/items/anyOf/0/properties/failureExcerpt, strict-schema string literals cannot contain a quote or newline";
    const {classifyFailure}=modules.get(path.join(src,'runtime/errors.ts')).namespace;
    return {backend:id,work:input.work,status:'BLOCKED',stopConfirmed:true,failure:classifyFailure(message)};
   }
   if(name==='routing-unknown-stop'&&input.dir.endsWith('-executor'))return {backend:id,work:input.work,status:'STOP_UNCONFIRMED',stopConfirmed:false,failure:{category:'NETWORK'}};
   if(name==='routing-fallback'&&id==='claude'&&input.dir.endsWith('-controller'))return {backend:id,status:'BLOCKED',stopConfirmed:true,work:input.work,failure:{category:'QUOTA'}};
   if(failureRole&&!injectedRoleFailure&&input.dir.endsWith('-'+failureRole)){
    injectedRoleFailure=true;
    if(failureRole==='executor')await execute(input);else roles.push(failureRole);
    const result={backend:id,work:input.work,status:failureRole==='verifier'?'DEADLINE':'BLOCKED',stopConfirmed:true,failure:{category:'NETWORK'}};
    await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(result));
    return result;
   }
   const r=await execute(input);r.backend=id;if(r.status==='DEADLINE')return r;const stream=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');r.outputMessage=JSON.parse(stream.trim()).item.text;return r;}})},
  './executors/codex.js':{execute,codexPath:process.execPath},'./process.js':{monitorOwned:()=>{}},
  './workspace.js':{acquireLease:async()=>({release:async()=>{leasesReleased++;}}),assertControlLocation:async()=>{}},'./atomic.js':{atomic:persist}
 };
 const modules=new Map();
 const loading=new Map();
 async function load(id,reference){
  // Resolve new relative source modules without editing a frozen module list.
  // Existing stubs stay explicit; imports outside src and unknown builtins fail.
  const known=id==='entry'?'next':Object.keys(layout).find(name=>id==='./'+name+'.js');
  const sourceFile=known?path.join(src,layout[known]+'.ts'):
   reference&&/^\.{1,2}\/.+\.js$/.test(id)?path.resolve(path.dirname(reference.identifier),id.replace(/\.js$/,'.ts')):null;
  const key=stubs[id]?id:sourceFile??id;
  if(modules.has(key))return modules.get(key);
  // Concurrent import edges must receive the same module (and error classes), as in Node's loader.
  if(!loading.has(key))loading.set(key,instantiate(id,key,sourceFile));
  return loading.get(key);
 }
 async function instantiate(id,key,sourceFile){
  let module;
  if(id==='zod')stubs[id]={fromJSONSchema:(await import('zod')).fromJSONSchema};
  if(id==='node:perf_hooks'||id==='node:util'||id==='node:timers/promises') stubs[id]=await import(id);
  if(id==='node:module') stubs[id]=nodeModule;
  if(id==='node:assert/strict'||id==='fflate') stubs[id]=await import(id);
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
  const dataDir=workerInput?.dataDir??path.join(root,'data');
  const reviewFailure=async(s,stage,issue,signal,deadline,save)=>{
   if(stage!=='role-recovery')return '';
   if(reviewResume&&!reviewEvents.length){
    reviewEvents.push({unavailable:true,rolesBeforeDecision:[...roles]});
    throw Error('Fixture reviewer interrupted before returning a decision');
   }
   const dir=await fs.mkdtemp(path.join(root,'live-'));
   const live=modules.get(path.join(src,'orchestration/supervisor-live.ts')).namespace.liveHandoff(dir);
   const review=live(s,stage,issue,signal,deadline,save);
   const requestFile=path.join(dir,'live-request.json');
   for(let i=0;;i++){
    try{await fs.access(requestFile);break;}catch{if(i>=300)throw Error('Missing Supervisor request');await new Promise(resolve=>setTimeout(resolve,5));}
   }
   const request=JSON.parse(await fs.readFile(requestFile,'utf8'));
   const saved=JSON.parse(await fs.readFile(path.join(s.root,'run.json'),'utf8'));
   const call=saved.calls[saved.pendingRoleReview-1];
   const expectedRole=fragmentPlanning||definitionRecovery||protocolRecovery?'verifier':failureRole;
   if(!saved.stopConfirmed||call.role!==expectedRole||roles.at(-1)!==expectedRole||request.issue.evidenceIds[0]!==path.basename(call.dir))throw Error('Role recovery raced the evidence');
   const action=fragmentPlanning||protocolRecovery||failureRole==='coverage'?'continue':'replan';
   const ref=path.join(dir,'advice.json');
   const advice={action,owner:'controller',target:request.issue.evidenceIds[0],guidance:'Review the stopped call and candidate.',nextAction:'Inspect the recorded failure before another operation.',
    expectedObservation:'A stopped call with a reconciled artifact.',ifContradicted:'Collect the missing independent observation.',evidenceRefs:[path.join(call.dir,'summary.json')]};
   if(supervisorObserve)advice.target={target:request.issue.evidenceIds[0],verificationRequirementIds:['R1'],observation:{kind:'file',path:'app.mjs'}};
   const result={request,advice,ref};
   await atomic(ref,result);
   reviewEvents.push({action,role:call.role,call:saved.pendingRoleReview,proposal:JSON.parse(request.issue.detail).proposed,
    rolesBeforeDecision:[...roles],candidate:saved.candidateId});
   await atomic(path.join(dir,'live-answer-'+request.id+'.json'),{result});
   return review;
  };
  let result=await entry.namespace.runNext({prompt:original,repo:originalRepo,maxSeconds:60,unlimited:name==='plan-stall',...planningTimeout||failureRole||fragmentPlanning||definitionRecovery?{roleSeconds:{verifier:5}}:{},...failureRole||fragmentPlanning||definitionRecovery||protocolRecovery?{onHandoff:reviewFailure}:{},
    ...(name==='live-return-to-controller'?{onHandoff:async(s,stage)=>{
     handoffs.push(stage);
     if(stage==='action:delegate'&&handoffs.filter(x=>x===stage).length===1){
      if(!s.scopeAudit?.accepted||s.workCalls!==0||!s.stopConfirmed)throw Error('Unexpected write boundary');
      throw Error('SUPERVISOR_REPLAN: inspect the requested contract before writing');
     }
     return '';
    }}:{}),
    maxDecisions:supervisorObserve?(name==='supervisor-observe-budget'?2:5):name==='auto-budget'||unlimitedResume?1:24,maxWork:unlimitedResume?1:undefined,
    model:unlimitedResume?'fixture-first':undefined,followUps:name!=='auto-disabled',
    ...routed?{rolePolicy:{version:1,maxCalls:26,maxSwitches:2,independentReview:name!=='routing-quality',independentRepairReview:false,
        allow:{codex:['source','task-evidence'],claude:['source','task-evidence']},roles:{
          controller:(name==='routing-fallback'?['claude','codex']:['codex']).map(backend=>({backend})),
          executor:[{backend:'codex'},{backend:'claude'}],verifier:name==='routing-quality-verifier'?[{backend:'claude',model:'first'},{backend:'claude',model:'second'}]:[{backend:'claude'}],reviewer:[{backend:name==='routing-conflict'?'codex':'claude'}],supervisor:[{backend:'codex'}]}}}
        :{executor:name.startsWith('claude-')?'claude':'codex'},dataDir,...workerInput});
  if(workerDirectory){
   await atomic(path.join(workerDirectory,'result.json'),{id:result.id,status:result.status,stopConfirmed:result.stopConfirmed,error:result.error});
   return;
  }
  if(definitionRecovery&&result.status==='NO_NEW_OBSERVATION')
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,dataDir,onHandoff:reviewFailure});
  let pendingBeforeResume;
  if(reviewResume){
   pendingBeforeResume={status:result.status,pending:result.pendingRoleReview,roles:[...roles],error:result.error};
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,dataDir,onHandoff:reviewFailure});
  }
  let planningRecovery;
  if(planningTimeout){
   const checkpoint=()=>({status:result.status,candidate:result.candidateId,verification:result.verificationId,calls:planningCalls.length,error:result.error});
   const first=checkpoint();
   index=1; // Request verification again, with the exact same input.
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,dataDir});
   planningRecovery={first,unchanged:checkpoint()};
   index=1;
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,roleSeconds:{verifier:10},dataDir});
  }
  let stoppedBeforeResume;
  const runFile=path.join(result.root,'run.json');
  let blockedCheckpoint;
  if(schemaCheckpoint){
   blockedCheckpoint={status:result.status,verification:result.verificationId,candidate:result.candidateId,block:result.configurationBlock,calls:result.calls.length};
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,dataDir});
  }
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
  let suppressed;
  if(schemaCheckpoint){
   suppressed={status:result.status,key:result.configurationBlock?.requestKey,calls:result.calls.length,roles:[...roles]};
   result=await entry.namespace.runNext({prompt:'',resumeId:result.id,maxSeconds:60,dataDir,supervisorCoverageRetry:result.configurationBlock?.requestKey});
  }
  const saved=JSON.parse(await fs.readFile(runFile,'utf8'));
  if(reviewAttachments&&result.delivery){
   for(const [file,expected] of Object.entries(reviewedAttachments.files)){
    const bytes=await fs.readFile(path.join(result.delivery,'review',file));
    if(hash(bytes)!==expected)throw Error('Published attachment differs from the file supplied for coverage');
   }
  }
  const metrics=await fs.readFile(path.join(result.root,'metrics.json'),'utf8').then(JSON.parse).catch(()=>null);
  let probe;
  if(scopeProbe){
   async function reports(dir){
    const names=await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const records=[];
    for(const child of names.filter(e=>e.isDirectory())){
     const file=path.join(dir,child.name,'report.json');
     const report=await fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;});
     if(report){
      if(report.planRef)report.sealedChecks=JSON.parse(await fs.readFile(report.planRef,'utf8')).checks;
      records.push(report);
     }
    }
    return records;
   }
   probe={commands:probeCommands,snapshots:probeSnapshots,observationViews,candidateReports:await reports(path.join(result.root,'observations')),diagnostics:await reports(path.join(result.root,'diagnostics')),
    formal:await reports(path.join(result.root,'verifications'))};
  }
  return {probe,reviewedAttachments:reviewedAttachments?.verificationId,definitionStops:definitionRecovery?saved.calls.filter(c=>c.emptyPlanTimeoutKey).map(c=>({key:c.emptyPlanTimeoutKey,scope:c.definitionTimeout,recovery:c.recoveryDecision?.action})):undefined,fragmentCalls,pendingBeforeResume,reviewEvents,recoveryDecisions:saved.calls.filter(c=>c.recoveryDecision).map(c=>c.recoveryDecision),planningRecovery,planningCalls,suppressed,blockedCheckpoint,configurationBlock:result.configurationBlock,candidateId:result.candidateId,handoffs,routeCalls:saved.calls.map(c=>c.route).filter(Boolean),routeChanges:saved.routeChanges,rejections:saved.routing?.rejections,error:saved.error,status:result.status,savedStatus:saved.status,stoppedBeforeResume,unlimited:saved.unlimited,model:saved.executorModel,executors,verifiers,commands,syntaxProbes,executorBackend:saved.executorBackend,executorSession:saved.executorSession,planRecords:saved.planRecords,contractDigest:saved.acceptanceContract?.digest,
   originalUnchanged:originalRepo?JSON.stringify(originalFiles)===JSON.stringify(await manifest(originalRepo)):null,
   patchExists:result.delivery?await fs.stat(path.join(result.delivery,'change.patch')).then(s=>s.size>0,()=>false):false,
   metricsWarning:saved.metricsWarning??null,roles,requestTrace,metrics,stopConfirmed:result.stopConfirmed,leasesReleased,partial:result.partial??null,
   listenerDelta:{sigint:process.listenerCount('SIGINT')-initialListeners.sigint,sigterm:process.listenerCount('SIGTERM')-initialListeners.sigterm},
   candidateDigest:result.delivery?hash(JSON.stringify(await manifest(path.join(result.delivery,'source')))):null,
   ...(supervisorObserve?{usedDecisions:result.decisions,decisionLimit:result.limits.decisions}:{}),callCount:result.calls.length,originalDeadline:result.deadline,startedAt:result.startedAt,
   history:JSON.parse(JSON.stringify(result.history)),verificationId:result.verificationId,
   artifactExists:result.delivery?await fs.stat(path.join(result.delivery,'report.json')).then(()=>true,()=>false):false};
 }catch(error){if(name!=='persistence-error')throw error;return {thrown:String(error),roles,leasesReleased,listenerDelta:{sigint:process.listenerCount('SIGINT')-initialListeners.sigint,sigterm:process.listenerCount('SIGTERM')-initialListeners.sigterm}};
 }finally{if(!workerDirectory)await fs.rm(root,{recursive:true,force:true});for(const workspace of workspaces)await fs.rm(workspace,{recursive:true,force:true});}
}
if(process.argv.includes('--schema-worker')){
 await scenario('schema-checkpoint',process.argv[2]);
}else{
const names=process.argv.includes('--verifier-protocol')?['verifier-protocol-repair','verifier-protocol-repeat']:process.argv.includes('--intent-retry')?['intent-retry-new','intent-retry-same']:process.argv.includes('--supervisor-observe')?['supervisor-observe-complete','supervisor-observe-budget']:process.argv.includes('--role-supervision')?['role-supervision-executor','role-supervision-verifier','role-supervision-coverage','role-review-resume']:process.argv.includes('--verifier-timeout')?['verifier-empty-timeout']:process.argv.includes('--schema-checkpoint')?['schema-checkpoint','routing-schema-checkpoint']:process.argv.includes('--greenfield-patch')?['greenfield-managed-patch','happy']:process.argv.includes('--live-supervisor')?['live-return-to-controller']:process.argv.includes('--review-inputs')?['review-access-blocked','review-access-retry']:process.argv.includes('--routes')?['routing-success','routing-fallback','routing-quality','routing-quality-verifier','routing-conflict','routing-unknown-stop']:process.argv.includes('--staged-delivery')?['staged-delivery-valid','staged-delivery-bad-patch','staged-delivery-no-source']:['happy','design','omission','no-contract','stale','downgrade',...(process.argv.includes('--completion')?['plan-stall','plan-feedback-repair','audit-only','audit-repair','document-audit','scope-missing','scope-repair','unlimited-resume','syntax-repair','auto-happy','auto-design','auto-omission','auto-fail','auto-stop-unconfirmed','auto-partial','auto-budget','auto-disabled','reuse-repair','reuse-guard','reuse-tampered','claude-loop','claude-repair','claude-existing-repo']:[]),...(process.argv.includes('--p1')?['stop-unconfirmed','partial-artifact','persistence-error','existing-repo','metrics-write-error','source-changed']:[])];
const probeCases=process.argv.includes('--diagnostic-recovery')?['scope-probe-auto-recovery','scope-probe-auto-recovery-incomplete']:process.argv.includes('--definition-recovery')?['scope-probe-definition-recovery']:process.argv.includes('--sealed-definitions')?['scope-probe-complete']:['scope-probe-complete','scope-probe-fails','scope-probe-unknown','scope-probe-duplicate','scope-probe-overreach'];
const cases=process.argv.includes('--browser-handoff')?['auto-browser-handoff','auto-browser-handoff-unconfirmed']:process.argv.includes('--observe-probe')?['scope-probe-observe']:process.argv.includes('--scope-probe')?probeCases:process.argv.includes('--verifier-fragments')?['verifier-fragment-completes','verifier-fragment-stalls']:names;
const result={};
for(const name of process.argv.includes('--review-attachments')?['routing-success','routing-attachment-tampered']:cases)
 result[name]=await scenario(name);
console.log(JSON.stringify(result));
}
