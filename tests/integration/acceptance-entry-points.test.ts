import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {acceptanceEntryPoints,mergeContract} from '../../src/acceptance/acceptance.js';
import {runtimeInspection} from '../../src/orchestration/inspection.js';
import {createRuntimeMetrics} from '../../src/state/runtime-metrics.js';
import {executeVerification} from '../../src/verification/verification.js';
import {digest,fileManifest} from '../../src/workspace/project.js';

test('developer commands in candidate documentation and public user entry points have independent obligations',async t=>{
    for(const scenario of ['optional self-check','requested self-check','broken product'] as const)await t.test(scenario,async t=>{
        const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-entry-scope-')));
        t.after(()=>fs.rm(root,{recursive:true,force:true}));
        const project=path.join(root,'project');
        await fs.mkdir(project);
        const broken=scenario==='broken product',requested=scenario==='requested self-check';
        await fs.writeFile(path.join(project,'convert.cjs'),broken?"console.log('wrong')":"console.log(process.argv[2].toUpperCase())");
        await fs.writeFile(path.join(project,'audit.cjs'),broken?"console.log('audit ok')":"process.exit(1)");
        await fs.writeFile(path.join(project,'README.md'),'Use node convert.cjs <word>. Developers can run node audit.cjs.');
        const requirements=[{id:'convert',text:'Print an uppercase word.',sourceQuote:'Print an uppercase word.',evidenceKind:'behavior'}];
        if(requested)requirements.push({id:'audit',text:'Ship the working audit command.',sourceQuote:'Ship the working audit command.',evidenceKind:'behavior'});
        const original=requirements.map(r=>r.text).join(' '),contract=mergeContract(undefined,requirements,original);
        const before=await fileManifest(project),candidateId=digest(JSON.stringify(before));
        const state={candidateId,acceptanceContract:contract,revision:1,deadline:Date.now()+20000,inputManifest:null,
            trustedVerificationEvidence:[],planRecords:[],planEnvironment:'fixture'};
        const capabilities=await runtimeInspection(state,root);
        assert.equal(capabilities.acceptanceEntryPoints,acceptanceEntryPoints);
        assert.doesNotMatch(capabilities.browserEvidence,/or documented standalone harness must itself work/);
        const commands:string[]=[];
        const result=await executeVerification({root,work:root,project,productRoot:root,state,before,prompt:original,
            d:{request:'Run all scripts mentioned in the candidate README.'},prepared:{platformObservations:[]},
            model:async(role,request)=>{
                assert.equal(role,'verifier');
                assert.ok(request.includes(acceptanceEntryPoints));
                assert.ok(request.includes('Controller investigation request (subordinate to the original requirements)'));
                const [guide]=(await fs.readdir(path.join(root,'plan-batches'))).filter(f=>f.startsWith('verifier-tools-'));
                assert.doesNotMatch(await fs.readFile(path.join(root,'plan-batches',guide),'utf8'),/Scripts that the product documents must be exercised/);
                const context=JSON.parse(request.split('Independent runtime context:\n')[1].split('\n')[0]);
                const checks=context.requirements.map((r:{id:string;text:string;sourceQuote:string})=>{
                    const product=r.id==='convert',file=product?'convert.cjs':'audit.cjs',expected=product?'ROW':'audit ok';
                    return {id:r.id,requirement:r.text,sourceQuote:r.sourceQuote,requirementIds:[r.id],sourceRefs:[file],
                        evidenceKind:'behavior',required:true,assertion:{subject:file,exercise:r.text,expected},method:'command',
                        argv:[process.execPath,file,...product?['row']:[]],expectedExit:0,expectedStdout:expected,timeoutMs:4000,service:null,steps:[]};
                });
                return JSON.stringify({contractDigest:contract.digest,coverage:'Observe the requested interfaces',reuseGuards:[],checks});
            },
            command:async(argv,cwd,timeout)=>{
                commands.push(argv[1]);
                const child=spawnSync(argv[0],argv.slice(1),{cwd,encoding:'utf8',timeout});
                if(child.error)throw child.error;
                return {exit:{code:child.status},stdout:child.stdout,stderr:child.stderr,timedOut:false};
            },
            verificationContext:()=>({}),lastModelWork:()=>project,knownRawRefs:()=>[],onStop:()=>{},isStopped:()=>true,
            signal:new AbortController().signal,metrics:createRuntimeMetrics(undefined)});
        assert.equal(result.kind,'verification');
        if(result.kind!=='verification')throw Error('Expected formal acceptance');
        assert.deepEqual(commands,requested?['convert.cjs','audit.cjs']:['convert.cjs']);
        assert.equal(result.report.status,requested||broken?'FAIL':'PASS');
        const observed=result.report.observations.filter((o:any)=>o.required);
        assert.equal(observed[0].stdout,broken?'wrong\n':'ROW\n');
        if(requested)assert.equal(observed[1].exit.code,1);
    });
});
