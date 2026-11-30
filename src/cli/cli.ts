import {taskResultSummary} from '../state/task-result.js';
import {crashRecoveryReady,inspectSupervisorSession} from '../orchestration/crash-recovery.js';
import {parseRoleSeconds} from '../agents/role-limits.js';
import {backendId,modelId} from '../backends/types.js';
import {previewNext} from './preview-next.js';
import type {RunNextInput} from '../orchestration/next.js';
import {canonicalRuntime as productRoot} from '../orchestration/supervisor-runtime.js';
async function runNext(input:RunNextInput){return (await import('../orchestration/next.js')).runNext(input);}
import {runSupervised,type SupervisedProgress} from '../orchestration/supervisor.js';
import {doctor} from './doctor.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {runTask} from '../orchestration/run.js';
import {verify,serve,validateDelivery} from '../verification/web.js';
const args=process.argv.slice(2),command=args.shift();const data=path.resolve(option('data-dir',path.join(productRoot,'runtime-data')));
function option(name:string,fallback:string){const i=args.indexOf('--'+name);return i<0?fallback:args[i+1]??fallback;}
async function runPreferences() {
  if(args.some(arg=>arg==='--api-key'||arg.startsWith('--api-key=')))throw Error('Use --api-key-env with an environment variable name');
  const customApi=args.includes('--api-base-url')||args.includes('--api-key-env');
  if(customApi&&(!args.includes('--api-base-url')||!args.includes('--api-key-env')))throw Error('Supply both --api-base-url and --api-key-env');
  const unlimited = args.includes('--unlimited');
  const models = args.flatMap((arg, i) => arg === '--model' ? [args[i + 1]] : []);
  if (models.length > 1) throw Error('Duplicate --model');
  if (unlimited && args.includes('--max-seconds')) throw Error('Choose --unlimited or --max-seconds');
  return {
    connection:customApi?{provider:'custom',baseUrl:option('api-base-url',''),apiKeyEnv:option('api-key-env','')}:undefined,
    rolePolicy:args.includes('--role-policy')?JSON.parse(await fs.readFile(option('role-policy',''),'utf8')):undefined,
    unlimited,
    model: models.length ? (models[0] === 'default' ? null : modelId(models[0])) : undefined,
    executor: args.includes('--executor') ? backendId(option('executor','')) : undefined,
    roleSeconds: parseRoleSeconds(args),
  };
}
function reportProgress(event:SupervisedProgress){process.stderr.write(JSON.stringify({type:'progress',at:new Date().toISOString(),...event})+'\n');}
function supervisorPreferences(){
  return {
    onProgress:reportProgress,
    supervisorModel:args.includes('--supervisor-model')?option('supervisor-model','default')==='default'?null:option('supervisor-model',''):undefined,
    stallSeconds:args.includes('--stall-seconds')?Number(option('stall-seconds','')):undefined,
    milestoneSeconds:args.includes('--milestone-seconds')?Number(option('milestone-seconds','')):undefined,
  };
}
function runRoot(id:string){if(!id||id==='.'||id==='..'||path.basename(id)!==id)throw Error('Invalid run ID');return path.join(data,'runs',id);}
function printTaskResult(result:any){
  const full=args.includes('--full-result');
  const output=full?result:taskResultSummary(result,data);
  console.log(JSON.stringify(output,null,full?2:undefined));
}
async function candidateDir(id:string,candidateId:string){if(!candidateId)throw Error('Candidate ID required');const base=path.join(runRoot(id),'candidates');for(const name of await fs.readdir(base)){const dir=path.join(base,name);try{const m=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));if(m.candidateId===candidateId)return dir;}catch{}}throw Error('Candidate not found');}
try {
if(process.platform==='win32'&&['run','resume','doctor','verify','preview'].includes(command??''))throw Error('Native Windows execution is not supported by the POSIX process supervisor. Use WSL2 or the Linux container via scripts/avenrail-container.ps1.');
if ((command==='run'||command==='resume') && import.meta.url?.endsWith('.js') && !args.includes('--no-supervisor')) {
  const {checkBuild}=await import('../workspace/build-identity.js');
  await checkBuild(productRoot);
}
if(args.includes('--full-access')&&!(command==='run'&&args.includes('--in-place')))throw Error('--full-access is a compatibility flag for run --in-place. Tasks already run as the current user.');
if(args.includes('--five-roles')&&!(command==='run'&&args.includes('--in-place')))throw Error('--five-roles requires run --in-place');
if(command==='help'||command==='--help'||command==='-h'){console.log(JSON.stringify({commands:['version','doctor','run','resume','inspect','verify','preview'],diagnosticCommands:['observe','capture'],captureUsage:'capture --service-url URL --plan FILE --out NEW_DIR [--session-stdin]',observeUsage:'observe RUN_ID --observation-file FILE --data-dir DIR',execution:'CLI worker; no embedded management HTTP server',deliveryCommands:['replay'],replayUsage:'replay DELIVERY --list | --check ID --out DIR | --all --out DIR',inPlaceUsage:'run --in-place [--five-roles] [--executor NAME] --task FILE --repo GIT_ROOT [--write-dir RELATIVE_DIR] [--service-url LOOPBACK_URL]',usage:'run --task FILE --data-dir DIR [--role-policy FILE | --api-base-url URL --api-key-env NAME]; resume RUN_ID --data-dir DIR; inspect RUN_ID [--summary | --report FILE.html] --data-dir DIR; doctor --check-only [--executor codex|claude|opencode|codebuddy] [--data-dir DIR]'},null,2));}
else if(command==='capture'){
  const service=option('service-url',''),plan=option('plan',''),out=option('out','');
  if(!service||!plan||!out)throw Error('capture requires --service-url, --plan and --out');
  const url=new URL(service);
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Expected local service');
  let session:Exclude<import('playwright').BrowserContextOptions['storageState'],string>;
  if(args.includes('--session-stdin')){
    let input='';
    for await(const chunk of process.stdin){input+=chunk;if(input.length>131072)throw Error('Session input too large');}
    let value;try{value=JSON.parse(input);}catch{throw Error('Invalid session input');}
    if(value?.origin!==url.origin||!Array.isArray(value.cookies)||!value.cookies.length||value.cookies.some((c:any)=>c?.domain!==url.hostname))throw Error('Session origin mismatch');
    session={cookies:value.cookies,origins:[]};
  }
  const directory=path.resolve(out);
  await fs.mkdir(directory,{mode:0o700});
  const {acquireLease}=await import('../workspace/workspace.js');
  const {inProcessScope}=await import('../runtime/process-scope.js');
  const {captureInPlaceBrowser}=await import('../verification/in-place-browser.js');
  const lease=await acquireLease(directory,'capture');
  try{
    const status=await inProcessScope(lease.scope,()=>captureInPlaceBrowser(service,plan,directory,new AbortController().signal,Date.now()+300000,session));
    console.log(JSON.stringify({status,directory}));process.exitCode=status==='CAPTURED'?0:2;
  }finally{await lease.release();}
}
else if(command==='replay'){
  const {replay}=await import('./replay.js');
  const result=await replay(args);
  console.log(JSON.stringify(result));
  process.exitCode=['PASS','LISTED'].includes(result.status)?0:result.status==='FAIL'?2:3;
}
else if(command==='version'){console.log(JSON.stringify({productRoot,dataDir:data,source:'canonical',version:JSON.parse(await fs.readFile(path.join(productRoot,'package.json'),'utf8')).version}));}
else if(command==='doctor' && args.includes('--check-only')){
  const {checkEnvironment} = await import('./check-environment.js');
  const report = await checkEnvironment(backendId(option('executor','codex')), data);
  console.log(JSON.stringify(report,null,2));
  process.exitCode = report.status === 'PASS' ? 0 : 3;
}
else if(command==='doctor'){if(args.includes('--executor')&&option('executor','codex')!=='codex')throw Error('doctor currently probes the Codex executor only; use tests/native/p1-native-smoke.ts for both backends');const r=await doctor(Number(option('max-seconds','300')));console.log(JSON.stringify(r,null,2));process.exitCode=r.status==='PASS'?0:r.status==='CANCELLED'?130:3;}
else if(command==='run'&&args.includes('--in-place')){
  const {runInPlace}=await import('../orchestration/in-place.js');
  const result=await runInPlace(args,data,productRoot);
  console.log(JSON.stringify(result));
  process.exitCode=result.status==='REVIEW_REQUIRED'?2:3;
}
else if(command==='resume'&&args[0]?.startsWith('local-'))throw Error('In-place tasks retain edits on disk. Start a new in-place run after reviewing the recorded outcome.');
else if(command==='run'&&!args.includes('--legacy-profile')){
  if(args.includes('--profile'))throw Error('Use --legacy-profile explicitly for old examples');
  const preferences=await runPreferences(),task=option('task','');
  const prompt=option('prompt','')||(task?await fs.readFile(task,'utf8'):'');
  const start=args.includes('--no-supervisor')?runNext:runSupervised;
  const result=await start({prompt,dataDir:data,...preferences,...supervisorPreferences(),
    envFile:option('env-file','')||undefined,observationFile:option('observation-file','')||undefined,
    planGroupSize:args.includes('--plan-group-size')?Number(option('plan-group-size','')):undefined,
    installDependencies:args.includes('--install-dependencies')?true:undefined,
    followUps:!args.includes('--no-follow-ups'),repo:option('repo','')||undefined,
    maxSeconds:Number(option('max-seconds','1200')),maxDecisions:Number(option('max-decisions','24')),
    maxWork:Number(option('max-work-segments','12'))},{compactResult:!args.includes('--full-result')});
  printTaskResult(result);
  process.exitCode=result.status==='SUCCESS'?0:result.status==='VERIFIED_CANDIDATE'?2:3;
}
else if(command==='run'){
  if(args.includes('--unlimited')||args.includes('--model'))throw Error('Unlimited mode and model selection require a Next task');
  const r=await runTask({
    taskFile:option('task','tests/fixtures/tasks/2048.md'),
    profile:option('legacy-profile','web-2048'),
    dataDir:args.includes('--data-dir')?data:undefined,
    maxAttempts:Number(option('max-attempts','3')),
    maxSeconds:Number(option('max-seconds','1200')),
  });
  if(r.status==='SUCCESS')console.log(JSON.stringify(r,null,2));
  else printTaskResult(r);
  process.exitCode=r.status==='SUCCESS'?0:r.status==='CANCELLED'?130:r.status==='ERROR'?4:r.status==='PARTIAL'||r.status==='DEADLINE'?2:3;
}
else if(command==='resume'){
  if(args.includes('--no-supervisor')&&['--use-installed-runtime','--recovery-verification'].some(flag=>args.includes(flag)))throw Error('Runtime selection requires supervision');
  const start=args.includes('--no-supervisor')?(await import('./resume-direct.js')).resumeDirect:runSupervised;
  const result=await start({prompt:'',resumeId:args[0],dataDir:data,useInstalledRuntime:args.includes('--use-installed-runtime'),recoveryVerificationId:args.includes('--recovery-verification')?option('recovery-verification',''):undefined,...await runPreferences(),...supervisorPreferences(),
    envFile:option('env-file','')||undefined,observationFile:option('observation-file','')||undefined,
    planGroupSize:args.includes('--plan-group-size')?Number(option('plan-group-size','')):undefined,
    installDependencies:args.includes('--install-dependencies')?true:undefined,
    retrySealedPlanId:args.includes('--retry-sealed-plan')?option('retry-sealed-plan',''):undefined,
    repairSuccessMarkers:args.includes('--repair-success-markers'),
    maxSeconds:1200,additionalSeconds:args.includes('--additional-seconds')?Number(option('additional-seconds','')):undefined,
    maxDecisions:args.includes('--max-decisions')?Number(option('max-decisions','')):undefined,
    maxWork:args.includes('--max-work-segments')?Number(option('max-work-segments','')):undefined,
    followUps:!args.includes('--no-follow-ups')},{compactResult:!args.includes('--full-result')});
  printTaskResult(result);
  process.exitCode=result.status==='SUCCESS'?0:3;
}
else if(command==='observe'){
  const root=runRoot(args[0]);
  const state=JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8'));
  const file=option('observation-file','');
  if(state.id!==args[0]||!file||state.status==='SUCCESS')throw Error('observe requires an unfinished run and --observation-file FILE');
  const {recordOperatorObservation}=await import('../state/operator-observations.js');
  const note=await recordOperatorObservation({revision:state.revision},root,file,true);
  console.log(JSON.stringify({runId:state.id,status:'QUEUED',sha256:note.sha256,rawRef:note.rawRef}));
}
else if(command==='inspect'){
  const root=runRoot(args[0]);
  let r:any;
  try {
    r=JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8'));
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT') {
      console.log(JSON.stringify({error:'Run not yet initialized; check back after CLI starts processing',runId:args[0],status:'NOT_STARTED'}));
      process.exitCode=1;
    } else {
      throw error;
    }
  }
  if(r) {
    const supervision=await fs.readFile(path.join(root,'supervision.json'),'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});

    // Determine actual status: supervisor status takes precedence if enabled
    const waiting=supervision?.enabled&&supervision.status==='NEEDS_INPUT'&&supervision.phase==='waiting-input';
    const leaseStatus = supervision?.enabled && (supervision.status==='RUNNING'||waiting)
      ? await inspectSupervisorSession(data,supervision) : null;
    const actualStatus = leaseStatus ?? (supervision?.enabled ? supervision.status : r.status);

    // Assign to response
    if(supervision?.enabled){
      r.taskStatus=r.status;
      r.status=actualStatus;
      r.supervision=supervision;
    }

    // Set crashRecoveryReady and observation based on actual status
    if(leaseStatus){
      r.crashRecoveryReady=leaseStatus==='INTERRUPTED' && await crashRecoveryReady(r,root);
      r.observation=leaseStatus==='INTERRUPTED'
        ? 'Supervisor stopped before finalizing the run. Resume verifies worker cleanup before continuing.'
        : 'Supervisor cleanup is not confirmed. Check the process ownership record.';
      r.activity={...r.activity,phase:leaseStatus==='INTERRUPTED'?'interrupted':'stop-unconfirmed'};
    } else if(waiting){
      r.crashRecoveryReady=false;
      r.observation=supervision.waiting?.reason??'Waiting for an operator observation on this run.';
    } else if(actualStatus === 'RUNNING' && supervision?.enabled) {
      // Active supervision: cannot determine recovery status
      r.observation='Supervised task is actively running; inspect cannot determine recovery status during execution.';
    } else if(actualStatus === 'RUNNING' && !supervision?.enabled) {
      // Direct runner still active: check recovery readiness
      r.crashRecoveryReady=await crashRecoveryReady(r,root);
      r.observation=r.crashRecoveryReady?'Owner exited and owned processes are stopped; resume recovers this task and rechecks acceptance.':'Execution has not finalized; an active owner cannot be taken over.';
    } else {
      // Not running: always mark as potentially recoverable if stopped properly
      r.crashRecoveryReady=await crashRecoveryReady(r,root);
      if(r.crashRecoveryReady) {
        r.observation='Task is stopped; recovery available.';
      }
    }
    if(args.includes('--report')){
      if(args.includes('--summary')) throw Error('Choose --summary or --report');
      const {exportAcceptanceReport} = await import('./acceptance-report.js');
      console.log(JSON.stringify(await exportAcceptanceReport(root,r,option('report','')),null,2));
    } else if(args.includes('--summary')){
      const supervisor = supervision?.enabled ? supervision : null;
      const verification = r.verification;
      const current = verification && r.verificationId && verification.verificationId === r.verificationId
        && r.candidateId && verification.candidateId === r.candidateId
        && verification.contractDigest === r.acceptanceContract?.digest;
      const lastAction = r.history?.at(-1);
      const stoppedRequest = ['NEEDS_INPUT','STOPPED'].includes(actualStatus) && typeof lastAction?.result === 'string'
        ? lastAction.result : null;
      const reason = leaseStatus ? r.observation : ['RUNNING','SUCCESS'].includes(actualStatus) ? null
        : supervisor?.error || stoppedRequest || r.error || supervisor?.events?.at(-1)?.reason || null;
      console.log(JSON.stringify({
        runId: args[0], status: actualStatus, taskStatus: r.taskStatus ?? r.status,
        phase: leaseStatus ? r.activity.phase : supervisor?.phase ?? r.activity?.phase ?? null,
        candidateId: r.candidateId || null, reason,
        crashRecoveryReady: actualStatus === 'RUNNING' && supervisor ? null : r.crashRecoveryReady ?? null,
        verification: current ? {id: r.verificationId, status: verification.status,
          report: path.join(root,'verifications',r.verificationId,'report.json')} : null,
        delivery: actualStatus === 'SUCCESS' ? r.delivery ?? null : null,
      },null,2));
    } else {
      console.log(JSON.stringify(r,null,2));
    }
  }
}
else if(command==='verify'){const root=runRoot(args[0]),r=JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8'));if(r.mode==='next')throw Error('Next verification is controller-managed; resume a confirmed stopped checkpoint to continue');if(r.groupActive||r.status==='RUNNING')throw Error('Writer not confirmed stopped');const output=path.join(root,'candidates',new Date().toISOString().replace(/[:.]/g,'-')),selected=option('candidate','');const input=selected?path.join(await candidateDir(args[0],selected),'source'):r.delivery?path.join(r.delivery,'source'):r.candidates?.length?path.join(r.candidates.at(-1).output,'source'):path.join(root,'source');const result=await verify(input,output,r.taskHash,undefined,r.profile);console.log(JSON.stringify({output,...result},null,2));process.exitCode=result.status==='SUCCESS'?0:result.status==='ERROR'?4:2;}
else if(command==='preview'&&!option('dir','')&&JSON.parse(await fs.readFile(path.join(runRoot(args[0]),'run.json'),'utf8')).mode==='next'){
  const r=await previewNext(runRoot(args[0]),Number(option('max-seconds','1200')));
  console.log(JSON.stringify({closed:r.service.closed,error:r.error}));
  if(r.error)process.exitCode=4;
}
else if(command==='preview'){const dir=option('dir','')?path.resolve(option('dir','')):await candidateDir(args[0],option('candidate',''));const m=await validateDelivery(dir);const server=await serve(path.join(dir,'dist'));console.log(JSON.stringify({candidateId:m.candidateId,url:server.url}));const stop=()=>{void server.close().then(()=>process.exit(0));};process.once('SIGINT',stop);process.once('SIGTERM',stop);}
else throw Error('Supported: help, version, doctor, run, resume [--unlimited | --additional-seconds N] [--model ID|default], inspect, verify, preview');

} catch(error){
  const failure={status:'ERROR',reason:String(error)};
  if(command==='run'||command==='resume'){
    let id:string|undefined,root:string|undefined;
    const evidence:Record<string,string>={};
    if(command==='resume'&&args[0]&&!['.','..'].includes(args[0])&&path.basename(args[0])===args[0]){
      for(const [kind,name] of [['run','run.json'],['supervision','supervision.json']]){
        const file=path.join(runRoot(args[0]),name);
        if(await fs.stat(file).then(s=>s.isFile(),()=>false))evidence[kind]=file;
      }
      if(Object.keys(evidence).length){id=args[0];root=runRoot(id);}
    }
    printTaskResult({...failure,id,runRoot:root,evidence});
    failure.reason=failure.reason.slice(0,512);
  }
  console.error(JSON.stringify(failure));
  process.exitCode=4;
}
