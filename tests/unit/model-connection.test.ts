import assert from 'node:assert/strict';
import test from 'node:test';
import {Readable} from 'node:stream';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {modelConnection,modelLaunch,runConnection} from '../../src/backends/model-connection.js';
import {writeModelOutput} from '../../src/backends/model-output.js';
import {newRouter,parseRolePolicy,routeBinding,recordWriter} from '../../src/agents/role-router.js';

const connection={provider:'same-upstream',baseUrl:'https://gateway.example/v1',apiKeyEnv:'AVENRAIL_FIXTURE_API_KEY'};
test('custom connections validate references, freeze resume settings and resolve a rotated key per invocation',()=>{
    for(const baseUrl of ['http://public.example','https://user:pass@gateway.example','https://gateway.example/?token=a','https://gateway.example/#a'])
        assert.throws(()=>modelConnection({...connection,baseUrl}));
    assert.throws(()=>modelConnection({...connection,apiKey:'literal'}));
    assert.throws(()=>runConnection(connection,{connection:{...connection,provider:'other'}},undefined));
    assert.throws(()=>runConnection(connection,undefined,{}));
    assert.equal(runConnection(undefined,{connection},undefined),connection);
    try{
        assert.throws(()=>modelLaunch('codex',connection),/Missing model API key/);
        for(const key of ['fixture-one','fixture-two']){
            process.env[connection.apiKeyEnv]=key;
            const codex=modelLaunch('codex',connection),claude=modelLaunch('claude',connection);
            assert.equal(codex.env.AVENRAIL_MODEL_API_KEY,key);
            assert.ok(!codex.args.join(' ').includes(key));
            assert.equal(claude.env.ANTHROPIC_API_KEY,key);
            assert.equal(claude.env.ANTHROPIC_BASE_URL,connection.baseUrl);
            assert.equal(claude.env[connection.apiKeyEnv],undefined);
        }
    }finally{delete process.env[connection.apiKeyEnv];}
});
test('connections bind every role and changing agent names cannot bypass shared-provider review',()=>{
    const roles=Object.fromEntries(['controller','executor','reviewer','verifier','supervisor'].map(kind=>
        [kind,[{backend:kind==='executor'?'codex':'claude',connection:'gateway'}]]));
    const policy={version:1,maxSwitches:2,maxCalls:12,independentReview:true,independentRepairReview:true,roles,connections:{gateway:connection},
        allow:{codex:['source','task-evidence'],claude:['source','task-evidence','runtime-diagnostics']}};
    const router=newRouter(parseRolePolicy(policy));
    const writer=routeBinding(router,'executor');recordWriter(router,writer);
    assert.equal(writer.provider,connection.provider);
    assert.throws(()=>routeBinding(router,'coverage'),/independent/);
    assert.equal(routeBinding(router,'supervisor-diagnosis').connection,'gateway');
    assert.throws(()=>routeBinding(router,'supervisor-review',{repairWriter:'codex',repairProvider:writer.provider}),/independent/);
    assert.throws(()=>parseRolePolicy({...policy,connections:{}}),/Unknown model connection/);
});
test('native output redacts even a key split between writes and preserves unrelated bytes',async()=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'model-output-')),file=path.join(dir,'log');
    try{
        const handle=await fs.open(file,'wx');
        try{await writeModelOutput(Readable.from(['汉abc','defabcdef!','abc']),handle,'abcdef');}finally{await handle.close();}
        assert.equal(await fs.readFile(file,'utf8'),'汉[REDACTED][REDACTED]!abc');
    }finally{await fs.rm(dir,{recursive:true,force:true});}
});
