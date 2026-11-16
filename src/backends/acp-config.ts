import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {BackendId} from './types.js';
export type AcpConfig={provider:BackendId;argv:string[];readRoots:string[];network:'none'|'model';adapterVersion:string};
export async function loadAcpConfig(file:string,provider:BackendId){
 const raw=await fs.readFile(file,'utf8');if(raw.length>65536)throw Error('ACP config too large');
 const value=JSON.parse(raw);
 if(!value||Object.keys(value).some(k=>!['provider','argv','readRoots','network','adapterVersion'].includes(k))||value.provider!==provider||
 !Array.isArray(value.argv)||!value.argv.length||value.argv.some((s:unknown)=>typeof s!=='string'||s.includes('\0'))||!path.isAbsolute(value.argv[0])||
 !Array.isArray(value.readRoots)||value.readRoots.some((s:unknown)=>typeof s!=='string'||!path.isAbsolute(s))||
 !['none','model'].includes(value.network)||typeof value.adapterVersion!=='string'||!value.adapterVersion.trim())throw Error('Invalid ACP config: provider, absolute argv, readRoots, network and pinned adapterVersion required');
 const config=value as AcpConfig;
 const digest=createHash('sha256').update(JSON.stringify(config)).digest('hex');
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
