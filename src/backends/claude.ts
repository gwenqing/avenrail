import {writeModelOutput} from './model-output.js';
import {modelLaunch} from './model-connection.js';
import {armDeadline} from '../runtime/deadline-timer.js';
import {promises as fs} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import path from 'node:path';
import {monitorOwned} from '../runtime/process.js';
import {spawnSupervised} from '../runtime/process-scope.js';
import {commandRunner} from '../runtime/command-runner.js';
import {classifyFailure} from '../runtime/errors.js';
import {openToolBroker,type BrokerRunner} from './tool-broker.js';
import {claudeOutput} from './output.js';
import type {NativeRequest,NativeResult} from './types.js';
export const claudePath=process.env.AVENRAIL_CLAUDE_PATH ?? 'claude';
/** Official --restricted support starts at 2.1.248. Unknown/prerelease builds fail closed.
 * Help text is deliberately incomplete and is not a capability manifest.
 */
export function supportedClaudeVersion(raw:string):boolean {
  const match=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?: \(Claude Code\))?$/.exec(raw.trim());
  if(!match)return false;
  const [major,minor,patch]=match.slice(1).map(Number);
  return [major,minor,patch].every(Number.isSafeInteger)&&
    (major>2 || major===2&&(minor>1 || minor===1&&patch>=248));
}
export function claudeArguments(input:{configFile:string;settingsFile:string;schema?:string;threadId?:string;model?:string;maxBudgetUsd?:number}) {
  return ['--print','--verbose','--output-format','stream-json','--restricted','--tools','',
    '--strict-mcp-config','--mcp-config',input.configFile,'--setting-sources','',
    '--settings',input.settingsFile,'--permission-mode','dontAsk','--allowedTools','mcp__avenrail__run',
    '--disable-slash-commands',...(input.maxBudgetUsd?['--max-budget-usd',String(input.maxBudgetUsd)]:[]),...(input.model?['--model',input.model]:[]),...(input.schema?['--json-schema',input.schema]:[]),
    ...(input.threadId?['--resume',input.threadId]:[])];
}
/** Claude owns its agent loop, but its ONLY external tool is the Avenrail broker.
 * Built-in host read/edit/shell/network tools are disabled. All generated commands use the same isolation provider as verification.
 */
export async function executeClaude(input:NativeRequest, dependencies:{executable?:string;createRunner?:BrokerRunner}={}):Promise<NativeResult> {
  const executable=dependencies.executable??claudePath;
  const facts:NativeResult={backend:'claude',status:'RUNNING',work:input.work,stopConfirmed:true,configuredModel:input.model??'native default',start:new Date().toISOString()};
  let drain:Promise<unknown>|undefined;
  let broker:Awaited<ReturnType<typeof openToolBroker>>|undefined,owned:ReturnType<typeof monitorOwned>|undefined;
  let stdout:Awaited<ReturnType<typeof fs.open>>|undefined,stderr:typeof stdout;
  let clearDeadline:(()=>void)|undefined,outputPoll:NodeJS.Timeout|undefined,error:unknown;
  const local=new AbortController();
  const stop=()=>{local.abort();if(owned)void owned.stop().catch(e=>{error??=e;});};
  let ownsConfig=false;
  const configFile=path.join(input.dir,'mcp-private.json'),settingsFile=path.join(input.dir,'claude-settings.json');
  try {
    const launch=input.connection?modelLaunch('claude',input.connection):undefined;
    if(input.scoped!==true || !['read-only','workspace-write'].includes(input.sandbox??''))throw Error('Claude backend requires explicit scoped execution');
    input.signal.throwIfAborted();if(Date.now()>=input.deadline)throw Error('Role deadline reached');
    await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'input.md'),input.prompt);
    // Capability checks are bounded; unsupported CLIs fail closed, never retry with relaxed flags.
    const version=spawnSync(executable,['--version'],{encoding:'utf8',timeout:Math.max(1,Math.min(5000,input.deadline-Date.now()))});
    facts.executorVersion=version.stdout?.trim()||'UNAVAILABLE';
    if(version.error||version.status!==0||!supportedClaudeVersion(facts.executorVersion))throw Error('Claude CLI requires a recognized stable version >= 2.1.248 for restricted execution');
    await fs.writeFile(path.join(input.dir,'version.log'),facts.executorVersion+'\n');
    const schema=input.schema?await fs.readFile(input.schema,'utf8'):undefined;
    if(schema)JSON.parse(schema);
    const toolWork=input.scratch??(input.sandbox==='read-only'?undefined:input.work);
    if(!toolWork)throw Error('Read-only Claude role needs an authorized scratch');
    const createRunner=dependencies.createRunner??((signal,onStop)=>{
      const native=commandRunner({work:toolWork,taskEnvironment:input.taskEnvironment,readRoots:[input.work,...input.readRoots??[]],
        writeRoots:input.sandbox==='read-only'?[toolWork]:[...new Set([input.work,toolWork])],denyRoots:[configFile,settingsFile],
        logDir:path.join(input.dir,'tool-commands'),deadline:()=>input.deadline,signal,onStop});
      return request=>native({...request,network:input.dependencyNetwork?(input.loopback?'task':'dependencies'):input.loopback?'loopback':'none'});
    });
    broker=await openToolBroker({work:input.work,deadline:input.deadline,signal:local.signal,createRunner,logFile:path.join(input.dir,'tools.jsonl')});
    const config=await fs.open(configFile,'wx',0o600);ownsConfig=true;
    try{await config.writeFile(JSON.stringify({mcpServers:{avenrail:broker.config}}));}finally{await config.close();}
    await fs.writeFile(settingsFile,JSON.stringify({disableAllHooks:true,enabledPlugins:{},permissions:{defaultMode:'dontAsk'}}),{flag:'wx',mode:0o600});
    const argv=claudeArguments({maxBudgetUsd:input.maxBudgetUsd,configFile,settingsFile,schema,threadId:input.threadId,model:input.model});
    // Parse the full security argv without a prompt/model call. Version is the
    // support guarantee: --help may short-circuit validation in some CLI builds,
    // so a successful preflight is NOT proof of runtime isolation semantics.
    input.signal.throwIfAborted();if(Date.now()>=input.deadline)throw Error('Role deadline reached');
    const probe=spawnSync(executable,[...claudeArguments({configFile,settingsFile,
      model:input.model,schema:schema??'{"type":"object"}',threadId:input.threadId??'00000000-0000-4000-8000-000000000001'}),'--help'],
      {cwd:input.work,encoding:'utf8',input:'',timeout:Math.max(1,Math.min(5000,input.deadline-Date.now())),maxBuffer:1024*1024});
    if(probe.error||probe.status!==0)throw Error('Claude CLI rejected required restricted/tool/schema arguments during no-model preflight');
    facts.argv=argv;facts.executable=executable;facts.isolation='Avenrail broker / codex-native-v1';
    await fs.writeFile(path.join(input.dir,'intent.json'),JSON.stringify(facts,null,2));
    stdout=await fs.open(path.join(input.dir,'stdout.jsonl'),'wx');stderr=await fs.open(path.join(input.dir,'stderr.log'),'wx');
    input.signal.throwIfAborted();if(Date.now()>=input.deadline)throw Error('Role deadline reached');
    const child=spawnSupervised(executable,argv,{cwd:input.work,env:launch?.env,shell:false,detached:true,stdio:['pipe',launch?'pipe':stdout.fd,launch?'pipe':stderr.fd]});
    owned=monitorOwned(child);
    if(launch)drain=Promise.all([writeModelOutput(child.stdout!,stdout,launch.key),writeModelOutput(child.stderr!,stderr,launch.key)].map(stream=>stream.catch(e=>{error??=e;stop();})));
    facts.pid=child.pid;facts.stopConfirmed=false;
    child.stdin!.on('error',e=>{facts.stdinError=String(e);});
    input.signal.addEventListener('abort',stop,{once:true});clearDeadline=armDeadline(input.deadline,stop);
    outputPoll=setInterval(()=>{void Promise.all(['stdout.jsonl','stderr.log'].map(f=>fs.stat(path.join(input.dir,f))))
      .then(stats=>{if(stats.some(s=>s.size>16*1024*1024)){error??=Error('Native output limit exceeded');stop();}}).catch(()=>{});},250);
    if(input.signal.aborted)stop();
    child.stdin!.end(input.prompt+'\nUse mcp__avenrail__run for all file reads, edits and commands. Built-in tools are intentionally disabled. Work only within this role authorization; do not start background services.\n');
    await Promise.race([owned.close,new Promise<void>(resolve=>{local.signal.addEventListener('abort',()=>resolve(),{once:true});if(local.signal.aborted)resolve();})]);
  }catch(e){error=e;}
  finally{
    clearDeadline?.();if(outputPoll)clearInterval(outputPoll);input.signal.removeEventListener('abort',stop);
    if(owned){try{const e=await owned.stop();facts.stopConfirmed=e.confirmed;facts.code=e.exit.code;facts.signal=e.exit.signal;facts.cleanupMs=e.cleanupMs;if(e.spawnError)error??=Error(e.spawnError);}catch(e){facts.stopConfirmed=false;error??=e;}}
    if(broker){try{const cleanup=await broker.close();facts.tools=cleanup;facts.stopConfirmed=facts.stopConfirmed&&cleanup.confirmed;if(!cleanup.healthy)error??=Error('Tool broker failed');if(cleanup.cancelled)error??=Error('Tool session cancelled before completion');}catch(e){facts.stopConfirmed=false;error??=e;}}
    await drain;
    for(const handle of [stdout,stderr])if(handle)await handle.close().catch(e=>{error??=e;});
    // Ephemeral broker credentials are never part of a durable report or delivery.
    if(ownsConfig)await fs.rm(configFile,{force:true}).catch(e=>{error??=e;});
  }
  let raw='',diagnostic='';
  try{if(stdout)raw=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');}catch{}
  try{if(stderr)diagnostic=await fs.readFile(path.join(input.dir,'stderr.log'),'utf8');}catch{}
  const parsed=claudeOutput(raw,Boolean(input.schema),input.threadId);
  facts.threadId=parsed.threadId;facts.usage=parsed.usage;facts.reportedCostUsd=parsed.reportedCostUsd;facts.outputMessage=parsed.outputMessage;
  facts.malformed=parsed.malformed;facts.nativeDiagnostics=parsed.errors;facts.end=new Date().toISOString();
  facts.error=error?String(error):undefined;
  facts.status=!facts.stopConfirmed?'STOP_UNCONFIRMED':input.signal.aborted?'CANCELLED':Date.now()>=input.deadline?'DEADLINE':
    error?'BLOCKED':facts.code!==0||!parsed.complete?'BLOCKED':'GENERATED';
  if(facts.status==='BLOCKED'){
    facts.failure=classifyFailure(String(error??'')+'\n'+diagnostic+'\n'+JSON.stringify(parsed.errors));
    if((facts.failure as any).category==='AUTH')facts.failure={category:'AUTH',necessaryCondition:input.connection?
      'Check the configured model API key and endpoint.':'Restore valid native Claude CLI authentication; credentials are not changed by Avenrail.'};
  }
  try{await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(facts,null,2));}catch(e){facts.persistenceError=String(e);if(facts.status==='GENERATED')facts.status='ERROR';}
  return facts;
}
