import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {changedAssertionTarget,readFailedPaths,rejectRepeatedPaths} from '../../src/verification/failed-paths.js';

test('first recorded failure blocks unchanged execution even under a new check name or with a different suffix',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-failed-path-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'verifications','1-123');
 await fs.mkdir(dir,{recursive:true});
 const bindings={verificationId:'1-123',candidateId:'c',contractDigest:'contract',planDigest:'p'};
 const step=(action:string,value:string)=>({action,selector:'#app',value,expected:''});
 const start=step('click',''),check=step('assertVisible',''),after=step('press','Enter');
 const browser={id:'flow',method:'browser',timeoutMs:1000,service:{file:'index.html'},steps:[start,check,after]};
 const plan=JSON.stringify({checks:[browser]});
 const observation={...bindings,status:'FAIL',check:'flow',observations:[{action:'openFile'},start,{...check,status:'FAIL'}]};
 await fs.writeFile(path.join(dir,'plan.json'),plan);
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...bindings,status:'FAIL',observations:[observation]}));
 const record={...bindings,environment:'env',fileDigest:createHash('sha256').update(plan).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
 const failures=await readFailedPaths(root,[record],'c','contract','env');
 assert.throws(()=>rejectRepeatedPaths({checks:[{...browser,id:'renamed',steps:[start,check]}]},failures),/through step 2/);
 assert.doesNotThrow(()=>rejectRepeatedPaths({checks:[{...browser,steps:[start,after,check]}]},failures));
 assert.deepEqual(await readFailedPaths(root,[record],'updated','contract','env'),[]);
 assert.deepEqual(await readFailedPaths(root,[record],'c','contract','other'),[]);
});

test('duplicate guard covers executable CLI commands and HTTP requests',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-command-http-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const method of ['command','http']){
  const verificationId=method==='command'?'1-100':'2-200';
  const dir=path.join(root,'verifications',verificationId);
  await fs.mkdir(dir,{recursive:true});
  const bindings={verificationId,candidateId:'c',contractDigest:'contract',planDigest:'p'};
  const get={action:'GET',selector:'/items',value:'',expected:'{"status":200}'};
  const check=method==='command'?{id:'test',method,argv:['node','test.js'],expectedExit:0,expectedStdout:'ok',timeoutMs:1000}:
   {id:'test',method,service:{argv:['node','server.js']},steps:[get,{...get,selector:'/unused'}],timeoutMs:1000};
  const bytes=JSON.stringify({checks:[check]});
  await fs.writeFile(path.join(dir,'plan.json'),bytes);
  const observation={...bindings,check:'test',status:'FAIL',error:'AssertionError',observations:[{method:'GET',status:404}]};
  await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...bindings,status:'FAIL',observations:[observation]}));
  const record={...bindings,environment:'env',fileDigest:createHash('sha256').update(bytes).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
  const failures=await readFailedPaths(root,[record],'c','contract','env');
  const next=method==='http'?{...check,steps:[get]}:check;
  assert.throws(()=>rejectRepeatedPaths({checks:[next]},failures),/repeats the failed execution/);
  const changed=method==='command'?{...check,expectedExit:1}:{...check,steps:[{...get,expected:'{"status":404}'}]};
  assert.equal(changedAssertionTarget({checks:[changed]},failures)?.kind,'changed-assertion-target');
 }
});

test('changing only a failed numeric target requests supervision; a newly observed transition is distinct',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-target-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'verifications','1-123');
 await fs.mkdir(dir,{recursive:true});
 const binding={verificationId:'1-123',candidateId:'c',contractDigest:'contract',planDigest:'p'};
 const start={action:'press',selector:'#board',value:'ArrowLeft',expected:''};
 const target={action:'assertCount',selector:'.occupied',value:'',expected:'3'};
 const browser={id:'flow',method:'browser',timeoutMs:1000,service:{file:'index.html'},steps:[start,target]};
 const bytes=JSON.stringify({checks:[browser]});
 await fs.writeFile(path.join(dir,'plan.json'),bytes);
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({...binding,status:'FAIL',observations:[
  {...binding,check:'flow',status:'FAIL',observations:[start,{...target,status:'FAIL'}]}]}));
 const record={...binding,environment:'env',fileDigest:createHash('sha256').update(bytes).digest('hex'),reusable:true,reuseBlockers:[],guardFiles:{},explicitGuards:[],sourcePaths:[]};
 const failures=await readFailedPaths(root,[record],'c','contract','env');
 const inspect=(steps:any[])=>changedAssertionTarget({checks:[{...browser,steps}]},failures);
 assert.equal(inspect([start,{...target,expected:'4'}])?.kind,'changed-assertion-target');
 assert.equal(inspect([start,target]),undefined);
 assert.equal(inspect([{...start,value:'ArrowRight'},{...target,expected:'4'}]),undefined);
 assert.equal(inspect([start,{action:'assertText',value:'',selector:'#score',expected:'8'},{...target,expected:'4'}]),undefined);
});
