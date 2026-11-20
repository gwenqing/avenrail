// Run explicitly. Both real CLIs talk to a local API stub using a disposable test key.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {getBackend} from '../../src/backends/backend.js';

if(!process.argv.includes('--local-api'))throw Error('Pass --local-api to exercise native CLIs');
const root=await fs.mkdtemp(path.resolve('.local/model-api-'));
const key='test-'+randomUUID(),apiKeyEnv='AVENRAIL_TEST_MODEL_KEY';
process.env[apiKeyEnv]=key;
process.env.CODEX_HOME=path.join(root,'codex-home');
process.env.CLAUDE_CONFIG_DIR=path.join(root,'claude-home');
process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1';
for(const dir of [process.env.CODEX_HOME,process.env.CLAUDE_CONFIG_DIR])await fs.mkdir(dir);
const observed=new Set<string>();
const server=http.createServer((req,res)=>{
    if(req.url?.includes('/responses')&&req.headers.authorization==='Bearer '+key)observed.add('codex');
    if(req.url?.includes('/messages')&&req.headers['x-api-key']===key)observed.add('claude');
    const send=(type:string,data:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
    if(req.url?.includes('/responses')&&req.headers.authorization==='Bearer '+key){
        res.writeHead(200,{'content-type':'text/event-stream'});
        const item={id:'msg_1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'LOCAL_OK',annotations:[]}]};
        send('response.created',{response:{id:'resp_1',status:'in_progress'}});
        send('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});
        send('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:'LOCAL_OK'});
        send('response.output_item.done',{output_index:0,item});
        send('response.completed',{response:{id:'resp_1',status:'completed',output:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}});
    }else if(req.url?.includes('count_tokens')){
        res.writeHead(200,{'content-type':'application/json'});res.write('{"input_tokens":2}');
    }else if(req.url?.includes('/messages')&&req.headers['x-api-key']===key){
        res.writeHead(200,{'content-type':'text/event-stream'});
        send('message_start',{message:{id:'msg_1',type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:2,output_tokens:0}}});
        send('content_block_start',{index:0,content_block:{type:'text',text:''}});
        send('content_block_delta',{index:0,delta:{type:'text_delta',text:'LOCAL_OK'}});
        send('content_block_stop',{index:0});
        send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:1}});
        send('message_stop',{});
    }else res.writeHead(404);
    res.end();
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
    const {port}=server.address() as {port:number};
    for(const backend of ['codex','claude'] as const){
        const dir=path.join(root,backend),work=path.join(dir,'work');
        await fs.mkdir(work,{recursive:true});
        const result=await getBackend(backend).execute({dir,work,scratch:work,model:backend==='codex'?'gpt-5':'sonnet',
            connection:{provider:'local-test',apiKeyEnv,baseUrl:'http://127.0.0.1:'+port+(backend==='codex'?'/v1':'')},
            signal:new AbortController().signal,deadline:Date.now()+45000,scoped:true,sandbox:'read-only',prompt:'Reply OK'});
        console.log(JSON.stringify({backend,authenticatedRequest:observed.has(backend),status:result.status,stopConfirmed:result.stopConfirmed,dir}));
        assert.ok(observed.has(backend),'Local API did not receive the configured key');
        assert.equal(result.stopConfirmed,true);assert.equal(result.status,'GENERATED');assert.equal(result.outputMessage,'LOCAL_OK');
        assert.ok(!JSON.stringify(result).includes(key));
        for(const file of await fs.readdir(dir,{recursive:true})){
            const full=path.join(dir,file);
            if((await fs.lstat(full)).isFile())assert.ok(!(await fs.readFile(full)).includes(key),'Secret in '+file);
        }
    }
}finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
