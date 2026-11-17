import {promises as fs,constants} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {BackendId} from './types.js';

export type AcpAuth={kind:'api-key-file';file:string};
export type AcpConfig={provider:BackendId;argv:string[];readRoots:string[];network:'none'|'model';adapterVersion:string;auth?:AcpAuth;permissionPolicy?:'deny'|'sandboxed-once'};

export async function readAcpApiKey(auth:AcpAuth,work?:string,controlRoot?:string):Promise<string> {
 const file=path.resolve(auth.file),actualFile=await fs.realpath(file);
 for(const root of [work,controlRoot]){
  if(!root)continue;
  const actualRoot=await fs.realpath(root).catch(()=>path.resolve(root));
  const relative=path.relative(actualRoot,actualFile);
  if(!relative||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative))
   throw Error('ACP auth file must be outside the task workspace and control directory');
 }
 // O_NOFOLLOW plus descriptor-based checks avoid symlink swaps between stat and read.
 const handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size<1||stat.size>8192||
     (stat.mode&0o077)!==0||
     typeof process.getuid==='function'&&stat.uid!==process.getuid())
   throw Error('ACP auth file must be a private (0600), owner-controlled regular file of at most 8 KiB');
  const key=(await handle.readFile('utf8')).trim();
  if(!key||key.length>8192||!/^[\x21-\x7e]+$/.test(key))
   throw Error('Invalid ACP API key file contents');
  return key;
 }finally{await handle.close();}
}
export async function loadAcpConfig(file:string,provider:BackendId){
 const raw=await fs.readFile(file,'utf8');if(raw.length>65536)throw Error('ACP config too large');
 const value=JSON.parse(raw);
 const auth=value?.auth;
 if(!value||Array.isArray(value)||Object.keys(value).some(k=>!['provider','argv','readRoots','network','adapterVersion','auth','permissionPolicy'].includes(k))||value.provider!==provider||
 !Array.isArray(value.argv)||!value.argv.length||value.argv.some((s:unknown)=>typeof s!=='string'||s.includes('\0'))||!path.isAbsolute(value.argv[0])||
 !Array.isArray(value.readRoots)||value.readRoots.some((s:unknown)=>typeof s!=='string'||!path.isAbsolute(s))||
 !['none','model'].includes(value.network)||typeof value.adapterVersion!=='string'||!value.adapterVersion.trim()||
 (value.permissionPolicy!==undefined&&!['deny','sandboxed-once'].includes(value.permissionPolicy))||
 (auth!==undefined&&(!auth||Array.isArray(auth)||Object.keys(auth).some(k=>!['kind','file'].includes(k))||
 auth.kind!=='api-key-file'||typeof auth.file!=='string'||!path.isAbsolute(auth.file)||value.network!=='model')))
 throw Error('Invalid ACP config: provider, absolute argv/readRoots, network, adapterVersion and optional model-network auth file required');
 const config=value as AcpConfig;
 // Secret contents never enter checkpoints; a key rotation changes transport identity.
 const authFingerprint=config.auth?createHash('sha256').update(await readAcpApiKey(config.auth)).digest('hex'):null;
 const digest=createHash('sha256').update(JSON.stringify({config,authFingerprint})).digest('hex');
 return {config,identity:'acp-v1:'+digest};
}
export function selectTransportState(state:any,identity:string,resuming:boolean,invalidate:()=>void){
 const previous=state.executorTransportIdentity??'native';
 if(resuming&&previous!==identity){
  if(state.stopConfirmed!==true)throw Error('Cannot switch transport before writer stop is confirmed');
  state.transportChanges??=[];state.transportChanges.push({at:Date.now(),from:previous,to:identity});
  delete state.executorSession;delete state.executorThread;invalidate();
 }
 state.executorTransportIdentity=identity;
}
export function usesAcp(role:string,transport:string){return role==='executor'&&transport==='acp';}
