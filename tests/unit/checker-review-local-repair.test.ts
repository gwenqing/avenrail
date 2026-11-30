import test from 'node:test';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pollSubmission,supersededDraftHold} from '../../src/orchestration/supervisor-live.js';
import {buildBatchedPlan} from '../../src/acceptance/plan-batches.js';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import assert from 'node:assert/strict';
import {reviewPlanWarnings} from '../../src/acceptance/plan-preflight.js';
import {CheckerReviewBindingError} from '../../src/runtime/errors.js';

test('correcting a review keeps the plan fixed and still rejects a bound substantive objection',async()=>{
 const original='Show the response.';
 const plan={checks:[{id:'fetch',method:'http',steps:[{action:'GET',selector:'/',value:'',
  expected:JSON.stringify({status:403,json:{records:['one']}})}]}]};
 const issue={check:'fetch',step:1,reason:'The assertion expects a protected record.',sourceQuote:original};
 const invalid=JSON.stringify({issues:[{...issue,sourceQuote:'copied from the plan'}]});
 const prompts:string[]=[];
 await assert.rejects(reviewPlanWarnings(plan,original,async prompt=>{
  prompts.push(prompt);return prompts.length===1?invalid:JSON.stringify({issues:[issue]});
 }),/CHECKER_PLAN_INVALID/);
 assert.equal(prompts.length,2);assert.ok(prompts[1].startsWith(prompts[0]));assert.ok(prompts[1].includes(invalid));
 await assert.rejects(reviewPlanWarnings(plan,original,async()=>invalid),CheckerReviewBindingError);
});

test('timer hold for a rejected field only persists when the new submission still has the error or is itself cited',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-draft-hold-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'calls','1-verifier'),ref=path.join(dir,'plan-artifact.json');
 await fs.mkdir(dir,{recursive:true});
 const scope={runId:'run',candidateId:'candidate',contractDigest:'contract',environment:'env'};
 const request={...scope,revision:2,stage:'poll',issue:{kind:'role-outcome-delay',evidenceIds:['1-verifier']}};
 const issue={severity:'error',code:'INVALID_BROWSER_STEP',message:'setupFixture: Error: Invalid fixture method or argument list',requirementIds:['search']};
 const state={root,id:'run',candidateId:'candidate',acceptanceContract:{digest:'contract'},planEnvironment:'env',
  pendingDecision:{kind:'verify'},history:[{revision:1,decision:{kind:'verify',candidateId:'candidate'},result:{error:'Error: CHECKER_PLAN_INVALID: '+JSON.stringify([issue])}}],calls:[] as any[]};
 const advice={action:'replan',evidenceRefs:[] as string[]};
 async function submit(value:string){
  const bytes=JSON.stringify({checks:[{method:'browser',id:'query',requirementIds:['search'],service:{file:'form.html'},steps:[
   {action:'setupFixture',selector:'__query.prepare',value,expected:''},{action:'press',selector:'#q',value:'Enter',expected:''},
   {action:'assertText',selector:'#answer',value:'',expected:'match'}]}]});
  await fs.writeFile(ref,bytes);
  state.calls=[{dir,role:'verifier',submittedPlan:{...scope,ref,sha256:createHash('sha256').update(bytes).digest('hex')}}];
 }
 await submit('{}');assert.equal(await supersededDraftHold({request,advice} as any,state),false);
 await submit('[{}]');assert.equal(await supersededDraftHold({request,advice} as any,state),true);
 advice.evidenceRefs=[ref];assert.equal(await supersededDraftHold({request,advice} as any,state),false);
 const sparseDir=path.join(root,'calls','74-verifier');
 await fs.rename(dir,sparseDir);
 const call=state.calls[0];call.dir=sparseDir;call.submittedPlan.ref=path.join(sparseDir,'plan-artifact.json');
 assert.equal(await pollSubmission(request as any,state),undefined);
 request.issue.evidenceIds=['74-verifier'];
 assert.equal((await pollSubmission(request as any,state))?.ref,call.submittedPlan.ref);
 request.issue.evidenceIds=['76-checker-review'];
 const active={phase:'checker-review',call:76,reviewPlanDigest:call.submittedPlan.sha256};
 assert.equal((await pollSubmission(request as any,{...state,activity:active}))?.ref,call.submittedPlan.ref);
 assert.equal(await pollSubmission(request as any,{...state,activity:{...active,reviewPlanDigest:'different'}}),undefined);
});

test('a preflight rejection regenerates only the invalid browser item and retains its sibling',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-item-fix-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const original='Read label. Search records.';
 const contract=mergeContract(undefined,['Read label.','Search records.'].map((text,i)=>({id:'r'+i,text,sourceQuote:text,evidenceKind:'behavior'})),original);
 const first={id:'read',required:true,requirementIds:['r0'],evidenceKind:'behavior',sourceRefs:['label.html'],sourceQuote:'Read label.',
  assertion:{subject:'label',exercise:'read value',expected:'visible'},method:'command',timeoutMs:1000,argv:['node','read.cjs'],expectedStdout:'visible',expectedExit:0};
 const search={...first,id:'search',requirementIds:['r1'],sourceQuote:'Search records.',method:'browser',service:{file:'label.html'},
  steps:[{action:'setupFixture',selector:'__query.prepare',value:'{}',expected:''},{action:'press',selector:'#q',value:'Enter',expected:''},{action:'assertText',selector:'#answer',value:'',expected:'match'}]};
 const draft={contractDigest:contract.digest,coverage:original,checks:[first,search]};
 const result=await buildBatchedPlan({root,candidateId:'candidate',environment:'env',contract,original,failedCheckIds:[],generate:async(group,feedback)=>{
  if(group.requirements.length===2)return draft;
  assert.deepEqual(group.requirements.map(r=>r.id),['r1']);assert.ok(feedback.includes('setupFixture.value'));
  const fixed={...search,steps:[{...search.steps[0],value:'[{}]'},...search.steps.slice(1)]};
  return {...draft,checks:[fixed]};
 }});
 assert.deepEqual(result.checks[0],first);assert.equal(result.checks[1].steps[0].value,'[{}]');
});

test('a stopped consistency review reopens the same draft without another verifier generation',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-pending-review-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const original='Read the label.',contract=mergeContract(undefined,[{id:'label',text:original,sourceQuote:original,evidenceKind:'behavior'}],original);
 const check={id:'read',required:true,requirementIds:['label'],evidenceKind:'behavior',sourceRefs:['label.txt'],sourceQuote:original,
  assertion:{subject:'label',exercise:'read value',expected:'visible'},method:'command',timeoutMs:1000,argv:['node','read.cjs'],expectedStdout:'visible',expectedExit:0};
 let generated=0;
 const input={root,contract,original,candidateId:'candidate',environment:'env',failedCheckIds:['read'],
  generate:async()=>{generated++;return {contractDigest:contract.digest,coverage:original,checks:[check]};}};
 await assert.rejects(buildBatchedPlan({...input,review:async()=>{throw new CheckerReviewBindingError('Unbound review');}}),CheckerReviewBindingError);
 const result=await buildBatchedPlan({...input,review:async plan=>assert.deepEqual(plan.checks,[check])});
 assert.equal(generated,1);assert.deepEqual(result.checks,[check]);
});
