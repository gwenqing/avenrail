import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {observedPlanningIds} from '../../src/orchestration/decision-context.js';
import assert from 'node:assert/strict';
import {decisionOutputSchema,unwrapDecisionOutput} from '../../src/orchestration/decision-schema.js';
import {validateDecision} from '../../src/orchestration/next.js';
import {checkLiveAdvice,currentVerificationDirective,liveHandoff,liveSchema,supervisorObservationDecision} from '../../src/orchestration/supervisor-live.js';
import {scheduleFollowUp} from '../../src/orchestration/follow-up.js';

const registered=['document','open'];
const page={kind:'offline-page' as const,path:'start.htm',selectors:['h1']};
const hold={action:'replan',owner:'controller',target:'7-verifier',guidance:'Planning stopped before opening the candidate.',
    nextAction:'Read the opening page and title.',expectedObservation:'The heading and page title are visible.',
    ifContradicted:'Inspect the sealed entry file.',evidenceRefs:['receipt.json']};
const action={kind:'observe',request:'Read the opening page',candidateId:'c',verificationId:'',onSuccess:'return',reuseVerificationId:'',
    observation:page,verificationRequirementIds:[...registered].reverse()};
const meta={basedOnRevision:5,reason:'Get the first browser fact',expectedObservation:'Entry title',session:'fresh',taskView:null,evidenceRefs:[]};
const input={original:'Open the document.',revision:5,candidateId:'c',verificationId:'',canFinalize:false,previousQuotes:[],reusableIds:[],registeredIds:registered};
function strictObjects(value:any){
    if(!value||typeof value!=='object')return;
    if(value.type==='object'){
        assert.equal(value.additionalProperties,false);
        assert.deepEqual([...value.required].sort(),Object.keys(value.properties).sort());
    }
    Object.values(value).forEach(strictObjects);
}

test('observe has its own strict action and accepts one or every registered ID without certifying a verification',()=>{
    const choose=(b:typeof input)=>decisionOutputSchema(b).properties.action.anyOf.find((v:any)=>v.properties.kind.enum.includes('observe'));
    const variant=choose(input);
    assert.ok(variant);strictObjects(variant);
    assert.deepEqual(variant.properties.verificationRequirementIds.items.enum,registered);
    assert.deepEqual(variant.properties.onSuccess.enum,['return']);
    assert.equal(choose({...input,candidateId:''}),undefined);
    assert.equal(choose({...input,registeredIds:[]}),undefined);
    const parse=(a:object)=>validateDecision(JSON.parse(unwrapDecisionOutput(JSON.stringify({...meta,action:a}))),5,true,undefined,registered,undefined,'c');
    const d=parse(action);assert.equal(d.kind,'observe');
    assert.deepEqual(d.observation,page);assert.deepEqual(d.verificationRequirementIds,registered);
    assert.equal(scheduleFollowUp({status:'RUNNING',stopConfirmed:true,deadline:null,candidateId:'c',acceptanceContract:{digest:'k'},revision:6,verificationId:''},d,{purpose:'OBSERVATION'},5),null);
    const file=parse({...action,observation:{kind:'file',path:'manual.txt'},verificationRequirementIds:['document']});
    assert.equal(file.kind,'observe');assert.deepEqual(file.verificationRequirementIds,['document']);
    for(const invalid of [{candidateId:'older'},{verificationId:'formal'},{verificationRequirementIds:[]},
        {verificationRequirementIds:['unknown']},{verificationRequirementIds:['open','open']},{onSuccess:'finalize'},
        {reuseVerificationId:'old'},{observation:{kind:'command',path:'manual.txt'}},{observation:{kind:'file',path:'../other'}}])
        assert.throws(()=>parse({...action,...invalid}));
    assert.throws(()=>parse({...action,kind:'verify'}));
    assert.throws(()=>validateDecision({...meta,...action,taskView:{requirements:[]}},5,true,undefined,registered,undefined,'c'));
});

test('an authorized observe consumes the original Supervisor receipt across a held revision exactly once',async()=>{
    const targets=[...registered,'7-verifier'];
    const wire={...hold,target:{target:'7-verifier',observation:page,verificationRequirementIds:registered}};
    const advice=checkLiveAdvice(wire,targets,registered,true);
    assert.deepEqual(checkLiveAdvice(advice,targets,registered,true),advice);
    assert.throws(()=>checkLiveAdvice(wire,targets,registered,false));
    assert.throws(()=>checkLiveAdvice({...wire,action:'continue'},targets,registered,true));
    assert.throws(()=>checkLiveAdvice({...wire,owner:'executor'},targets,registered,true));
    assert.throws(()=>checkLiveAdvice({...wire,observation:page},targets,registered,true));
    assert.throws(()=>checkLiveAdvice({...hold,target:{target:'7-verifier',verificationRequirementIds:registered}},targets,registered,true));
    const variants:any=(liveSchema(targets,registered,true).properties.target as any).anyOf;
    assert.ok(variants.find((v:any)=>v.properties?.observation));variants.forEach(strictObjects);
    assert.ok((liveSchema(targets,['document'],true).properties.target as any).anyOf.some((v:any)=>v.properties?.observation));
    assert.equal(checkLiveAdvice(hold,targets,registered).observation,undefined);
    const request={id:'q',stage:'role-recovery',revision:5,runId:'r',candidateId:'c',contractDigest:'k',environment:'e',verificationId:''};
    const receipt={request,ref:'supervisor/advice.json',advice};
    const s:any={id:'r',status:'RUNNING',stopConfirmed:true,candidateId:'c',revision:5,planEnvironment:'e',verificationId:'',
        acceptanceContract:{digest:'k',requirements:registered.map(id=>({id}))},history:[],liveReviews:[{result:receipt}]};
    assert.equal(currentVerificationDirective(s),undefined);
    const decision=supervisorObservationDecision(s);
    assert.ok(decision);
    assert.equal(decision.origin,'supervisor-authorized-observation');
    assert.deepEqual(decision.observation,page);assert.deepEqual(decision.verificationRequirementIds,registered);
    assert.equal(decision.authorization?.supervisorRef,receipt.ref);assert.equal(decision.verificationId,'');
    const handoff=liveHandoff('/unused');
    assert.equal(await handoff({...s,pendingDecision:decision},'action:observe',undefined,new AbortController().signal,Infinity,async()=>{}),'');
    await assert.rejects(handoff({...s,pendingDecision:{...decision,authorization:{supervisorRef:'different'}}},'action:observe',undefined,new AbortController().signal,Infinity,async()=>{}),/Stale/);
    for(const change of [{candidateId:'other'},{revision:7},{planEnvironment:'other'},{verificationId:'other'},
        {stopConfirmed:false},{status:'STOPPED'},{acceptanceContract:{...s.acceptanceContract,digest:'new'}},
        {history:[{revision:5,decision:{...decision},result:{purpose:'OBSERVATION'}}]}])
        assert.equal(supervisorObservationDecision({...s,...change}),undefined);
    assert.equal(supervisorObservationDecision({...s,revision:6,history:[]}),undefined);
    assert.deepEqual(supervisorObservationDecision({...s,revision:6,history:[{revision:5,result:{error:'Error: held. Evidence: '+receipt.ref}}]})?.observation,page);
    assert.equal(supervisorObservationDecision({...s,liveReviews:[...s.liveReviews,{result:{...receipt,advice:{...hold,action:'continue'}}}]}),undefined);
});

test('only a new published successful read changes the planning timeout key',async t=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-planning-observations-')));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const state={root,candidateId:'c',acceptanceContract:{digest:'d'},planEnvironment:'e',history:[] as {result:any}[]};
    async function publish(file:string,status='OBSERVED',requirementIds=['first'],alter?:object){
        const observationId='observation-'+'a'.repeat(64)+'-'+randomUUID();
        const dir=path.join(root,'observations',observationId),rawRef=path.join(dir,'report.json');
        const report={purpose:'OBSERVATION',state:status,observationId,candidateId:'c',contractDigest:'d',environment:'e',
            spec:{kind:'file',path:file},requirementIds,rawRef};
        await fs.mkdir(dir,{recursive:true});await fs.writeFile(rawRef,JSON.stringify({...report,...alter}));
        state.history.push({result:report});
        return observationId;
    }
    assert.deepEqual(await observedPlanningIds(state),[]);
    const first=await publish('first.txt');
    await publish('first.txt','OBSERVED',['second']);
    for(let i=0;i<5;i++)await publish(i+'.txt','UNAVAILABLE');
    await publish('stale.txt','OBSERVED',['first'],{environment:'former'});
    const missing=await publish('missing.txt');
    await fs.unlink(path.join(root,'observations',missing,'report.json'));
    assert.deepEqual(await observedPlanningIds(state),[first]);
    const second=await publish('second.txt');
    assert.deepEqual(await observedPlanningIds(state),[first,second]);
});
