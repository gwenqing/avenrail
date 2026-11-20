import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {copySnapshot} from '../workspace/project.js';
import {atomic} from '../orchestration/run.js';
import {reserveOfflineContainer} from '../runtime/process-scope.js';
import {candidateFile} from './browser-actions.js';
import type {RunnerContext} from '../runtime/command-runner.js';

const exec=promisify(execFile);
const mountRoot='/artifact';
export function offlineURL(entry:string,relative:string) {
 const url=new URL(relative||entry,entry);
 const file=url.protocol==='file:' && !url.host ? fileURLToPath(url) : '';
 if(!file.startsWith(mountRoot+'/') || path.posix.normalize(file)!==file)throw Error('Offline navigation outside the candidate: '+relative);
 return url.href;
}

export async function offlineBrowser(context:RunnerContext,project:string,file:string,timeoutMs:number) {
 const source=await fs.realpath(project);
 const entry=pathToFileURL(path.join(mountRoot,path.relative(source,await candidateFile(source,file)))).href;
 const endpoint=process.env.DOCKER_HOST || (await exec('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{timeout:10000})).stdout.trim();
 if(!endpoint.startsWith('unix:///'))throw Error('Offline verification requires a local Docker engine');
 const dockerEnv={PATH:process.env.PATH,DOCKER_HOST:endpoint};
 const docker=(args:string[])=>exec('docker',args,{env:dockerEnv,timeout:15000});
 // Pin the local image by content ID before any candidate document is opened.
 const image=(await docker(['image','inspect','avenrail-offline-browser:1','--format','{{.Id}}'])).stdout.trim();
 if(!/^sha256:[a-f0-9]{64}$/.test(image))throw Error('Offline browser image not installed');
 const name='avenrail-offline-'+randomUUID();
 const stage=await fs.mkdtemp(path.join(context.work,'offline-'));
 const artifact=path.join(stage,'candidate');
 try{
  await copySnapshot(source,artifact);
  await candidateFile(artifact,file);
  await fs.chmod(artifact,0o755);
  for(const item of await fs.readdir(artifact,{recursive:true,withFileTypes:true})){
   if(!item.isDirectory()&&!item.isFile())throw Error('Offline snapshot contains a special file');
   await fs.chmod(path.join(item.parentPath,item.name),item.isDirectory()?0o755:0o444);
  }
 }catch(error){await fs.rm(stage,{recursive:true,force:true});throw error;}
 const journal=reserveOfflineContainer(name,endpoint);
 const launcher=fileURLToPath(new URL('../../src/runtime/offline-browser-launch.sh',import.meta.url));
 const env={DOCKER_HOST:endpoint,AVENRAIL_OFFLINE_NAME:name,AVENRAIL_OFFLINE_IMAGE:image,
  AVENRAIL_OFFLINE_SECCOMP:fileURLToPath(new URL('../../src/runtime/playwright-seccomp.json',import.meta.url)),
  AVENRAIL_OFFLINE_SECONDS:String(Math.max(1,Math.ceil(Math.min(timeoutMs,context.deadline()-Date.now())/1000))),
  AVENRAIL_OFFLINE_MOUNT:'type=bind,"source='+artifact.replaceAll('"','""')+'",target='+mountRoot+',readonly'};
 const cleanup=async()=>{
  const ids=async()=>(await docker(['ps','-aq','--no-trunc','--filter','label=avenrail.offline='+name])).stdout.trim().split(/\s+/).filter(Boolean);
  try{for(const id of await ids())await docker(['rm','-f',id]);if((await ids()).length)throw Error('container still exists');}
  catch(error){context.onStop(false);throw Error('STOP_UNCONFIRMED: offline browser '+name+': '+error);}
  if(journal){const record=JSON.parse(await fs.readFile(journal,'utf8'));await atomic(journal,{...record,status:'STOPPED',stopConfirmed:true});}
  await fs.rm(stage,{recursive:true,force:true});
 };
 const isolation=async()=>{
  const {HostConfig,Mounts,Config}=JSON.parse((await docker(['inspect',name])).stdout)[0];
  const binds=Mounts.filter((m:any)=>m.Type!=='tmpfs');
  if(HostConfig.NetworkMode!=='none'||!HostConfig.ReadonlyRootfs||HostConfig.Privileged||Config.User!=='1000:1000'||
     binds.length!==1||binds[0].Type!=='bind'||binds[0].Destination!==mountRoot||binds[0].RW||
     !HostConfig.SecurityOpt?.includes('no-new-privileges'))throw Error('Offline browser isolation did not match its launch contract');
  return {network:HostConfig.NetworkMode,readOnlyRoot:true,artifactReadOnly:true,user:Config.User,container:name,image};
 };
 return {entry,name,image,launcher,env,cleanup,isolation};
}
