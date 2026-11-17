import {promises as fs} from 'node:fs';
import path from 'node:path';
import {startCommand} from '../runtime/command-runner.js';
import {codexIsolation,type CommandIsolation} from '../runtime/isolation.js';
import {armDeadline} from '../runtime/deadline-timer.js';
import {AcpPeer} from './acp-protocol.js';
import {readAcpApiKey,type AcpConfig} from './acp-config.js';
import type {NativeRequest,NativeResult} from './types.js';
/** An OS sandbox encloses the entire adapter including its native tools. ACP permissions alone are NOT a sandbox. */
export function acpIsolation(config:AcpConfig):CommandIsolation {
 return {id:'acp/codex-native-v1',launch(input){
  const launch=codexIsolation.launch({...input,network:'none'});
  if(config.network==='model'){
   const domains=config.provider==='codex'?['api.openai.com','chatgpt.com']:['api.anthropic.com'];
   launch.argv=launch.argv.filter((arg,i,args)=>!(arg==='-c'&&args[i+1]==='permissions.avenrail-command.network.enabled=false')&&arg!=='permissions.avenrail-command.network.enabled=false');
   const at=launch.argv.indexOf('--');launch.argv.splice(at,0,'--enable','network_proxy','-c','permissions.avenrail-command.network.enabled=true','-c','permissions.avenrail-command.network.allow_local_binding=false','-c','permissions.avenrail-command.network.domains={'+domains.map(d=>JSON.stringify(d)+'="allow"').join(',')+'}');
  }
  return launch;
 }};
}
export async function executeAcp(input:NativeRequest,config:AcpConfig,dependencies:{isolation?:CommandIsolation;start?:typeof startCommand}={}):Promise<NativeResult>{
 const result:NativeResult={backend:config.provider,transport:'acp',status:'BLOCKED',work:input.work,stopConfirmed:true,adapterVersion:config.adapterVersion};
 let proc:ReturnType<typeof startCommand>|undefined,peer:AcpPeer|undefined,error:unknown,session:string|undefined,complete=false;
 let apiKey:string|undefined,eventFailure:unknown,eventWrites=Promise.resolve(),eventCount=0;
 const eventFile=path.join(input.dir,'acp-events.jsonl');
 const redact=(text:string)=>apiKey?text.replaceAll(apiKey,'[REDACTED_ACP_KEY]'):text;
 const onUpdate=(update:any)=>{
  const line=redact(JSON.stringify({type:'acp-update',at:Date.now(),seq:++eventCount,update}))+'\n';
  eventWrites=eventWrites.then(()=>fs.appendFile(eventFile,line)).catch(e=>{eventFailure??=e;peer?.fail(e);});
 };
 let abort=()=>{};let clearDeadline:(()=>void)|undefined;
 try{
  if(input.schema)throw Error('ACP executor does not support schema-constrained roles; use native');
  if(input.scoped!==true||input.sandbox!=='workspace-write')throw Error('ACP experimental channel only supports scoped writable executors');
  if(input.threadId)throw Error('ACP experiment does not reuse native or persisted sessions; start a fresh session');
  if(input.model)throw Error('ACP model selection is not implemented; use native default or adapter configuration');
  input.signal.throwIfAborted();if(Date.now()>=input.deadline)throw Error('ACP deadline reached');
  if(config.auth&&config.network!=='model')throw Error('ACP API key authentication requires restricted model network');
  apiKey=config.auth?await readAcpApiKey(config.auth,input.work,input.controlRoot):undefined;
  await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'input.md'),input.prompt,{flag:'wx'});
  await fs.writeFile(eventFile,'',{flag:'wx',mode:0o600});
  const home=await fs.mkdtemp(path.join(input.work,'.acp-runtime-')); result.profilePolicy='fresh-per-role';
  // Never inherit host auth, plugins, HOME, or MCP config. Task env does NOT authorize model credentials.
  const env={...input.taskEnvironment};for(const key of ['HOME','CODEX_HOME','CLAUDE_CONFIG_DIR','NODE_OPTIONS','NODE_PATH','PYTHONPATH','PATH','TMPDIR'])delete env[key];
  env.CODEX_HOME=path.join(home,'codex');env.CLAUDE_CONFIG_DIR=path.join(home,'claude');
  await fs.mkdir(env.CODEX_HOME,{recursive:true});await fs.mkdir(env.CLAUDE_CONFIG_DIR,{recursive:true});
  const adapterTempDir=path.join(home,'tmp');await fs.mkdir(adapterTempDir,{mode:0o700});
  const adapterEnvironment=apiKey?{[config.provider==='codex'?'CODEX_API_KEY':'ANTHROPIC_API_KEY']:apiKey,...(config.provider==='codex'?{NO_BROWSER:'1'}:{})}:undefined;
  proc=(dependencies.start??startCommand)({work:input.work,readRoots:config.readRoots,writeRoots:[input.work],denyRoots:[input.controlRoot??input.dir],taskEnvironment:env,adapterEnvironment,adapterTempDir,
   logDir:path.join(input.dir,'process'),deadline:()=>input.deadline,signal:input.signal,isolation:dependencies.isolation??acpIsolation(config),onStop:confirmed=>{result.stopConfirmed=confirmed;}},
   {argv:config.argv,cwd:input.work,timeoutMs:Number.isFinite(input.deadline)?Math.max(1,input.deadline-Date.now()):2147483647,maxOutputBytes:16*1024*1024},
   {connect:stream=>{stream.on('error',e=>peer?.fail(e));peer=new AcpPeer(line=>{if(!stream.writable)throw Error('ACP stdin closed');stream.write(line);},16*1024*1024,onUpdate,config.permissionPolicy==='sandboxed-once');},stdout:bytes=>peer!.receive(bytes)});
  result.pid=proc.pid;
  proc.owned.close.then(()=>peer!.close(),e=>peer!.fail(e));
  abort=()=>{try{if(session)peer!.notify('session/cancel',{sessionId:session});}catch{}peer!.fail(Error('ACP cancelled'));};
  input.signal.addEventListener('abort',abort,{once:true});if(input.signal.aborted)abort();
  clearDeadline=armDeadline(input.deadline,()=>{try{if(session)peer!.notify('session/cancel',{sessionId:session});}catch{}peer!.fail(Error('ACP deadline reached'));});
  const initialized=await peer!.request('initialize',{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},clientInfo:{name:'avenrail',version:'experimental-acp-v1'}});
  if(initialized?.protocolVersion!==1)throw Error('ACP protocol version mismatch');
  result.agentInfo=initialized.agentInfo;result.capabilities=initialized.agentCapabilities;
  // ACP v1 agent-method auth is explicit. The API key never enters JSON-RPC params.
  if(apiKey&&config.provider==='codex'){
   if(!Array.isArray(initialized.authMethods)||!initialized.authMethods.some((m:any)=>m?.id==='api-key'&&(m.type===undefined||m.type==='agent')))
    throw Error('ACP adapter did not advertise an agent-managed api-key authentication method');
   await peer!.request('authenticate',{methodId:'api-key'});
  }
  const created=await peer!.request('session/new',{cwd:input.work,mcpServers:[]});session=created?.sessionId;peer!.setSession(session!);
  // Fresh sessions avoid adapter/provider/checkpoint history ambiguity. The Avenrail handoff carries task facts.
  const response=await peer!.request('session/prompt',{sessionId:session,prompt:[{type:'text',text:input.prompt}]});
  result.stopReason=response?.stopReason;
  if(response?.stopReason!=='end_turn')throw Error('ACP did not finish its turn: '+response?.stopReason);
  if(peer!.permissionDenied)throw Error('ACP requested unavailable permission; role cannot be signed as generated');
  complete=true;
 }catch(e){error=e;}
 finally{
  clearDeadline?.();input.signal.removeEventListener('abort',abort);
  if(proc){try{
   // end_turn never implies stopConfirmed: terminate and prove ownership cleanup first.
   if(!complete&&session)try{peer!.notify('session/cancel',{sessionId:session});}catch{}
   const evidence=await proc.finish();result.stopConfirmed=evidence.confirmed;result.processEvidence=evidence;
   if(evidence.timedOut)error??=Error('ACP process deadline reached');
   if(evidence.spawnError||evidence.exit?.code!=null&&evidence.exit.code!==0)error??=Error('ACP adapter process failed: '+(evidence.spawnError??evidence.exit.code));
  }catch(e){error??=e;}}
 }
 await eventWrites;
 if(eventFailure)error??=eventFailure;
 if(peer?.error)error??=peer.error;
 result.outputMessage=peer?.output===undefined?undefined:redact(peer.output);
 result.error=error?redact(String(error)):undefined;
 result.status=!result.stopConfirmed?'STOP_UNCONFIRMED':input.signal.aborted?'CANCELLED':Date.now()>=input.deadline?'DEADLINE':error?'BLOCKED':complete?'GENERATED':'BLOCKED';
 result.sessionPolicy='fresh-per-role'; // Deliberately no threadId: do not persist an unusable ACP session.
 result.eventsFile=eventFile;result.eventCount=eventCount;result.authentication=apiKey?'operator-api-key-file':'none';
 result.approvedPermissions=peer?.approvedPermissions??0;result.permissionPolicy=config.permissionPolicy??'deny';
 if(result.status==='BLOCKED')result.failure={category:/Authentication required|authentication|auth file|API key/i.test(String(error))?'AUTH':'ACP_PROTOCOL_OR_CONFIGURATION',necessaryCondition:'Inspect ACP evidence and provide a compatible sandboxed adapter; no native fallback or permission widening was attempted.'};
 try{await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'acp-events.json'),redact(JSON.stringify(peer?.events??[])),{mode:0o600});await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(result,null,2));}catch(e){result.persistenceError=String(e);if(result.status==='GENERATED')result.status='ERROR';}
 return result;
}
