#!/usr/bin/env node
// Actual production API early refusals with intentionally invalid TEST/COPY inputs.
// The review envelope below is UNVERIFIED fixture data, never a successful production review.
import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';import {randomUUID} from 'node:crypto';
import {fs,hash,read,options,absoluteDirectory} from './support.mjs';import {ownedApplyFixture,snapshot} from './apply-support.mjs';import {fixtureFactory} from './fixtures.mjs';
const opt=options(process.argv.slice(2),['--lib','--output-parent']),lib=await absoluteDirectory(opt['--lib']),parent=await absoluteDirectory(opt['--output-parent']);
const startedAt=Date.now(),env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},owned=await ownedApplyFixture(parent,env),{fixture,json}=fixtureFactory(owned),f=await fixture();f.input={...f.input,scope:'TEST_COPY'};
await json(path.join(f.w,'SAFE_APPLY_TEST_COPY.json'),{kind:'TEST/COPY',repo:f.repo,dataDir:f.data,token:owned.token,provenance:'SUPPLEMENTAL EARLY REFUSALS; independent fixture, no native success claim'});
const base=path.join(f.w,'.avenrail-safe-apply-'+hash(f.repo)),reviewDir=path.join(base,'review-UNVERIFIED-TEST-INPUT');await owned.fs.mkdir(base,{mode:0o700});await owned.fs.mkdir(reviewDir,{mode:0o700});
const binding={target:f.repo,dataDir:f.data,runId:f.runId,candidateId:f.state.candidateId,verificationId:f.state.verificationId,delivery:f.delivery,deliveryDigest:'TEST-UNVERIFIED',patchSha256:f.state.patch.sha256,planDigest:'TEST-UNVERIFIED',baselineDigest:'TEST-UNVERIFIED',changeDigest:'TEST-UNVERIFIED',evidenceDigest:'TEST-UNVERIFIED',platformSourceVersion:'TEST-UNVERIFIED',platformRuntimeVersion:'TEST-UNVERIFIED',platformDigest:'TEST-UNVERIFIED',tools:{boundaryDigest:'TEST-UNVERIFIED'},scope:'TEST_COPY',auditRoot:base,targetFactsDigest:'TEST-UNVERIFIED',evidenceFactsDigest:'TEST-UNVERIFIED'};
const review={schema:'avenrail-safe-apply-v1',kind:'REVIEW',status:'REVIEW_READY',input:f.input,binding,endedAt:Date.now()-1000,fixtureDisclaimer:'INTENTIONALLY UNVERIFIED TEST INPUT; no real review or preflight PASS is claimed. Only invalid authorizations are exercised.'};
const reviewPath=path.join(reviewDir,'report.json');await json(reviewPath,review);
const {applyAuthorized}=await import(pathToFileURL(path.join(lib,'safe-apply.js'))),cases=[
 ['missing authorization',null,/ENOENT/],['wrong target',a=>a.binding.target=f.w,/BINDING_MISMATCH/],['wrong patch',a=>a.binding.patchSha256='0'.repeat(64),/BINDING_MISMATCH/],
 ...['dataDir','runId','candidateId','verificationId','delivery','deliveryDigest','planDigest','baselineDigest','changeDigest','evidenceDigest','platformSourceVersion','platformRuntimeVersion','platformDigest','evidenceFactsDigest','targetFactsDigest','auditRoot'].map(k=>['wrong '+k,a=>a.binding[k]='WRONG',/BINDING_MISMATCH/]),
 ['unknown binding',a=>a.binding.unknown=true,/BINDING_MISMATCH/],['wrong boundary',a=>a.binding.tools.boundaryDigest='WRONG',/BINDING_MISMATCH/],['expired authorization',a=>a.expiresAt=Date.now()-1,/EXPIRED/],['future authorization',a=>a.issuedAt=Date.now()+60000,/EXPIRED/],['nonexplicit decision',a=>a.decision='PREFLIGHT_PASS',/EXPLICIT_AUTHORIZATION_REQUIRED/],['unknown top field',a=>a.yes=true,/UNKNOWN_OR_MISSING/],['fixture label missing',a=>a.approver='User',/TEST_AUTHORIZATION_LABEL_REQUIRED/],['wrong scope',a=>a.purpose='EXTERNAL_USER_APPROVAL',/EXPLICIT_AUTHORIZATION_REQUIRED/],['fixture ledger ID already used',a=>a.fixtureConsumed=true,/AUTHORIZATION_ALREADY_CONSUMED/]
];
const result={kind:'TEST/COPY',status:'RUNNING',scope:'SUPPLEMENTAL_EARLY_REFUSALS_ONLY; all review inputs intentionally unverified, no valid application attempted',productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN',startedAt,argv:process.argv,cwd:process.cwd(),output:owned.root,cases:[]};
try{
 for(const [label,mutate,expected]of cases){
  const c={label,startedAt:Date.now()},a={schema:'avenrail-application-authorization-v1',id:randomUUID(),purpose:'TEST_COPY',decision:'AUTHORIZE_THIS_APPLICATION_ONCE',issuedAt:Date.now(),expiresAt:Date.now()+60000,approver:'TEST/COPY FIXTURE',externalEvidence:'TEST/COPY SIMULATED; NOT REAL USER AUTHORIZATION; '+owned.token,binding:structuredClone(binding)};
  if(mutate)mutate(a);if(a.fixtureConsumed){delete a.fixtureConsumed;await json(path.join(base,'consumed-'+hash(a.id)+'.json'),{kind:'TEST/COPY INVALID INPUT fixture simulating prior consumption; NOT a production application',id:a.id});}
  const authorization=path.join(f.w,'TEST-COPY-invalid-authorization-'+a.id+'.json');if(mutate)await json(authorization,a);
  const before={target:await snapshot(f.repo),records:await snapshot(f.root)},input={...f.input,review:reviewPath,authorization};await json(path.join(f.w,'refusal-'+result.cases.length+'.input.json'),{input,notice:result.scope,before});
  const r=await applyAuthorized(input);c.report=r.reportPath;assert.equal(r.status,'FAIL',JSON.stringify(r));assert.equal(r.environment,'TEST/COPY');assert.equal(r.exitCode,3);assert.match(r.error,expected);assert.equal(r.writeAttempted,false);assert.equal(r.authorizationConsumed,false);assert.deepEqual(r.commands,[]);assert.equal(r.preflight,undefined);
  const after={target:await snapshot(f.repo),records:await snapshot(f.root)};assert.deepEqual(after,before);assert.deepEqual(await read(r.reportPath),r);await json(path.join(f.w,'refusal-'+result.cases.length+'.result.json'),{report:r,before,after});c.status='PASS';c.endedAt=Date.now();c.elapsedMs=c.endedAt-c.startedAt;result.cases.push(c);
 }
 result.status='PASS_SUPPLEMENTAL_EARLY_REFUSALS_ONLY';
}catch(e){result.status='FAIL';result.error=e.stack??String(e);process.exitCode=1;}
finally{result.endedAt=Date.now();result.elapsedMs=result.endedAt-result.startedAt;await json(path.join(owned.root,'summary.json'),result);console.log(JSON.stringify(result));}
