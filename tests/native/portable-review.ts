/** Local browser round trip with two controlled candidates. No model calls. */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mergeContract,bindObservation,validatePlan} from '../../src/acceptance/acceptance.js';
import {digest,fileManifest} from '../../src/workspace/project.js';
import {writeReviewBundle} from '../../src/delivery/review-bundle.js';
import {webCheck} from '../../src/verification/verification-tools.js';
import {inProcessScope} from '../../src/runtime/process-scope.js';
import {acquireLease} from '../../src/workspace/workspace.js';

const run=promisify(execFile);
const base=await fs.mkdtemp(path.resolve('.local/review-roundtrip-'));
const cli=path.resolve('lib/cli/cli.js');
const request='Save B and retain B after refresh';
const contract=mergeContract(undefined,[{id:'R1',text:request,sourceQuote:request,evidenceKind:'behavior'}],request);
const step=(action:string,selector='',value='',expected='')=>({action,selector,value,expected});
const check={id:'persist',required:true,evidenceKind:'behavior',method:'browser',sourceRefs:['index.html'],sourceQuote:request,requirementIds:['R1'],
  assertion:{subject:'setting',exercise:'save and reload',expected:'B'},service:{argv:['node','server.mjs'],readyPath:'/',readyStatus:200,timeoutMs:20000},timeoutMs:20000,
  steps:[step('goto','','/'),step('fill','#setting','B'),step('click','button'),step('reload'),{...step('assertValue','#setting','','B'),timeoutMs:2000}]};
for(const good of [true,false]){
  const name=good?'persisted':'lost',root=path.join(base,name+'-original'),stage=path.join(root,'delivery'),source=path.join(stage,'source');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'server.mjs'),"import http from 'node:http';import fs from 'node:fs';http.createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end(fs.readFileSync('index.html'))}).listen(+process.env.PORT,'127.0.0.1')");
  await fs.writeFile(path.join(source,'index.html'),'<input id="setting"><button>Save</button><script>setting.value=localStorage.value||"A";document.querySelector("button").onclick=()=>{'+(good?'localStorage.value=setting.value':'setting.value="B"')+'}</script>');
  const candidateId=digest(JSON.stringify(await fileManifest(source))),verificationId='original-'+name;
  const plan={contractDigest:contract.digest,candidateId,coverage:request,checks:[check]};
  const planDigest=validatePlan(plan,contract,request);
  const lease=await acquireLease(root,'fixture');
  let obs;
  try{
    obs=await inProcessScope(lease.scope,()=>webCheck({work:path.join(root,'service'),deadline:()=>Date.now()+20000,
      signal:new AbortController().signal,onStop:()=>{}},source,check,path.join(root,'verifications',verificationId,'checks',digest(check.id).slice(0,16))));
  }finally{await lease.release();}
  const expected=good?'PASS':'FAIL';
  assert.equal(obs.status,expected,JSON.stringify(obs).slice(-3000));
  const verification={candidateId,verificationId,contractDigest:contract.digest,planDigest,status:expected,
    observations:[bindObservation(obs,check,contract,planDigest,candidateId,verificationId)]};
  await writeReviewBundle(stage,root,{candidateId,originalRequest:request,acceptanceContract:contract,verification,
    coverage:{requirements:[{requirementId:'R1',verdict:expected}],unverified:[]}},plan,[],[]);
  const moved=path.join(base,name);
  await fs.rename(stage,moved);
  await fs.rm(root,{recursive:true});
  const before=await fileManifest(moved);
  const list=JSON.parse((await run(process.execPath,[cli,'replay',moved,'--list'])).stdout);
  assert.equal(list.checks[0].id,'persist');
  for(let i=0;i<(good?2:1);i++){
    const out=path.join(base,name+'-recheck-'+i);
    const result=await run(process.execPath,[cli,'replay',moved,...(i?['--all']:['--check','persist']),'--out',out])
      .catch(error=>{if(error.code===2 && !good)return error;throw error;});
    const replay=JSON.parse(result.stdout);
    assert.equal(replay.status,expected,JSON.stringify(replay));
    const observed=JSON.parse(await fs.readFile(path.join(out,'check-1/result.json'),'utf8'));
    assert.equal(observed.services[0].closed,true);
    assert.deepEqual(await fileManifest(moved),before);
  }
}
console.log(JSON.stringify({status:'PASS',fixtures:base,review:path.join(base,'persisted','review.html')}));
