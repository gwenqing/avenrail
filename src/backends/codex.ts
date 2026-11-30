import {writeModelOutput} from './model-output.js';
import {modelLaunch} from './model-connection.js';
import type {NativeRequest,NativeResult} from './types.js';
import {resolveHostExecutable} from '../runtime/executables.js';
import {armDeadline} from '../runtime/deadline-timer.js';
import {verifiedToolOverrides,type InventoryProbe} from '../agents/native-tools.js';
import {spawnSupervised} from '../runtime/process-scope.js';
import {scopedFilesystem,prepareIsolationRoots} from '../runtime/permissions.js';
import {monitorOwned} from '../runtime/process.js';
import {execFile,spawn,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {parseEvents,classifyFailure} from './events.js';
import {watchTransportRecovery} from './transport-recovery.js';
export const codexPath=resolveHostExecutable('codex',process.env.AVENRAIL_CODEX_PATH);
export function probeScopedTools(work:string,deadline:number,signal:AbortSignal,probes:InventoryProbe[]){
 return verifiedToolOverrides((args,timeout)=>new Promise(resolve=>{
  const child=execFile(codexPath,args,{cwd:work,encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:4*1024*1024},(error,stdout)=>{
   signal.removeEventListener('abort',stop);
   const code=typeof error?.code==='string'?error.code:error?.killed&&!signal.aborted?'ETIMEDOUT':undefined;
   resolve({status:typeof error?.code==='number'?error.code:error?null:0,signal:error?.signal??null,
    error:code?Object.assign(new Error('Native inventory probe failed'),{code}):undefined,stdout});
  });
  // Wait for the execFile close callback before reporting a stopped probe.
  const stop=()=>{child.kill('SIGKILL');};
  signal.addEventListener('abort',stop,{once:true});
  if(signal.aborted)stop();
 }),deadline,signal,probes);
}
export async function execute(input:NativeRequest){
 let launch:ReturnType<typeof modelLaunch>|undefined;
 if(input.connection){
  try{launch=modelLaunch('codex',input.connection);}
  catch(error){
   const failure=classifyFailure(String(error));
   if(failure.category==='AUTH')failure.necessaryCondition='Provide the configured model API key in the host environment.';
   const denied:NativeResult={work:input.work,status:'BLOCKED',stopConfirmed:true,failure,error:String(error)};
   await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(denied));return denied;
  }
 }
 let drain:Promise<unknown>|undefined;
 let child:ReturnType<typeof spawnSupervised>|undefined;
 let toolOverrides:string[]=[];
 const probes:InventoryProbe[]=[];
 try{
  if(input.scoped)toolOverrides=await probeScopedTools(input.work,input.deadline,input.signal,probes);
 }catch(error){
  const failure={work:input.work,status:input.signal.aborted?'CANCELLED':Date.now()>=input.deadline?'DEADLINE':'BLOCKED',stopConfirmed:true,
   noNativeAction:true,toolConfiguration:{effectiveInventoryVerified:false,probes},error:input.signal.aborted?'Cancelled before model launch':String(error),
   failure:{category:'TOOL_CONFIGURATION',necessaryCondition:'The CLI host must enumerate native tools and verify all external servers are disabled in this role working directory. See toolConfiguration.probes; agent resource lists cannot diagnose this host preflight.'}};
  await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(failure));return failure;
 }
 const prefix=[...toolOverrides,'--ask-for-approval','never',...(input.scoped?['--disable','shell_snapshot']:[]),...(input.scoped?['--disable','apps','--disable','plugins','--disable','remote_plugin','-c','agents.enabled=false']:[]),...(input.authStore?['-c','cli_auth_credentials_store="ephemeral"']:[])];
 const writeRoots=[...(input.sandbox==='read-only'?[]:(input.writeRoots??[input.work])),...(input.scratch?[input.scratch]:[])];
 if(input.scoped)prepareIsolationRoots(writeRoots);
 const fsPolicy=scopedFilesystem({readRoots:[input.work,...input.readRoots??[]],writeRoots,credentialRoots:writeRoots,readOnlyRoots:input.readOnlyRoots,denyRoots:input.denyRoots,executables:[process.execPath,codexPath]});
 const shellEnv='{'+Object.entries({...input.taskEnvironment,PATH:process.env.PATH??'/usr/bin:/bin',HOME:input.scratch??input.work,TMPDIR:input.scratch??input.work,LANG:'en_US.UTF-8'}).map(([key,value])=>JSON.stringify(key)+'='+JSON.stringify(value)).join(',')+'}';
 const policy=input.scoped?['-c','default_permissions="avenrail-role"','-c','permissions.avenrail-role.filesystem='+fsPolicy,'-c','shell_environment_policy.inherit="none"','-c','shell_environment_policy.set='+shellEnv,...(input.loopback||input.dependencyNetwork?['--enable','network_proxy','-c','permissions.avenrail-role.network.enabled=true','-c','permissions.avenrail-role.network.allow_local_binding=true','-c','permissions.avenrail-role.network.domains='+'{'+[...(input.loopback?['"localhost"="allow"','"127.0.0.1"="allow"','"::1"="allow"']:[]),...(input.dependencyNetwork?['"registry.npmjs.org"="allow"']:[])].join(',')+'}']:['-c','permissions.avenrail-role.network.enabled=false'])]:['--sandbox',input.sandbox??'workspace-write'];
 const extra=['--skip-git-repo-check',...(input.schema?['--output-schema',input.schema]:[])];
 const modelArgs=[...launch?.args??[],...input.model?['--model',input.model]:[]];
 const argv=input.threadId?[...prefix,...policy,'--cd',input.work,'exec','resume',...modelArgs,'--json','--skip-git-repo-check',input.threadId,'-']:[...prefix,'exec',...modelArgs,...policy,'--json','--cd',input.work,...extra,'-'];
 const publicArgv=argv.map(a=>a.startsWith('shell_environment_policy.set=')?'shell_environment_policy.set=<runtime environment>':a);
 const facts:any={argv:publicArgv,toolConfiguration:input.scoped?{disabledServers:toolOverrides.length/2,effectiveInventoryVerified:true,probes}:undefined,executable:codexPath,work:input.work,start:new Date().toISOString(),threadId:input.threadId??null,node:process.version,status:'RUNNING',stopConfirmed:true,groupActive:false,authStore:input.authStore??'existing native configuration'};
 let owned:ReturnType<typeof monitorOwned>|undefined,out:Awaited<ReturnType<typeof fs.open>>|undefined,err:typeof out,clearDeadline:(()=>void)|undefined,fatalPoll:NodeJS.Timeout|undefined,fatalFailure:ReturnType<typeof classifyFailure>|undefined,error:unknown,aborted=false;
 const stop=()=>{aborted=true;if(owned)void owned.stop().catch(e=>{facts.cleanupError=String(e);});};
 const transport=watchTransportRecovery(code=>{
  if(aborted||input.signal.aborted||Date.now()>=input.deadline||owned?.closed)return;
  fatalFailure={category:'NETWORK',code,necessaryCondition:'The native model transport failed without recovering. Use the stopped-call evidence to reconcile the candidate or select an authorized route.'};
  facts.transportFailureAt=new Date().toISOString();
  stop();
 });
 try{
  await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'input.md'),input.prompt);
  const version=spawnSync(codexPath,['--version'],{encoding:'utf8',timeout:10000,maxBuffer:1024*1024});await fs.writeFile(path.join(input.dir,'version.log'),(version.stdout??'')+(version.stderr??''));facts.executorVersion=version.stdout?.trim()||'UNAVAILABLE';
  if(input.model)facts.configuredModel=input.model;else try{facts.configuredModel=(await fs.readFile(path.join(homedir(),'.codex/config.toml'),'utf8')).match(/^model\s*=\s*"([^"]+)"/m)?.[1]??'UNKNOWN';}catch{facts.configuredModel='UNKNOWN';}facts.modelObservation='Configured selection; not server-reported identity';
  await fs.writeFile(path.join(input.dir,'intent.json'),JSON.stringify(facts,null,2));
  if(input.signal.aborted||Date.now()>=input.deadline){aborted=true;return await finish();}
  out=await fs.open(path.join(input.dir,'stdout.jsonl'),'wx');err=await fs.open(path.join(input.dir,'stderr.log'),'wx');
  child=spawnSupervised(codexPath,argv,{cwd:input.work,env:launch?.env,shell:false,detached:true,stdio:['pipe','pipe',launch?'pipe':err.fd]});owned=monitorOwned(child);
  drain=Promise.all([writeModelOutput(child.stdout!,out,launch?.key,transport.write),
   ...(launch?[writeModelOutput(child.stderr!,err,launch.key)]:[])].map(stream=>stream.catch(e=>{error??=e;stop();})));
  child.stdin!.on('error',e=>{facts.stdinError=String(e);});facts.pid=child.pid;facts.stopConfirmed=false;
  fatalPoll=setInterval(()=>{if(aborted)return;void fs.readFile(path.join(input.dir,'stderr.log'),'utf8').then(raw=>{if(!aborted&&!input.signal.aborted&&Date.now()<input.deadline&&/401 Unauthorized|Missing bearer|insufficient_quota|quota[^\n]*exceeded|usage limit[^\n]*reached/i.test(raw)){fatalFailure=classifyFailure(raw);stop();}}).catch(()=>{});},200);
  input.signal.addEventListener('abort',stop,{once:true});clearDeadline=armDeadline(input.deadline,stop);if(input.signal.aborted)stop();
  // Monitoring exists before any post-spawn persistence can fail.
  await fs.writeFile(path.join(input.dir,'intent.json'),JSON.stringify(facts,null,2));
  child.stdin!.on('error',e=>{facts.stdinError=String(e);});child.stdin!.end(input.prompt);
  await Promise.race([owned.close,new Promise<void>(resolve=>{const poll=setInterval(()=>{if(aborted){clearInterval(poll);resolve();}},20);owned!.close.finally(()=>clearInterval(poll));})]);
 }catch(e){error=e;}finally{
  transport.close();clearDeadline?.();if(fatalPoll)clearInterval(fatalPoll);input.signal.removeEventListener('abort',stop);
  if(owned){try{const evidence=await owned.stop();facts.stopConfirmed=evidence.confirmed;facts.groupActive=evidence.groupActive;facts.closeObserved=evidence.closed;facts.code=evidence.exit.code;facts.signal=evidence.exit.signal;facts.cleanupMs='cleanupMs'in evidence?evidence.cleanupMs:0;if(evidence.spawnError)error??=new Error(evidence.spawnError);}catch(e){facts.stopConfirmed=false;facts.groupActive=true;facts.cleanupError=String(e);}}
  if(!facts.stopConfirmed){child?.stdout?.destroy();child?.stderr?.destroy();}
  await drain;
  for(const handle of [out,err])if(handle)await handle.close().catch(e=>{error??=e;});
 }
 return await finish();
 async function finish(){
  let raw='',stderr='';try{if(out)raw=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');}catch{}try{if(err)stderr=await fs.readFile(path.join(input.dir,'stderr.log'),'utf8');}catch{}
  // Only an intact stream consisting exclusively of lifecycle/error events proves no tool ran.
  const parsed=parseEvents(raw);
  facts.noNativeAction=!parsed.malformed&&raw.endsWith('\n')&&parsed.errors.length>0&&
    raw.trim().split('\n').every(line=>['thread.started','turn.started','turn.failed','error'].includes(JSON.parse(line).type));
  if(parsed.threadId)facts.threadId=parsed.threadId;facts.usage=parsed.usage??null;facts.malformed=parsed.malformed;facts.nativeDiagnostics=parsed.errors;facts.recoveredTransportDiagnostics=parsed.recoveredErrors;facts.end=new Date().toISOString();facts.error=error?String(error):undefined;
  facts.status=!facts.stopConfirmed?'STOP_UNCONFIRMED':input.signal.aborted?'CANCELLED':Date.now()>=input.deadline?'DEADLINE':fatalFailure?'BLOCKED':error?'ERROR':facts.code!==0||!parsed.complete||parsed.malformed?'BLOCKED':'GENERATED';
  if(facts.status==='BLOCKED'){
   const diagnosed=classifyFailure(JSON.stringify(parsed.errors)+'\n'+stderr+'\n'+(facts.error??''));
   // A CLI may exit with an actionable stderr error before emitting JSONL or
   // before the fatal-error poll runs. Do not relabel that as protocol damage.
   const knownFailure=diagnosed.category!=='EXECUTOR_ERROR'&&(facts.code!==0||!raw.trim())?diagnosed:undefined;
   facts.failure=fatalFailure??(diagnosed.category==='INPUT_TOO_LARGE'?diagnosed:undefined)??knownFailure??
    (facts.signal?{category:'PROCESS_EXIT',necessaryCondition:'Native process exited unexpectedly; retry read-only work only after stop confirmation.'}:
     (parsed.malformed||!parsed.complete&&!parsed.errors.length)?{category:'PROTOCOL',necessaryCondition:'Inspect the preserved damaged/incomplete JSONL; no successful generation can be signed.'}:diagnosed);
  }
  try{await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(facts,null,2));}catch(e){facts.persistenceError=String(e);if(facts.status==='GENERATED')facts.status='ERROR';}
  return facts;
 }
}
