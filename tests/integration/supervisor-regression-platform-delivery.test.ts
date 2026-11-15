import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {SupervisorProgress} from '../../src/orchestration/supervisor-progress.js';
import {canonicalRuntime,runtimeCheckFailure} from '../../src/orchestration/supervisor-runtime.js';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {currentCandidateReadiness,reviewCandidateReadiness,validateCandidateReadiness} from '../../src/agents/implementation-handoff.js';

const blocked=(revision:number)=>({revision,decision:{kind:'delegate'},result:{error:'Error: IMPLEMENTATION_INCOMPLETE: missing ["OUT-CANDIDATE"]'}});
test('three repeated structural failures trigger diagnosis despite changing candidate hashes, but old history cannot block resume',()=>{
 let now=0;const p=new SupervisorProgress(()=>now),history:any[]=[];
 p.state({revision:0,history});
 for(let i=0;i<3;i++){
  now+=100;history.push(blocked(i));
  p.state({revision:i+1,history,candidateId:'changed-'+i,stopConfirmed:true,acceptanceContract:{digest:'scope'}});
  assert.equal(p.snapshot(1000,3000).stalled,i===2);
 }
 assert.equal(p.snapshot(1000,3000).reason,'repeated-readiness-failure');
 const resumed=new SupervisorProgress(()=>now);
 resumed.state({revision:3,history,candidateId:'changed-2',stopConfirmed:true});
 assert.equal(resumed.snapshot(1000,3000).stalled,false);
 p.state({revision:3,history,stopConfirmed:true,candidateReadiness:{accepted:true}});
 assert.equal(p.snapshot(1000,3000).stalled,false);
});

test('readiness policy refresh requires a fresh independent verdict and retains all original deliverables',async()=>{
 const original='Implement calculator. Avenrail delivers source and baseline patch.';
 const contract=mergeContract(undefined,[{id:'product',text:'Calculator',sourceQuote:'Implement calculator.',evidenceKind:'behavior'},
  {id:'delivery',text:'Source and patch',sourceQuote:'Avenrail delivers source and baseline patch.',evidenceKind:'artifact'}],original);
 const deliverables=[{id:'product',kind:'implementation',description:'Calculator',sourceQuote:'Implement calculator.',requirementIds:['product']},
  {id:'packaging',kind:'implementation',description:'Platform source and patch',sourceQuote:'Avenrail delivers source and baseline patch.',requirementIds:['delivery']}];
 const input={candidateId:'c',contract,original,deliverables,files:{'calculator.ts':'source'}};
 const review={contractProblems:[],deliverables:deliverables.map(d=>({deliverableId:d.id,present:true,artifactKind:'implementation',evidencePaths:['calculator.ts'],reason:'Read actual source content; formal packaging remains pending'}))};
 const previous={...validateCandidateReadiness(review,input),policy:undefined};
 const state={candidateId:'c',originalRequest:original,acceptanceContract:contract,stopConfirmed:true,candidateReadiness:previous};
 const saved=JSON.stringify(state);
 assert.equal(currentCandidateReadiness(state,input.files,deliverables),null);
 const fresh=await reviewCandidateReadiness(input,async prompt=>{
  assert.match(prompt,/final packaging need not exist inside project/);
  assert.match(prompt,/application's own export, snapshot or patch feature remains product behavior/);
  assert.ok(prompt.includes(JSON.stringify(deliverables)));
  return JSON.stringify(review);
 });
 assert.equal(fresh.accepted,true);assert.match(fresh.meaning,/neither behavior nor final acceptance/);
 assert.equal(JSON.stringify(state),saved);
 assert.equal(validateCandidateReadiness({...review,deliverables:review.deliverables.map(r=>({...r,present:false}))},input).accepted,false);
});

test('failed baseline checks preserve actionable errors and bounded raw evidence for the next repair',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-repair-diagnostic-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const stdoutFile=path.join(root,'stdout.log'),stderrFile=path.join(root,'stderr.log');
 await fs.writeFile(stdoutFile,'TAP version 13\nnot ok 1 - load runtime\n  error: Unexpected module: ./delivery-phases.js\n'+ 'ok unrelated\n'.repeat(20000)+'# fail 1\n');
 await fs.writeFile(stderrFile,'fixture diagnostic');
 const result=await runtimeCheckFailure({argv:['node','--test'],exit:{code:1},timedOut:false,stdoutFile,stderrFile});
 assert.match(result.stdout.failures[0],/Unexpected module/);assert.match(result.stdout.tail,/# fail 1/);
 assert.equal(result.stderr.tail,'fixture diagnostic');assert.ok(JSON.stringify(result).length<14000);
});

test('baseline fixture loads a new relative source module and actually executes its code',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-module-regression-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.cp(path.join(canonicalRuntime,'src'),path.join(root,'src'),{recursive:true});
 await fs.mkdir(path.join(root,'tests/fixtures'),{recursive:true});
 await fs.copyFile(path.join(canonicalRuntime,'tests/fixtures/acceptance-loop.mjs'),path.join(root,'tests/fixtures/acceptance-loop.mjs'));
 await fs.writeFile(path.join(root,'package.json'),'{"type":"module"}');
 await fs.symlink(await fs.realpath(path.join(canonicalRuntime,'node_modules')),path.join(root,'node_modules'),'dir');
 const entry=path.join(root,'src/orchestration/next.ts'),helper=path.join(root,'src/orchestration/fixture-new-module.ts');
 await fs.writeFile(entry,"import './fixture-new-module.js';\n"+await fs.readFile(entry,'utf8'));
 await fs.writeFile(helper,"import {value} from './fixture-nested-value.js'; if(value!==7)throw Error('wrong helper');\n");
 await fs.writeFile(path.join(root,'src/orchestration/fixture-nested-value.ts'),'export const value=7;\n');
 const run=()=>spawnSync(process.execPath,['--no-warnings','--experimental-vm-modules',path.join(root,'tests/fixtures/acceptance-loop.mjs')],{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 const success=run();assert.equal(success.status,0,success.stderr);
 assert.equal(JSON.parse(success.stdout).happy.status,'SUCCESS');
 await fs.writeFile(helper,"throw Error('NEW_MODULE_EXECUTED');\n");
 const failure=run();assert.notEqual(failure.status,0);assert.match(failure.stderr,/NEW_MODULE_EXECUTED/);
});

test('inspect exposes outer repair failure separately from the inner request for input',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-inspect-supervisor-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const run=path.join(root,'runs','fixture');await fs.mkdir(run,{recursive:true});
 const task={id:'fixture',status:'NEEDS_INPUT',stopConfirmed:true};
 await fs.writeFile(path.join(run,'run.json'),JSON.stringify(task));
 await fs.writeFile(path.join(run,'supervision.json'),JSON.stringify({enabled:true,status:'NEEDS_ATTENTION',phase:'repair-exhausted',error:'Fixture check failed'}));
 const result=spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts','inspect','fixture','--data-dir',root],{cwd:canonicalRuntime,encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);const value=JSON.parse(result.stdout);
 assert.equal(value.status,'NEEDS_ATTENTION');assert.equal(value.taskStatus,'NEEDS_INPUT');assert.equal(value.supervision.phase,'repair-exhausted');
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(run,'run.json'),'utf8')),task);
});
