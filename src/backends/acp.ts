import {agent,client,PROTOCOL_VERSION,type AgentApp,type Stream,type StopReason} from '@agentclientprotocol/sdk';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {armDeadline} from '../runtime/deadline-timer.js';
import type {AgentBackend,BackendId,NativeRequest,NativeResult} from './types.js';

type Turn={cwd:string;prompt:string;signal:AbortSignal};
type TurnReceipt={protocolVersion:number;sessionId?:string;stopReason?:StopReason};

// This client also accepts an ACP transport stream. The caller owns the endpoint and its cleanup.
export async function promptAcp(endpoint:AgentApp|Stream,input:Turn,receipt:TurnReceipt){
    input.signal.throwIfAborted();
    const chunks:string[]=[];
    let updateError:Error|undefined;
    let outputBytes=0;
    let messageId:string|undefined;
    let prompting=false;
    const app=client({name:'avenrail'})
        .onRequest('session/request_permission',()=>{
            updateError=Error('ACP permission outside role policy');
            return {outcome:{outcome:'cancelled'}};
        })
        .onNotification('session/update',({params})=>{
            if(updateError)return;
            if(!prompting||params.sessionId!==receipt.sessionId){
                updateError=Error('Unexpected ACP session update');return;
            }
            if(params.update.sessionUpdate==='tool_call'){
                // Text preceding a tool invocation is progress, not the final reply.
                chunks.length=0;
                messageId=undefined;
            }
            if(params.update.sessionUpdate==='agent_message_chunk'){
                const nextId=params.update.messageId;
                if(nextId && messageId && nextId!==messageId)chunks.length=0;
                if(nextId)messageId=nextId;
                const content=params.update.content;
                if(content.type!=='text'){updateError=Error('Role requires text output');return;}
                outputBytes+=Buffer.byteLength(content.text);
                if(outputBytes>16*1024*1024){updateError=Error('ACP text output exceeds 16 MiB');return;}
                chunks.push(content.text);
            }
        });
    // The SDK exposes separate overloads for a local app and a transport stream.
    const connection='readable' in endpoint?app.connect(endpoint):app.connect(endpoint);
    const peer=connection.agent;
    const cancel=()=>{
        if(prompting&&receipt.sessionId)void peer.notify('session/cancel',{sessionId:receipt.sessionId}).catch(()=>{});
        setImmediate(()=>connection.close(Error('ACP call cancelled')));
    };
    input.signal.addEventListener('abort',cancel,{once:true});
    try{
        input.signal.throwIfAborted();
        const hello=await peer.request('initialize',{protocolVersion:PROTOCOL_VERSION,clientCapabilities:{}});
        if(hello.protocolVersion!==PROTOCOL_VERSION)throw Error('Unsupported ACP protocol version');
        const session=await peer.request('session/new',{cwd:input.cwd,mcpServers:[]});
        if(!session.sessionId)throw Error('Missing ACP session');
        if(updateError)throw updateError;
        receipt.sessionId=session.sessionId;
        input.signal.throwIfAborted();
        prompting=true;
        const response=await peer.request('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:input.prompt}]});
        receipt.stopReason=response.stopReason;
        if(updateError)throw updateError;
        if(response.stopReason!=='end_turn')throw Error('ACP turn stopped: '+response.stopReason);
        return chunks.join('');
    }finally{prompting=false;input.signal.removeEventListener('abort',cancel);connection.close();}
}

// Bindings are supplied by the trusted runtime. A stdio binding can return ndJsonStream
// here and join its supervised process in stop(). Protocol messages cannot supply stop proof.
export interface AcpRoleBinding {
    id:BackendId;
    open(request:NativeRequest):{
        endpoint:AgentApp|Stream;
        stop():Promise<NativeResult>;
    };
}

export function nativeRoleBinding(id:BackendId,executeNative:AgentBackend['execute']):AcpRoleBinding{
    return {id,open(request){
        const sessionId=randomUUID();
        const signal=request.signal;
        const cancel=new AbortController();
        const turnSignal=AbortSignal.any([signal,cancel.signal]);
        let phase:'initial'|'initialized'|'ready'|'running'='initial';
        let pending:Promise<NativeResult>|undefined;
        const endpoint=agent({name:'avenrail-'+id})
            .onRequest('initialize',()=>{
                if(phase!=='initial')throw Error('ACP already initialized');
                phase='initialized';
                return {protocolVersion:PROTOCOL_VERSION,agentCapabilities:{},authMethods:[]};
            })
            .onRequest('session/new',({params})=>{
                if(phase!=='initialized'||params.cwd!==request.work||params.mcpServers.length)throw Error('Unauthorized ACP session');
                phase='ready';return {sessionId};
            })
            .onNotification('session/cancel',({params})=>{if(params.sessionId===sessionId)cancel.abort();})
            .onRequest('session/prompt',async ({params,client:peer})=>{
                const block=params.prompt[0];
                if(phase!=='ready'||params.sessionId!==sessionId||params.prompt.length!==1||block?.type!=='text'||block.text!==request.prompt)
                    throw Error('Unexpected ACP role prompt');
                phase='running';turnSignal.throwIfAborted();
                pending=Promise.resolve().then(()=>executeNative({...request,prompt:block.text,signal:turnSignal}));
                const native=await pending;
                if(turnSignal.aborted||native.status==='CANCELLED')return {stopReason:'cancelled'};
                if(native.status!=='GENERATED'||!native.stopConfirmed||typeof native.outputMessage!=='string')
                    throw Error('Native role did not produce a confirmed result');
                await peer.notify('session/update',{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:native.outputMessage}}});
                return {stopReason:'end_turn'};
            });
        return {endpoint,stop:async()=>{
            cancel.abort();
            return pending??{work:request.work,status:'ERROR',stopConfirmed:true};
        }};
    }};
}

export function acpBackend(binding:AcpRoleBinding):AgentBackend {
    const {id}=binding;
    return {id,async execute(request){
        const cancel=new AbortController();
        const signal=AbortSignal.any([request.signal,cancel.signal]);
        const receipt:TurnReceipt={protocolVersion:PROTOCOL_VERSION};
        const clearDeadline=armDeadline(request.deadline,()=>cancel.abort());
        if(Date.now()>=request.deadline)cancel.abort();
        let output:string|undefined,error:unknown;
        let opening=false;
        let opened:ReturnType<AcpRoleBinding['open']>|undefined;
        try{
            signal.throwIfAborted();
            opening=true;
            opened=binding.open({...request,signal});
            output=await promptAcp(opened.endpoint,{cwd:request.work,prompt:request.prompt,signal},receipt);
        }
        catch(e){error=e;}
        finally{clearDeadline();cancel.abort();}
        // The protocol may disconnect while a writer is stopping. Always join the native operation.
        let native:NativeResult|undefined;
        try{native=await opened?.stop();}catch(e){error=e;}
        const confirmed=native?.stopConfirmed??!opening;
        const result:NativeResult={...native,backend:id,work:request.work,status:native?.status??'ERROR',stopConfirmed:confirmed,transport:'acp',acp:receipt};
        if(!confirmed)result.status='STOP_UNCONFIRMED';
        else if(request.signal.aborted)result.status='CANCELLED';
        else if(Date.now()>=request.deadline)result.status='DEADLINE';
        else if(native?.backend&&native.backend!==id){
            result.status='ERROR';result.error='ACP provider identity mismatch';delete result.failure;
        }else if(result.status==='GENERATED'&&(error||output===undefined||
            (native?.outputMessage!==undefined&&output!==native.outputMessage))){
            result.status='ERROR';
        }
        if(result.status==='GENERATED')result.outputMessage=output;
        else{
            delete result.outputMessage;
            if(error&&!result.error)result.error=String(error);
        }
        try{
            await fs.mkdir(request.dir,{recursive:true});
            await fs.writeFile(path.join(request.dir,'acp.json'),JSON.stringify({...receipt,backend:id,status:result.status,stopConfirmed:confirmed}),{flag:'wx',mode:0o600});
        }catch(e){result.persistenceError=String(e);if(result.status==='GENERATED'){result.status='ERROR';delete result.outputMessage;}}
        return result;
    }};
}
