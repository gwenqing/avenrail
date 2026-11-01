import {scopedFilesystem} from '../permissions.js';
import {monitorOwned} from '../process.js';
import {spawn,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {parseEvents,classifyFailure} from './events.js';
export const codexPath=process.env.AVENRAIL_CODEX_PATH??'/Users/admin/.nvm/versions/node/v22.22.2/bin/codex';
export async function execute(input:{work:string;dir:string;prompt:string;threadId?:string;deadline:number;signal:AbortSignal;authStore?:'ephemeral';sandbox?:'read-only'|'workspace-write';schema?:string;scoped?:boolean;loopback?:boolean;readRoots?:string[];scratch?:string}){
 const prefix=['--ask-for-approval','never',...(input.scoped?['--disable','shell_snapshot']:[]),...(input.scoped&&input.sandbox==='read-only'?['--disable','apps','--disable','plugins','--disable','remote_plugin']:[]),...(input.authStore?['-c','cli_auth_credentials_store="ephemeral"']:[])];
 const fsPolicy=scopedFilesystem({readRoots:[input.work,...input.readRoots??[]],writeRoots:input.sandbox==='read-only'?(input.scratch?[input.scratch]:[]):[input.work],executables:[process.execPath,codexPath]});
 const shellEnv='{'+Object.entries({PATH:process.env.PATH??'/usr/bin:/bin',HOME:input.scratch??input.work,TMPDIR:input.scratch??input.work,LANG:'en_US.UTF-8'}).map(([key,value])=>JSON.stringify(key)+'='+JSON.stringify(value)).join(',')+'}';
 const policy=input.scoped?['-c','default_permissions="avenrail-role"','-c','permissions.avenrail-role.filesystem='+fsPolicy,'-c','shell_environment_policy.inherit="none"','-c','shell_environment_policy.set='+shellEnv,...(input.loopback?['--enable','network_proxy','-c','permissions.avenrail-role.network.enabled=true','-c','permissions.avenrail-role.network.allow_local_binding=true','-c','permissions.avenrail-role.network.domains={"localhost"="allow","127.0.0.1"="allow","::1"="allow"}']:['-c','permissions.avenrail-role.network.enabled=false'])]:['--sandbox',input.sandbox??'workspace-write'];
 const extra=['--skip-git-repo-check',...(input.schema?['--output-schema',input.schema]:[])];
 const argv=input.threadId?[...prefix,...policy,'--cd',input.work,'exec','resume','--json','--skip-git-repo-check',input.threadId,'-']:[...prefix,'exec',...policy,'--json','--cd',input.work,...extra,'-'];
 const facts:any={argv,executable:codexPath,work:input.work,start:new Date().toISOString(),threadId:input.threadId??null,node:process.version,status:'RUNNING',stopConfirmed:true,groupActive:false,authStore:input.authStore??'existing native configuration'};
 let owned:ReturnType<typeof monitorOwned>|undefined,out:Awaited<ReturnType<typeof fs.open>>|undefined,err:typeof out,timer:NodeJS.Timeout|undefined,fatalPoll:NodeJS.Timeout|undefined,fatalFailure:ReturnType<typeof classifyFailure>|undefined,error:unknown,aborted=false;
 const stop=()=>{aborted=true;if(owned)void owned.stop().catch(e=>{facts.cleanupError=String(e);});};
 try{
  await fs.mkdir(input.dir,{recursive:true});await fs.writeFile(path.join(input.dir,'input.md'),input.prompt);
  const version=spawnSync(codexPath,['--version'],{encoding:'utf8'});await fs.writeFile(path.join(input.dir,'version.log'),(version.stdout??'')+(version.stderr??''));facts.executorVersion=version.stdout?.trim()||'UNAVAILABLE';
  try{facts.configuredModel=(await fs.readFile(path.join(homedir(),'.codex/config.toml'),'utf8')).match(/^model\s*=\s*"([^"]+)"/m)?.[1]??'UNKNOWN';}catch{facts.configuredModel='UNKNOWN';}facts.modelObservation='Configured selection; not server-reported identity';
  await fs.writeFile(path.join(input.dir,'intent.json'),JSON.stringify(facts,null,2));
  if(input.signal.aborted||Date.now()>=input.deadline){aborted=true;return await finish();}
  out=await fs.open(path.join(input.dir,'stdout.jsonl'),'wx');err=await fs.open(path.join(input.dir,'stderr.log'),'wx');
  const child=spawn(codexPath,argv,{cwd:input.work,shell:false,detached:true,stdio:['pipe',out.fd,err.fd]});owned=monitorOwned(child);child.stdin!.on('error',e=>{facts.stdinError=String(e);});facts.pid=child.pid;facts.stopConfirmed=false;
  fatalPoll=setInterval(()=>{if(aborted)return;void fs.readFile(path.join(input.dir,'stderr.log'),'utf8').then(raw=>{if(!aborted&&!input.signal.aborted&&Date.now()<input.deadline&&/401 Unauthorized|Missing bearer|insufficient_quota|quota[^\n]*exceeded|usage limit[^\n]*reached/i.test(raw)){fatalFailure=classifyFailure(raw);stop();}}).catch(()=>{});},200);
  input.signal.addEventListener('abort',stop,{once:true});timer=setTimeout(stop,Math.max(1,input.deadline-Date.now()));if(input.signal.aborted)stop();
  // Monitoring exists before any post-spawn persistence can fail.
  await fs.writeFile(path.join(input.dir,'intent.json'),JSON.stringify(facts,null,2));
  child.stdin!.on('error',e=>{facts.stdinError=String(e);});child.stdin!.end(input.prompt);
  await Promise.race([owned.close,new Promise<void>(resolve=>{const poll=setInterval(()=>{if(aborted){clearInterval(poll);resolve();}},20);owned!.close.finally(()=>clearInterval(poll));})]);
 }catch(e){error=e;}finally{
  if(timer)clearTimeout(timer);if(fatalPoll)clearInterval(fatalPoll);input.signal.removeEventListener('abort',stop);
  if(owned){try{const evidence=await owned.stop();facts.stopConfirmed=evidence.confirmed;facts.groupActive=evidence.groupActive;facts.closeObserved=evidence.closed;facts.code=evidence.exit.code;facts.signal=evidence.exit.signal;facts.cleanupMs='cleanupMs'in evidence?evidence.cleanupMs:0;if(evidence.spawnError)error??=new Error(evidence.spawnError);}catch(e){facts.stopConfirmed=false;facts.groupActive=true;facts.cleanupError=String(e);}}
  for(const handle of [out,err])if(handle)await handle.close().catch(e=>{error??=e;});
 }
 return await finish();
 async function finish(){
  let raw='',stderr='';try{raw=await fs.readFile(path.join(input.dir,'stdout.jsonl'),'utf8');}catch{}try{stderr=await fs.readFile(path.join(input.dir,'stderr.log'),'utf8');}catch{}
  const parsed=parseEvents(raw);if(parsed.threadId)facts.threadId=parsed.threadId;facts.usage=parsed.usage??null;facts.malformed=parsed.malformed;facts.nativeDiagnostics=parsed.errors;facts.recoveredTransportDiagnostics=parsed.recoveredErrors;facts.end=new Date().toISOString();facts.error=error?String(error):undefined;
  facts.status=!facts.stopConfirmed?'STOP_UNCONFIRMED':fatalFailure?'BLOCKED':Date.now()>=input.deadline?'DEADLINE':input.signal.aborted?'CANCELLED':error?'ERROR':facts.code!==0||!parsed.complete||parsed.malformed?'BLOCKED':'GENERATED';
  if(facts.status==='BLOCKED'){facts.failure=fatalFailure??(parsed.malformed?{category:'PROTOCOL',necessaryCondition:'Inspect the preserved damaged/incomplete JSONL; no successful generation can be signed.'}:classifyFailure(JSON.stringify(parsed.errors)+'\n'+stderr+'\n'+(facts.error??'')));}
  try{await fs.writeFile(path.join(input.dir,'summary.json'),JSON.stringify(facts,null,2));}catch(e){facts.persistenceError=String(e);if(facts.status==='GENERATED')facts.status='ERROR';}
  return facts;
 }
}
