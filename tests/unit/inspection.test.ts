import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {inspectionRepeated,runtimeInspection} from '../../src/orchestration/inspection.js';
import {decisionOutputSchema} from '../../src/orchestration/decision-schema.js';
import {validateDecision} from '../../src/orchestration/next.js';

test('a repeated project inspection changes the next decision; new file evidence remains actionable',()=>{
    const result={files:{app:'hash'},contents:{app:'observed'},runtime:{downloads:'offline'}};
    const inspect=(request:string)=>({decision:{kind:'inspect',request},result});
    const state={history:[inspect('look for the dependency cache'),inspect('locate the browser executable')],checkpointManifest:result.files};
    const canInspect=!inspectionRepeated(state);
    assert.equal(canInspect,false);
    const schema=decisionOutputSchema({original:'Deliver an offline app.',revision:4,candidateId:'candidate',verificationId:'',
        canFinalize:false,canInspect,previousQuotes:[],reusableIds:[]});
    const choices=schema.properties.action.anyOf.flatMap((v:any)=>v.properties.kind.enum);
    assert.ok(!choices.includes('inspect')&&choices.includes('delegate')&&choices.includes('ask'));
    assert.throws(()=>validateDecision({kind:'inspect'},4,canInspect),/identical observations/);
    assert.equal(inspectionRepeated({...state,checkpointManifest:{app:'changed'}}),false);
    assert.equal(inspectionRepeated({...state,history:[inspect('a'),{...inspect('b'),result:{...result,contents:{}}}]}),false);
    assert.equal(inspectionRepeated({...state,history:[inspect('a'),{...inspect('b'),result:{...result,runtime:{downloads:'registries enabled'}}}]}),false);
});

test('offline cache evidence is bound to the failing plan, including runs recorded by older CLIs',async t=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-inspection-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const dir=path.join(root,'verifications','2-100');
    const stderrFile=path.join(dir,'dependency-logs','a0b1','stderr.log');
    await fs.mkdir(path.dirname(stderrFile),{recursive:true});
    await fs.writeFile(stderrFile,'npm error code ENOTCACHED\n');
    await fs.writeFile(path.join(dir,'plan.json'),JSON.stringify({candidateId:'candidate',contractDigest:'contract'}));
    const error='Error: npm-ci failed (offline): npm stopped\nnpm error code ENOTCACHED\n Evidence: '+stderrFile;
    const result={status:'ERROR',error};
    const decision={kind:'verify',candidateId:'candidate'};
    const history=[{revision:2,decision,result}];
    const state={candidateId:'candidate',acceptanceContract:{digest:'contract'},history};
    for(const evidence of [result,{status:'ERROR',error:'native failure',dependencyFailure:{code:'ENOTCACHED',command:'npm-ci',stderrFile}}]){
        const view=await runtimeInspection({...state,history:[{revision:2,decision,result:evidence}]},root);
        assert.ok('preparation' in view&&view.preparation);
        assert.equal(view.preparation.stderrRef,stderrFile);assert.equal(view.preparation.phase,'before-checks');
        assert.equal(view.preparation.nativeChromium.launchTested,false);
    }
    for(const overrides of [{candidateId:'other'},{acceptanceContract:{digest:'other'}},{installDependencies:true},
        {history:[{revision:8,decision,result}]},{history:[{revision:2,decision,result:{...result,error:error.replace('ENOTCACHED','EACCES')}}]}])
        assert.ok(!('preparation' in await runtimeInspection({...state,...overrides},root)));
});
