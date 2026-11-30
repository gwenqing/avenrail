import test from 'node:test';
import assert from 'node:assert/strict';
import {browserProgress,browserRetryReceipt,reviewedBrowserCheck} from '../../src/verification/browser-retry.js';
import {pendingSupervisorOrder,supervisorVerificationDecision} from '../../src/orchestration/supervisor-live.js';

const press={action:'keyDown',selector:'body',value:'Enter',expected:''};
const release={...press,action:'keyUp'};
const tick={action:'setupFixture',selector:'__clock.advance',value:'[20]',expected:''};
const result={action:'assertText',selector:'#result',value:'',expected:'ready',timeoutMs:500};
const capture={action:'captureText',selector:'#result',value:'before',expected:''};
const probe={diagnosticId:'prior',requirementId:'submit',entry:'form.html',steps:[press,tick,result],supervisorRef:'order'};
const plan={checks:[{id:'form',method:'browser',required:true,service:{file:'form.html'},requirementIds:['submit'],steps:[capture,press,capture,tick,result,release]}]};
const observation=(observations:any[])=>({method:'browser',check:'form',observations});

test('approved browser inputs bind the required check, offline entry, parameters and order',()=>{
 const base=plan.checks[0];
 for(const patch of [{service:{file:'other.html'}},{requirementIds:['other']},{required:false},{steps:[press,release,tick,result]},
  {steps:[press,tick,{...result,timeoutMs:100}]},{steps:[press,{...tick,value:'[2]'},result]}])
  assert.throws(()=>reviewedBrowserCheck({checks:[{...base,...patch}]},probe),/approved browser retry/);
 assert.equal(reviewedBrowserCheck(plan,probe).end,4);
 assert.doesNotThrow(()=>reviewedBrowserCheck(plan,{...probe,steps:[press,{...tick,value:'[ 20.0 ]'},result]}));
});

test('a successful observation survives a later failure and an early failure leaves the probe unreached',()=>{
 const steps=plan.checks[0].steps;
 const late=observation([...steps.slice(0,4),{...result,actual:'ready'},{...release,status:'FAIL'}]);
 const progress=browserProgress(late,steps)!;
 assert.equal(progress.passedAssertions[0].actual,'"ready"');
 assert.equal(progress.firstFailure.action,'keyUp');
 assert.equal(browserRetryReceipt(plan,[late],probe).outcome,'observed');
 const early=observation([{...capture,status:'FAIL'}]);
 assert.equal(browserProgress(early,steps)?.unreachedCount,5);
 assert.equal(browserRetryReceipt(plan,[early],probe).outcome,'not-reached');
 assert.equal(browserRetryReceipt(plan,[observation([...steps.slice(0,4),{...result,status:'FAIL'}])],probe).outcome,'failed');
 assert.equal(browserRetryReceipt(plan,[observation([capture,press])],probe).outcome,'incomplete');
});

test('single requirement retry dispatches full verification and only its own execution closes the order',()=>{
 const request={runId:'run',candidateId:'c',contractDigest:'contract',stage:'controller',revision:4,environment:'env'};
 const order={ref:'order',request,advice:{browserRetry:probe,action:'replan',owner:'verifier',target:'submit'}};
 const state={id:'run',revision:5,status:'RUNNING',stopConfirmed:true,candidateId:'c',planEnvironment:'env',
  acceptanceContract:{digest:'contract',requirements:[{id:'submit'}]},supervisorOrder:order,history:[]};
 assert.equal(supervisorVerificationDecision(state)?.authorization?.supervisorRef,'order');
 const history=(supervisorRef:string)=>[{revision:5,result:{candidateId:'c',verificationId:'v',browserRetryReceipt:{supervisorRef}}}];
 assert.ok(pendingSupervisorOrder({...state,history:history('other')}));
 assert.equal(pendingSupervisorOrder({...state,history:history('order')}),undefined);
});
