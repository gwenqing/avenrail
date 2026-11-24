import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {digest,fileManifest} from '../../src/workspace/project.js';
import {executeCandidateObservation,validateCandidateObservationSpec,validateObservationRequirementIds} from '../../src/verification/candidate-observation.js';

test('observation admits only manifest file paths and bounded non-executable page selectors',()=>{
 for(const spec of [
  {kind:'file',path:'/etc/passwd'},{kind:'file',path:'../outside'},{kind:'file',path:'sub/../README.md'},
  {kind:'file',path:'.env'},{kind:'file',path:'credentials/.config'},{kind:'file',path:'file:///outside'},
  {kind:'file',path:'README.md',selectors:[]},{kind:'file',path:'ok',argv:['node']},
  {kind:'offline-page',path:'page.js'},{kind:'offline-page',path:'index.html',url:'https://example.invalid'},
  {kind:'offline-page',path:'index.html',selectors:['css=body >> text=private']},{kind:'offline-page',path:'index.html',selectors:['.a','.a']},
  {kind:'offline-page',path:'index.html',selectors:['h1 '.repeat(100)]},{kind:'offline-page',path:'index.html',selectors:Array.from({length:9},(_,i)=>'x'+i)}
 ])assert.throws(()=>validateCandidateObservationSpec(spec));
 assert.deepEqual(validateCandidateObservationSpec({kind:'offline-page',path:'ui/index.html'}),{kind:'offline-page',path:'ui/index.html',selectors:[]});
 for(const ids of [[],['unknown'],['a','a']])assert.throws(()=>validateObservationRequirementIds(ids,['a']));
 assert.deepEqual(validateObservationRequirementIds(['b','a'],['a','b']),['a','b']);
});

test('a bounded file observation keeps actual immutable identity, deduplicates and never generates acceptance evidence',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'candidate-observation-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const staged=path.join(root,'fixture');await fs.mkdir(staged);
 const actual='first line\n'+'x'.repeat(5400);await fs.writeFile(path.join(staged,'evidence.txt'),actual);
 await fs.writeFile(path.join(staged,'private.key'),'excluded fixture');
 const id=digest(JSON.stringify(await fileManifest(staged)));
 const project=path.join(root,'candidates',id,'source');await fs.mkdir(path.dirname(project),{recursive:true});await fs.rename(staged,project);
 const original='Inspect the candidate. Keep scope.';
 const contract=mergeContract(undefined,[{id:'file',text:'Inspect the candidate.',sourceQuote:'Inspect the candidate.',evidenceKind:'artifact'},
  {id:'scope',text:'Keep scope.',sourceQuote:'Keep scope.',evidenceKind:'semantic'}],original);
 const input={root,work:root,candidateId:id,contract,original,requirementIds:['file'],spec:{kind:'file',path:'evidence.txt'},
  environment:'fixture-env',deadline:()=>Date.now()+10000,signal:new AbortController().signal,onStop:()=>{}};
 const first=await executeCandidateObservation(input);
 assert.equal(first.purpose,'OBSERVATION');assert.equal(first.state,'OBSERVED');assert.equal(first.contractDigest,contract.digest);assert.equal(first.candidateId,id);
 assert.equal(first.facts.kind,'file');
 assert.equal(first.facts.text,actual.slice(0,1024));assert.equal(first.facts.bytes,Buffer.byteLength(actual));
 assert.equal(first.facts.sha256,digest(actual));assert.equal(first.facts.truncated,true);assert.ok(!('verificationId' in first)&&!('status' in first));
 assert.deepEqual(JSON.parse(await fs.readFile(first.rawRef,'utf8')),first);
 assert.equal((await executeCandidateObservation(input)).observationId,first.observationId);
 assert.notEqual((await executeCandidateObservation({...input,requirementIds:['scope']})).observationId,first.observationId);
 await assert.rejects(fs.access(path.join(root,'verifications')),{code:'ENOENT'});
 await assert.rejects(executeCandidateObservation({...input,spec:{kind:'file',path:'private.key'}}),/outside the sealed candidate/);
 await assert.rejects(executeCandidateObservation({...input,spec:{kind:'file',path:'absent'}}),/outside the sealed candidate/);
 await assert.rejects(executeCandidateObservation({...input,original:'changed request'}),/contract/);
 await assert.rejects(executeCandidateObservation({...input,signal:AbortSignal.abort(Error('cancelled'))}),/cancelled/);
 await fs.writeFile(path.join(project,'evidence.txt'),'changed');
 await assert.rejects(executeCandidateObservation(input),/sealed identity/);
});
