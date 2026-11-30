import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {agent,ndJsonStream,type Stream} from '@agentclientprotocol/sdk';
import {acpBackend,nativeRoleBinding,promptAcp} from '../../src/backends/acp.js';
import type {NativeRequest} from '../../src/backends/types.js';

const req=(dir:string):NativeRequest=>({work:dir,dir,prompt:'Read the candidate',threadId:'provider-thread',deadline:Date.now()+5000,signal:new AbortController().signal,sandbox:'read-only',scoped:true});
test('both native role bindings use ACP while preserving their own continuation, schema, permissions and usage',async t=>{
    for(const backend of ['codex','claude'] as const){
        const dir=await fs.mkdtemp(path.join(os.tmpdir(),'role-acp-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
        const request={...req(dir),schema:path.join(dir,'schema.json'),model:'fixture'};
        const adapter=acpBackend(nativeRoleBinding(backend,async received=>{
            assert.deepEqual({...received,signal:request.signal},request);
            return {backend,work:dir,status:'GENERATED',stopConfirmed:true,threadId:'native-next',usage:{input_tokens:7},outputMessage:'{"ok":true}'};
        }));
        const result=await adapter.execute(request);
        assert.equal(result.status,'GENERATED',result.error);assert.equal(result.outputMessage,'{"ok":true}');
        assert.equal(result.threadId,'native-next');assert.ok(result.usage && typeof result.usage==='object' && 'input_tokens' in result.usage);assert.equal(result.usage.input_tokens,7);
        const receipt=JSON.parse(await fs.readFile(path.join(dir,'acp.json'),'utf8'));
        assert.equal(receipt.protocolVersion,1);assert.equal(receipt.stopReason,'end_turn');
        assert.notEqual(receipt.sessionId,result.threadId);assert.equal(receipt.backend,backend);
        assert.equal(receipt.stopConfirmed,true);assert.ok(!JSON.stringify(receipt).includes(request.prompt));
    }
});

test('interoperates with an independent NDJSON agent and rejects mismatched session or truncated turns',async()=>{
    for(const mode of ['ok','wrong-session','limit','permission']){
        const outbound=new TransformStream<Uint8Array,Uint8Array>(),inbound=new TransformStream<Uint8Array,Uint8Array>();
        const server=agent().onRequest('initialize',()=>({protocolVersion:1,agentCapabilities:{}}))
            .onRequest('session/new',()=>({sessionId:'agent-session'}))
            .onRequest('session/prompt',async({params,client})=>{
                if(mode==='permission'){
                    const reply=await client.request('session/request_permission',{sessionId:params.sessionId,options:[],toolCall:{toolCallId:'fixture'}});
                    assert.equal(reply.outcome.outcome,'cancelled');
                }
                await client.notify('session/update',{sessionId:params.sessionId,
                    update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Reading evidence'}}});
                await client.notify('session/update',{sessionId:params.sessionId,
                    update:{sessionUpdate:'tool_call',toolCallId:'read',title:'Read evidence'}});
                for(const text of ['答','案'])await client.notify('session/update',{sessionId:mode==='wrong-session'?'unrelated':params.sessionId,
                    update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}});
                return {stopReason:mode==='limit'?'max_tokens':'end_turn'};
            }).connect(ndJsonStream(inbound.writable,outbound.readable));
        const stream:Stream=ndJsonStream(outbound.writable,inbound.readable);
        try{
            const turn=promptAcp(stream,{cwd:os.tmpdir(),prompt:'fixture',signal:AbortSignal.timeout(3000)},{protocolVersion:1});
            if(mode==='ok')assert.equal(await turn,'答案');else await assert.rejects(turn);
        }finally{server.close();}
    }
});

test('cancellation joins the actual writer and retains unconfirmed process status',async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'role-acp-stop-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const abort=new AbortController();let joined=false;
    const adapter=acpBackend(nativeRoleBinding('codex',async input=>{
        setImmediate(()=>abort.abort());
        await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>setTimeout(resolve,25),{once:true}));
        joined=true;return {work:dir,status:'CANCELLED',stopConfirmed:false};
    }));
    const result=await adapter.execute({...req(dir),signal:abort.signal});
    assert.equal(joined,true);assert.equal(result.status,'STOP_UNCONFIRMED');assert.equal(result.stopConfirmed,false);
});
