#!/usr/bin/env node
// Independent native commands, externally induced real filesystem faults, and independent snapshots.
// Never imports the product API or product fixture/test code. Never creates a real authorization.
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fs,hash,manifest,read,options,absoluteDirectory,within,command} from './support.mjs';
import {ownedApplyFixture,snapshot} from './apply-support.mjs';
import {fixtureFactory} from './fixtures.mjs';
if(process.argv.includes('--help')){console.log('node acceptance/apply-acceptance.mjs --cli /absolute/prepared-product/lib/apply-cli.js --output-parent /absolute/existing/temp');process.exit(0);}
const opt=options(process.argv.slice(2),['--cli','--output-parent']),cli=await fs.realpath(opt['--cli']),product=path.dirname(path.dirname(cli)),parent=await absoluteDirectory(opt['--output-parent']);
assert.equal(path.basename(cli),'apply-cli.js');assert.ok(!within(product,parent)&&!within(parent,product));
const node=process.execPath,env={PATH:path.dirname(node)+':/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'},owned=await ownedApplyFixture(parent,env),out=owned.root;
env.HOME=path.join(out,'home');env.TMPDIR=path.join(out,'tmp');await owned.fs.mkdir(env.HOME);await owned.fs.mkdir(env.TMPDIR);
const {fixture,json}=fixtureFactory(owned),planned=[
 'native execution readiness','repeat consumed authorization after failure','missing authorization zero writes','unknown authorization binding','wrong target authorization','wrong patch authorization','wrong run authorization','wrong candidate authorization','wrong verification authorization','wrong delivery authorization','wrong plan authorization','wrong baseline authorization','wrong change authorization','wrong platform source authorization','wrong platform runtime authorization','wrong boundary authorization','expired authorization','future authorization','unknown authorization field','non-explicit authorization','fixture label required',
 'authorized actual apply and explicit reverify','repeat authorization rejected','post-apply tampering rejected','failed application cannot reverify','reverify report tampering rejected','reverify delivery tampering rejected','reverify backup tampering rejected',
 'post-review target add','post-review target modify','post-review target delete','post-review HEAD change','post-review index dirty change','post-review delivery change','post-review patch change','post-review record change','post-review mode change','post-review tool boundary change','post-review platform version change',
 'target symlink rejected','target ancestor symlink rejected','records symlink rejected','patch symlink rejected','path traversal rejected','excluded patch rejected','special file rejected','git filter configuration rejected','new parent directory rejected',
 'actual partial writes recover with concurrent new work preserved','concurrent modification of written path safe stop','actual apply error safe stop','signal during application safe stop','simultaneous application lock rejects second caller','preexisting dirty index credentials unplanned and Git history preserved'
];
const summary={schema:'safe-apply-independent-native-v1',kind:'TEST/COPY',status:'RUNNING',productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN',scope:'NEW_OWNED_TEST_COPY_ONLY; NO_REAL_CAD_OR_REAL_AUTHORIZATION',provenance:'acceptance/fixtures.mjs derived from previous independent preflight fixture; no real run modified',startedAt:Date.now(),cli,node,output:out,plannedCases:planned,cases:[],commands:[]};
const productBefore=await snapshot(product);await json(path.join(out,'product.before.json'),productBefore);console.log('APPLY_NATIVE_OUTPUT '+out);
let seq=0,pending=false;
async function make(withGit=false){const f=await fixture(withGit);await json(path.join(f.w,'SAFE_APPLY_TEST_COPY.json'),{kind:'TEST/COPY',repo:f.repo,dataDir:f.data,token:owned.token,provenance:summary.provenance});f.input={...f.input,scope:'TEST_COPY'};return f;}
const flags=f=>['--run',f.input.runId,'--data-dir',f.input.dataDir,'--repo',f.input.repo,'--scope','TEST_COPY'];
async function invoke(f,action,extra=[],override={},selectedCli=cli){
 const logs=path.join(f.w,'invocation-'+(++seq)+'-'+action),args=action==='reverify'?['--repo',f.repo,...extra]:[...flags(f),...extra];
 const p=await command([node,selectedCli,action,...args],product,{...env,...override},logs,180000);summary.commands.push({logs,argv:p.argv,exit:p.exit,confirmed:p.confirmed,elapsedMs:p.endedAt-p.startedAt});
 assert.equal(p.confirmed,true);assert.equal(p.timedOut,false);assert.equal(p.exit.signal,null);let r;try{r=JSON.parse(p.stdout);}catch{r=JSON.parse(p.stderr);}assert.equal(p.exit.code,r.exitCode??3);if(r.reportPath)assert.deepEqual(await read(r.reportPath),r);
 if(r.preflight?.reportPath){const pf=await read(r.preflight.reportPath);if(pf.commands.some(c=>/sandbox-exec: sandbox_apply: Operation not permitted/.test(c.stderr??''))){pending=true;const e=Error('PENDING_EXTERNAL_NATIVE_RUN: nested native sandbox denied');e.pending=true;throw e;}}
 return r;
}
async function review(f,selectedCli=cli){const r=await invoke(f,'review',[],{},selectedCli);assert.equal(r.status,'REVIEW_READY',JSON.stringify(r));assert.equal(r.authorized,false);assert.equal(r.authorizationCreated,false);assert.ok(r.binding);return r;}
async function authorization(f,r,change=()=>{}){
 const a={schema:'avenrail-application-authorization-v1',id:randomUUID(),purpose:'TEST_COPY',decision:'AUTHORIZE_THIS_APPLICATION_ONCE',issuedAt:Math.max(Date.now(),r.endedAt),expiresAt:Date.now()+1200000,approver:'TEST/COPY FIXTURE',externalEvidence:'TEST/COPY SIMULATED; NOT REAL USER AUTHORIZATION; '+owned.token,binding:structuredClone(r.binding)};
 await change(a);const p=path.join(f.w,'TEST-COPY-authorization-'+randomUUID()+'.json');await json(p,a);return p;
}
const apply=(f,r,a,override={},selectedCli=cli)=>invoke(f,'apply',['--review',r.reportPath,'--authorization',a],override,selectedCli);
async function watch(f){return {target:await snapshot(f.repo),records:await snapshot(f.root)};}
async function refusal(f,r,expected,before){assert.equal(r.status,'FAIL',JSON.stringify(r));assert.equal(r.exitCode,3);assert.match(r.error,expected);assert.equal(r.writeAttempted,false);assert.deepEqual(await watch(f),before);}
async function scenario(label,fn){
 const c={sequence:summary.cases.length+1,label,kind:'TEST/COPY',startedAt:Date.now(),status:'RUNNING'};summary.cases.push(c);try{await fn(c);c.status='PASS';}catch(e){c.status=e.pending?'PENDING_EXTERNAL_NATIVE_RUN':'FAIL';c.error=e.stack??String(e);throw e;}finally{c.endedAt=Date.now();c.elapsedMs=c.endedAt-c.startedAt;await json(path.join(out,'case-result-'+c.sequence+'.json'),c);}
}
async function saveBefore(c,f){c.fixture=f.w;c.before=await watch(f);await json(path.join(f.w,'inputs.before.'+(seq+1)+'.json'),c.before);}
async function saveAfter(c,f,r){c.after=await watch(f);c.report=r.reportPath??r;await json(path.join(f.w,'inputs.after.'+seq+'.json'),c.after);}
async function tamperCase(label,mutate,expected=/FRESH_PREFLIGHT_REJECTED|FRESH_FACTS_DIFFER_FROM_AUTHORIZED_REVIEW/){await scenario(label,async c=>{const f=await make(true),r=await review(f),a=await authorization(f,r);await mutate(f);await saveBefore(c,f);const x=await apply(f,r,a);await refusal(f,x,expected,c.before);await saveAfter(c,f,x);});}
// This watcher performs real concurrent mutations, never replaces a product result or command.
async function observedApply(f,r,a,trigger,mutate){
 let done=false,fired=false,error,active=Promise.resolve();const base=path.join(f.w,'.avenrail-safe-apply-'+hash(f.repo));
 const timer=setInterval(()=>{active=active.then(async()=>{if(done||fired)return;try{
  const dirs=(await fs.readdir(base)).filter(n=>n.startsWith('application-'));for(const n of dirs){const d=path.join(base,n);let stages='';try{stages=await fs.readFile(path.join(d,'stages.jsonl'),'utf8');}catch{}if(await trigger(d,stages)){fired=true;await mutate(d);break;}}
 }catch(e){error=e;}});},2);
 let x;try{x=await apply(f,r,a);}finally{done=true;clearInterval(timer);await active;}if(error)throw error;assert.equal(fired,true,'concurrent fault was not actually triggered');return x;
}
const receiptTrigger=async(d)=>{try{return (await fs.readFile(path.join(d,'receipts.jsonl'),'utf8')).includes('"path":"a.txt"');}catch{return false;}};
try{
 // Early denials are useful even if native execution is unavailable.
 await scenario('missing authorization zero writes',async c=>{const f=await make();await saveBefore(c,f);const x=await invoke(f,'apply',['--review',path.join(f.w,'missing-review.json'),'--authorization',path.join(f.w,'missing-authorization.json')]);await refusal(f,x,/ENOENT/,c.before);await saveAfter(c,f,x);});
 for(const kind of ['target','ancestor','records'])await scenario(kind==='target'?'target symlink rejected':kind==='ancestor'?'target ancestor symlink rejected':'records symlink rejected',async c=>{
  const f=await make();await saveBefore(c,f);if(kind==='target'){await owned.fs.symlink(f.repo,path.join(f.w,'repo-alias'));f.input.repo=path.join(f.w,'repo-alias');}else if(kind==='records'){await owned.fs.symlink(f.data,path.join(f.w,'records-alias'));f.input.dataDir=path.join(f.w,'records-alias');}else{await owned.fs.symlink(f.w,path.join(f.w,'ancestor'));f.input.repo=path.join(f.w,'ancestor','original');}
  const x=await invoke(f,'review');assert.equal(x.status,'FAIL');assert.match(x.error,/SYMLINK/);assert.deepEqual(await watch(f),c.before);await saveAfter(c,f,x);
 });
 await scenario('path traversal rejected',async c=>{const f=await make();await saveBefore(c,f);f.input.runId='../escape';const x=await invoke(f,'review');assert.match(x.error,/UNSAFE_RUN_ID/);assert.deepEqual(await watch(f),c.before);await saveAfter(c,f,x);});
 await scenario('git filter configuration rejected',async c=>{const f=await make(true);owned.git(f.repo,'config','filter.fixture.clean','touch '+path.join(f.repo,'MUST_NOT_EXECUTE'));await saveBefore(c,f);const x=await invoke(f,'review');assert.match(x.error,/TARGET_GIT_CONFIG_UNSUPPORTED/);assert.deepEqual(await watch(f),c.before);await saveAfter(c,f,x);});
 await scenario('special file rejected',async c=>{const f=await make(),p=await command(['/usr/bin/mkfifo',path.join(f.repo,'fifo')],f.w,env,path.join(f.w,'mkfifo'),10000);assert.equal(p.exit.code,0);await saveBefore(c,f);const records=await snapshot(f.root);const x=await invoke(f,'review');assert.match(x.error,/UNSUPPORTED_TYPE/);assert.deepEqual(await snapshot(f.root),records);assert.ok((await fs.lstat(path.join(f.repo,'fifo'))).isFIFO());await saveAfter(c,f,x);});
 // No fallback if this real production preflight cannot launch native isolation.
 let f,rv;await scenario('native execution readiness',async c=>{f=await make(true);await saveBefore(c,f);try{rv=await review(f);}finally{c.after=await watch(f);await json(path.join(f.w,'native-readiness.after.json'),c.after);assert.deepEqual(c.after,c.before);}});
 const bad=[
 ['unknown authorization binding',a=>a.binding.unknown='x'],['wrong target authorization',a=>a.binding.target=f.w],['wrong patch authorization',a=>a.binding.patchSha256='0'.repeat(64)],
 ...[['run','runId'],['candidate','candidateId'],['verification','verificationId'],['delivery','deliveryDigest'],['plan','planDigest'],['baseline','baselineDigest'],['change','changeDigest'],['platform source','platformSourceVersion'],['platform runtime','platformRuntimeVersion']].map(([label,key])=>['wrong '+label+' authorization',a=>a.binding[key]='wrong']),
 ['wrong boundary authorization',a=>a.binding.tools.boundaryDigest='0'.repeat(64)],['expired authorization',a=>{a.issuedAt=rv.endedAt;a.expiresAt=Date.now()-1;}],['future authorization',a=>{a.issuedAt=Date.now()+60000;a.expiresAt=Date.now()+120000;}],['unknown authorization field',a=>a.allow=true],['non-explicit authorization',a=>a.decision='PREFLIGHT_PASS'],['fixture label required',a=>a.approver='User']
 ];
 for(const [label,mutate]of bad)await scenario(label,async c=>{const a=await authorization(f,rv,mutate);await saveBefore(c,f);const x=await apply(f,rv,a);await refusal(f,x,/AUTHORIZATION|UNKNOWN_OR_MISSING/,c.before);await saveAfter(c,f,x);});
 let success,successAuth;
 await scenario('authorized actual apply and explicit reverify',async c=>{
  successAuth=await authorization(f,rv);await saveBefore(c,f);success=await apply(f,rv,successAuth);assert.equal(success.status,'APPLIED_FILE_VERIFIED',JSON.stringify(success));assert.equal(success.applied,true);assert.equal(success.authorizationConsumed,true);assert.equal(success.authorization.purpose,'TEST_COPY');
  assert.equal(success.resources.processesStopped,true);assert.equal(success.resources.lockReleased,true);assert.equal(success.resources.temporaryResourcesRemoved,true);
  assert.equal(success.commands.filter(x=>x.argv.includes('apply')&&!x.argv.includes('--check')).length,3);for(const x of success.commands){assert.equal(x.confirmed,true);assert.ok(x.sandboxArgv?.includes('--include-managed-config'));assert.equal(x.exit.code,0);}
  assert.deepEqual(await manifest(f.repo,true),f.expected);assert.deepEqual(await snapshot(f.root),c.before.records);assert.equal(owned.git(f.repo,'rev-parse','HEAD').trim(),f.state.inputManifest.head);
  const v=await invoke(f,'reverify',['--application',path.dirname(success.reportPath)]);assert.equal(v.status,'FILE_REVERIFIED',JSON.stringify(v));c.reverify=v.reportPath;await saveAfter(c,f,success);
 });
 await scenario('repeat authorization rejected',async c=>{await saveBefore(c,f);const x=await apply(f,rv,successAuth);await refusal(f,x,/AUTHORIZATION_ALREADY_CONSUMED/,c.before);await saveAfter(c,f,x);});
 await scenario('post-apply tampering rejected',async c=>{await owned.fs.appendFile(path.join(f.repo,'keep.txt'),'concurrent user work');await saveBefore(c,f);const x=await invoke(f,'reverify',['--application',path.dirname(success.reportPath)]);assert.equal(x.status,'FAIL');assert.match(x.error,/POST_APPLICATION_INPUT_CHANGED/);assert.deepEqual(await watch(f),c.before);await saveAfter(c,f,x);});
 for(const [label,target]of [['reverify report tampering rejected','report'],['reverify delivery tampering rejected','delivery'],['reverify backup tampering rejected','backup']])await scenario(label,async c=>{const g=await make(),v=await review(g),a=await authorization(g,v),x=await apply(g,v,a);assert.equal(x.status,'APPLIED_FILE_VERIFIED');const d=path.dirname(x.reportPath);if(target==='report')await owned.fs.appendFile(x.reportPath,' ');else if(target==='backup')await owned.fs.appendFile(path.join(d,'backup/a.txt'),'tamper');else await owned.fs.appendFile(path.join(g.delivery,'source/a.txt'),'tamper');await saveBefore(c,g);const z=await invoke(g,'reverify',['--application',d]);assert.equal(z.status,'FAIL');assert.match(z.error,/TAMPERED|DELIVERY_OR_RECORDS_CHANGED/);assert.deepEqual(await watch(g),c.before);await saveAfter(c,g,z);});
 for(const [label,mutate]of [
 ['post-review target add',g=>owned.fs.writeFile(path.join(g.repo,'other.txt'),'new work')],['post-review target modify',g=>owned.fs.appendFile(path.join(g.repo,'keep.txt'),'new work')],['post-review target delete',g=>owned.fs.rm(path.join(g.repo,'keep.txt'))],
 ['post-review HEAD change',g=>owned.git(g.repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','TEST/COPY')],['post-review index dirty change',g=>owned.git(g.repo,'update-index','--chmod=+x','keep.txt')],
 ['post-review delivery change',g=>owned.fs.appendFile(path.join(g.delivery,'source/a.txt'),'changed')],['post-review patch change',g=>owned.fs.appendFile(path.join(g.delivery,'change.patch'),'changed')],['post-review record change',g=>owned.fs.appendFile(path.join(g.vd,'plan.json'),' ')],['post-review mode change',g=>owned.fs.chmod(path.join(g.repo,'keep.txt'),0o600)]
 ])await tamperCase(label,mutate);
 await scenario('post-review tool boundary change',async c=>{const g=await make(),v=await review(g),a=await authorization(g,v);await saveBefore(c,g);const x=await apply(g,v,a,{PATH:env.PATH+':/sbin'});await refusal(g,x,/FRESH_FACTS_DIFFER/,c.before);await saveAfter(c,g,x);});
 await scenario('post-review platform version change',async c=>{const g=await make(),p=path.join(g.w,'version-product');await owned.fs.mkdir(p);for(const n of ['src','lib','package.json'])await owned.fs.cp(path.join(product,n),path.join(p,n),{recursive:true});const alternate=path.join(p,'lib/apply-cli.js'),v=await review(g,alternate),a=await authorization(g,v);await owned.fs.appendFile(path.join(p,'src/safe-apply.ts'),'\n// TEST/COPY version drift\n');await saveBefore(c,g);const x=await apply(g,v,a,{},alternate);await refusal(g,x,/FRESH_FACTS_DIFFER/,c.before);await saveAfter(c,g,x);});
 await tamperCase('patch symlink rejected',async g=>{const p=path.join(g.delivery,'change.patch');await owned.fs.rm(p);await owned.fs.symlink(path.join(g.w,'fixture-raw-diff'),p);});
 await scenario('excluded patch rejected',async c=>{const g=await make();const p=path.join(g.delivery,'change.patch');await owned.fs.writeFile(p,'diff --git a/baseline/.env b/project/.env\nnew file mode 100644\n--- /dev/null\n+++ b/project/.env\n@@ -0,0 +1 @@\n+MUST_NOT_WRITE\n');await saveBefore(c,g);const x=await invoke(g,'review');assert.equal(x.status,'FAIL');assert.match(x.error,/FRESH_PREFLIGHT_REJECTED/);assert.deepEqual(await watch(g),c.before);await saveAfter(c,g,x);});
 // A new directory is deliberately unsupported. Derive a self-consistent fixture so rejection is meaningful.
 await scenario('new parent directory rejected',async c=>{const g=await make(),candidate=path.join(g.candidate,'source'),delivery=path.join(g.delivery,'source');for(const d of [candidate,delivery,path.join(g.w,'patchwork/project')]){await owned.fs.mkdir(path.join(d,'new-dir'));await owned.fs.writeFile(path.join(d,'new-dir/new.txt'),'new\n');}const expected=await manifest(candidate),cid=hash(JSON.stringify(expected)),newCandidate=path.join(g.root,'candidates',cid);await owned.fs.cp(g.candidate,newCandidate,{recursive:true});await json(path.join(newCandidate,'manifest.json'),{candidateId:cid,files:expected});
  const old=g.state.candidateId;for(const p of [path.join(g.root,'run.json'),path.join(g.delivery,'patch-plan.json'),path.join(g.delivery,'report.json'),path.join(g.vd,'report.json'),path.join(g.vd,'plan.json')]){const b=(await fs.readFile(p,'utf8')).split(old).join(cid);await owned.fs.writeFile(p,b);}
  const patch=owned.git(path.join(g.w,'patchwork'),'diff','--no-index','--binary','--no-ext-diff','--no-textconv','--','baseline','project'),state=await read(path.join(g.root,'run.json')),plan=await read(path.join(g.delivery,'patch-plan.json'));state.patch.sha256=hash(patch);state.patch.bytes=Buffer.byteLength(patch);plan.patch=state.patch;plan.expectedFiles=expected;await json(path.join(g.root,'run.json'),state);await json(path.join(g.delivery,'patch-plan.json'),plan);await owned.fs.writeFile(path.join(g.delivery,'change.patch'),patch);await saveBefore(c,g);const x=await invoke(g,'review');assert.equal(x.status,'FAIL');assert.match(x.error,/NEW_PARENT_DIRECTORY_UNSUPPORTED/);assert.deepEqual(await watch(g),c.before);await saveAfter(c,g,x);
 });
 for(const variant of ['new','written','error','signal'])await scenario(variant==='new'?'actual partial writes recover with concurrent new work preserved':variant==='written'?'concurrent modification of written path safe stop':variant==='error'?'actual apply error safe stop':'signal during application safe stop',async c=>{
  const g=await make(),v=await review(g),a=await authorization(g,v);await saveBefore(c,g);const isError=variant==='error';
  const x=await observedApply(g,v,a,isError?async(d,stages)=>stages.includes('"stage":"WRITE_INTENT"')&&!stages.includes('"stage":"WRITE_CONFIRMED"'):receiptTrigger,async d=>{
   if(variant==='new')await owned.fs.writeFile(path.join(g.repo,'CONCURRENT_USER_WORK.txt'),'preserve me\n');
   if(variant==='written')await owned.fs.appendFile(path.join(g.repo,'a.txt'),'CONCURRENT USER WORK\n');
   if(variant==='error')await owned.fs.chmod(g.repo,0o500);
   if(variant==='signal'){const owner=await read(path.join(path.dirname(d),'lock/owner.json'));assert.equal(owner.dir,d);assert.ok(Number.isSafeInteger(owner.pid)&&owner.pid>1);process.kill(owner.pid,'SIGTERM');}
  });
  assert.equal(x.status,'FAIL',JSON.stringify(x));assert.equal(x.writeAttempted,true);assert.equal(x.resources.processesStopped,true);assert.ok(x.recovery);assert.deepEqual(await snapshot(g.root),c.before.records);
  if(variant==='new'){await scenario('repeat consumed authorization after failure',async rc=>{await saveBefore(rc,g);const repeated=await apply(g,v,a);await refusal(g,repeated,/AUTHORIZATION_ALREADY_CONSUMED/,rc.before);await saveAfter(rc,g,repeated);});assert.equal(x.recovery.status,'RECOVERED_CONFIRMED_WRITES');assert.equal(await fs.readFile(path.join(g.repo,'a.txt'),'utf8'),'old\n');assert.equal(await fs.readFile(path.join(g.repo,'CONCURRENT_USER_WORK.txt'),'utf8'),'preserve me\n');}
  if(variant==='written'){assert.equal(x.recovery.status,'MANUAL_TAKEOVER_REQUIRED');assert.match(await fs.readFile(path.join(g.repo,'a.txt'),'utf8'),/CONCURRENT USER WORK/);}
  if(variant==='error'){assert.equal(x.recovery.status,'MANUAL_TAKEOVER_REQUIRED');assert.ok(x.commands.some(k=>k.argv.includes('apply')&&!k.argv.includes('--check')&&(k.exit?.code!==0||k.error)));await owned.fs.chmod(g.repo,0o755);}
  if(variant==='signal')assert.ok(x.commands.every(k=>k.confirmed||k.error));
  const z=await invoke(g,'reverify',['--application',path.dirname(x.reportPath)]);assert.equal(z.status,'FAIL');assert.notEqual(z.exitCode,0);c.failedReverify=z.reportPath;
  await saveAfter(c,g,x);
 });
 await scenario('failed application cannot reverify',async c=>{const g=await make(),v=await review(g),a=await authorization(g,v,x=>x.expiresAt=Date.now()-1),x=await apply(g,v,a);await saveBefore(c,g);const z=await invoke(g,'reverify',['--application',path.dirname(x.reportPath)]);assert.equal(z.status,'FAIL');assert.deepEqual(await watch(g),c.before);await saveAfter(c,g,z);});
 await scenario('simultaneous application lock rejects second caller',async c=>{
  const g=await make(),v=await review(g),a=await authorization(g,v),secondAuth=await authorization(g,v);await saveBefore(c,g);let second;
  const x=await observedApply(g,v,a,async(d,stages)=>stages.includes('"stage":"LOCK_ACQUIRED"'),async()=>{second=await apply(g,v,secondAuth);});
  assert.equal(second.status,'FAIL');assert.equal(second.writeAttempted,false);assert.match(second.error,/EEXIST/);assert.equal(x.status,'APPLIED_FILE_VERIFIED');assert.deepEqual(await manifest(g.repo),g.expected);c.second=second.reportPath;await saveAfter(c,g,x);
 });
 await scenario('preexisting dirty index credentials unplanned and Git history preserved',async c=>{
  const g=await make(true);await owned.fs.writeFile(path.join(g.repo,'.env'),'TEST/COPY DUMMY SECRET DO NOT EXPORT\n');await owned.fs.mkdir(path.join(g.repo,'runtime-data'));await owned.fs.writeFile(path.join(g.repo,'runtime-data/state'),'TEST/COPY excluded state\n');owned.git(g.repo,'update-index','--chmod=+x','keep.txt');
  g.state.inputManifest.gitStatus=owned.git(g.repo,'--no-optional-locks','status','--porcelain=v1','--untracked-files=all');g.state.inputManifest.omissions=['.git','.env','runtime-data'];await json(path.join(g.root,'run.json'),g.state);await json(path.join(g.root,'baseline.json'),{files:g.baseline,input:g.state.inputManifest});await json(path.join(g.delivery,'baseline.json'),g.state.inputManifest);
  const v=await review(g),a=await authorization(g,v);await saveBefore(c,g);const x=await apply(g,v,a);assert.equal(x.status,'APPLIED_FILE_VERIFIED',JSON.stringify(x));const after=await snapshot(g.repo);for(const [p,b]of Object.entries(c.before.target))if(p.startsWith('.git/')||p==='.env'||p.startsWith('runtime-data/')||p==='keep.txt')assert.deepEqual(after[p],b,p);assert.match(owned.git(g.repo,'status','--porcelain=v1'),/M  keep.txt/);assert.deepEqual(await snapshot(g.root),c.before.records);await saveAfter(c,g,x);
 });
 assert.deepEqual([...new Set(summary.cases.map(c=>c.label))].sort(),[...planned].sort());summary.status='PASS';summary.productionAcceptance='PASS';
}catch(e){summary.status=e.pending?'PENDING_EXTERNAL_NATIVE_RUN':'FAIL';summary.error=e.stack??String(e);process.exitCode=e.pending?2:1;}
finally{
 try{assert.deepEqual(await snapshot(product),productBefore);summary.productUnchanged=true;}catch(e){summary.status='FAIL';summary.error=String(e);process.exitCode=1;}
 summary.unexecutedCases=planned.filter(n=>!summary.cases.some(c=>c.label===n&&c.status==='PASS'));summary.endedAt=Date.now();summary.elapsedMs=summary.endedAt-summary.startedAt;await json(path.join(out,'summary.json'),summary);console.log(JSON.stringify({status:summary.status,productionAcceptance:summary.productionAcceptance,passed:summary.cases.filter(c=>c.status==='PASS').length,planned:planned.length,summary:path.join(out,'summary.json')}));
}
