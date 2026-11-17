import {StringDecoder} from 'node:string_decoder';
/** Bounded ACP v1 JSON-RPC peer. No filesystem/terminal capabilities, permissions fail closed. */
export class AcpPeer {
 private decoder=new StringDecoder('utf8');private buffer='';private bytes=0;private next=1;
 private pending=new Map<number,{method:string;resolve:(v:any)=>void;reject:(e:Error)=>void}>();
 private failure?:Error;private session?:string;private phase='setup';
 output='';events:any[]=[];permissionDenied=false;approvedPermissions=0;
 private write:(line:string)=>void;private maxBytes:number;private onUpdate?:(update:any)=>void;private sandboxedOnce:boolean;
 constructor(write:(line:string)=>void,maxBytes=16*1024*1024,onUpdate?:(update:any)=>void,sandboxedOnce=false){this.write=write;this.maxBytes=maxBytes;this.onUpdate=onUpdate;this.sandboxedOnce=sandboxedOnce;}
 request(method:string,params:any):Promise<any>{
  if(this.failure)return Promise.reject(this.failure);
  if(method==='session/prompt'){if(params.sessionId!==this.session)return Promise.reject(Error('ACP prompt session mismatch'));this.phase='prompt';}
  const id=this.next++;return new Promise((resolve,reject)=>{this.pending.set(id,{method,resolve,reject});try{this.send({jsonrpc:'2.0',id,method,params});}catch(e){this.fail(e);}});
 }
 notify(method:string,params:any){this.send({jsonrpc:'2.0',method,params});}
 private send(value:any){this.write(JSON.stringify(value)+'\n');}
 setSession(id:string){if(typeof id!=='string'||!id||id.length>4096)throw Error('Invalid ACP session');this.session=id;this.phase='ready';}
 receive(chunk:Buffer){
  if(this.failure)return;this.bytes+=chunk.length;if(this.bytes>this.maxBytes)throw this.fail(Error('ACP output limit exceeded'));
  this.buffer+=this.decoder.write(chunk);if(this.buffer.length>1024*1024)throw this.fail(Error('ACP line limit exceeded'));
  for(;;){const i=this.buffer.indexOf('\n');if(i<0)break;const line=this.buffer.slice(0,i);this.buffer=this.buffer.slice(i+1);if(!line.trim())continue;
   try{this.message(JSON.parse(line));}catch(e){throw this.fail(e);}
  }
 }
 private message(m:any){
  if(!m||m.jsonrpc!=='2.0'||Array.isArray(m))throw Error('Invalid ACP message');
  if(typeof m.method==='string'){
   // Claude advertises this optional status notification without negotiation.
   // It conveys no authorization to this client and never completes a request.
   if(['_auth/status_update','auth/status_update'].includes(m.method)&&m.id===undefined)return;
   if(m.method==='session/update'&&m.id===undefined){
    if(!['ready','prompt'].includes(this.phase)||m.params?.sessionId!==this.session)throw Error('Unexpected ACP session update');
    const u=m.params.update;if(!u||typeof u.sessionUpdate!=='string')throw Error('Invalid ACP update');
    if(u.sessionUpdate==='agent_message_chunk'){
     if(this.phase!=='prompt')throw Error('ACP output before prompt');
     if(u.content?.type!=='text'||typeof u.content.text!=='string')throw Error('Unsupported ACP output content');
     this.output+=u.content.text;
    }
    this.onUpdate?.(u);this.events.push(u);return;
   }
   if(m.id!==undefined){
    if(typeof m.id!=='number'&&typeof m.id!=='string')throw Error('Invalid ACP request ID');
    if(m.method==='session/request_permission'){
     if(this.phase!=='prompt'||m.params?.sessionId!==this.session)throw Error('Unexpected ACP permission request');
     // An explicit operator policy can approve a single tool operation only.
     // OS sandboxing still enforces the actual file/network boundary.
     const options=m.params?.options;
     const allowed=this.sandboxedOnce&&this.approvedPermissions<64&&typeof m.params?.toolCall?.toolCallId==='string'&&Array.isArray(options)?
      options.find((o:any)=>o?.kind==='allow_once'&&typeof o.optionId==='string'&&o.optionId.length>0&&o.optionId.length<=128):undefined;
     if(allowed){this.approvedPermissions++;this.send({jsonrpc:'2.0',id:m.id,result:{outcome:{outcome:'selected',optionId:allowed.optionId}}});return;}
     this.permissionDenied=true;this.send({jsonrpc:'2.0',id:m.id,result:{outcome:{outcome:'cancelled'}}});return;
    }
    this.send({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Client capability not available'}});
    throw Error('ACP requested an undeclared client capability: '+m.method);
   }
   throw Error('Unknown ACP notification: '+m.method);
  }
  if(typeof m.id!=='number'||!this.pending.has(m.id)||(('result'in m)===('error'in m)))throw Error('Unexpected ACP response');
  const p=this.pending.get(m.id)!;this.pending.delete(m.id);
  if('error'in m){p.reject(Error('ACP request failed: '+JSON.stringify(m.error)));return;}
  if(p.method==='session/new')try{this.setSession(m.result?.sessionId);}catch(error){p.reject(error as Error);throw error;}
  p.resolve(m.result);
 }
 fail(error:unknown){const e=error instanceof Error?error:Error(String(error));this.failure??=e;for(const p of this.pending.values())p.reject(this.failure);this.pending.clear();return this.failure;}
 close(){if(this.buffer.trim()||this.decoder.end())this.fail(Error('Truncated ACP stream'));else if(this.pending.size)this.fail(Error('ACP exited with requests pending'));}
 get error(){return this.failure;}
}
