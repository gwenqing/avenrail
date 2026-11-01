#!/usr/bin/env node
// Independent acceptance driver. Default path ALWAYS launches the production CLI.
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {fs,hash,manifest,snapshot,sum,within,read,options,absoluteDirectory,ownedFixture,command} from './support.mjs';
import {fixtureFactory} from './fixtures.mjs';
import {matrix} from './cases.mjs';

if(process.argv.includes('--help')){
 console.log('node acceptance/preflight-acceptance.mjs --cli /absolute/product/lib/cli.js --output-parent /absolute/existing/temp [--node /absolute/node] [--mode native|adapter]\n默认 native；adapter 仅测试 API，不构成生产原生验收。每次创建带 UUID 标记的新目录，保留夹具、报告和原始输出。退出 0=该模式矩阵通过，1=验收失败，2=PENDING_EXTERNAL_NATIVE_RUN。');
 process.exit(0);
}
const opt=options(process.argv.slice(2),['--cli','--output-parent','--node','--mode']);
assert.ok(opt['--cli']&&path.isAbsolute(opt['--cli']),'必须明确提供 --cli 绝对路径');
const cli=await fs.realpath(opt['--cli']),product=path.dirname(path.dirname(cli));
assert.equal(path.basename(cli),'cli.js');assert.equal(path.basename(path.dirname(cli)),'lib');
await fs.access(path.join(product,'src','preflight.ts'));
const parent=await absoluteDirectory(opt['--output-parent']);
assert.ok(!within(product,parent)&&!within(parent,product),'输出父目录与产品源码必须互不包含');
const node=opt['--node']??process.execPath;assert.ok(path.isAbsolute(node));
const mode=opt['--mode']??'native';assert.ok(['native','adapter'].includes(mode));
// Do not inherit credentials, NODE_OPTIONS, Git config, or loader hooks.
const env={PATH:path.dirname(node)+':/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
const owned=await ownedFixture(parent,env),out=owned.root;
env.HOME=path.join(out,'home');env.TMPDIR=path.join(out,'tmp');
await owned.fs.mkdir(env.HOME);await owned.fs.mkdir(env.TMPDIR);
const {fixture,patch,json}=fixtureFactory(owned);
const summary={schema:'independent-preflight-acceptance-v1',mode,cli,node,output:out,startedAt:Date.now(),status:'RUNNING',productionAcceptance:'PENDING_EXTERNAL_NATIVE_RUN',cases:[],scope:'OWNED_FIXTURES_ONLY; NOT_REAL_CAD_PREFLIGHT',provenance:'previous-acceptance-evidence/plan.json: independent-preflight-copy-matrix + compiled-cli-native-readonly'};
summary.plannedCases=[];
await matrix({scenario:async label=>summary.plannedCases.push(label)});
console.log('ACCEPTANCE_OUTPUT '+out);
await json(path.join(out,'summary.json'),summary);
const productBefore=await snapshot(product);await json(path.join(out,'product.before.json'),productBefore);
let preflight;
if(mode==='adapter')({preflight}=await import(pathToFileURL(path.join(product,'lib','preflight.js')).href));
let sequence=0;
const usedReports=new Set();
function sandboxBlocked(r){return r?.commands?.some(c=>/sandbox-exec: sandbox_apply: Operation not permitted/.test(c.stderr??''));}
const stage=(r,n)=>r.checks.find(c=>c.name===n);

async function audit(r,f,proc){
 assert.equal(r.schema,'avenrail-preflight-v1');
 assert.equal(r.executionMode,mode==='native'?'PRODUCTION_NATIVE_SANDBOX':'TEST_ONLY_RUNNER');
 assert.equal(r.authorized,false);assert.equal(r.applied,false);assert.match(r.authorization,/未授权、未应用/);
 assert.ok(r.reportPath&&within(out,r.reportPath)&&!within(f.repo,r.reportPath),'report must stay inside owned output, outside target');
 assert.ok(!usedReports.has(r.auditId),'audit collision');usedReports.add(r.auditId);
 assert.deepEqual(await read(r.reportPath),JSON.parse(JSON.stringify(r)),'stdout and persisted report disagree');
 assert.match(await fs.readFile(path.join(path.dirname(r.reportPath),'PLAN.md'),'utf8'),/未授权、未应用/);
 assert.ok(Number.isFinite(r.elapsedMs)&&r.elapsedMs>=0&&r.endedAt>=r.startedAt);
 assert.ok(r.checks.length&&r.checks.every(c=>['PASS','FAIL','ERROR'].includes(c.status)));
 assert.equal(proc.exit.code,r.exitCode);assert.equal(proc.exit.signal,null);assert.equal(proc.timedOut,false);assert.equal(proc.confirmed,true);assert.ok(!proc.spawnError);
 if(r.temporary){assert.equal(r.temporary.stopped,true);assert.equal(r.temporary.removed,true);await assert.rejects(fs.lstat(r.temporary.path),{code:'ENOENT'});}
 for(const c of r.commands){
  assert.ok(within(out,c.cwd)&&!within(f.repo,c.cwd),'command must run in owned copy');
  assert.equal(c.confirmed,true);assert.equal(c.closed,true);assert.equal(c.groupActive,false);
  assert.equal(c.timedOut,false);assert.ok(!c.spawnError&&!c.error,'command infrastructure failure');
  if(mode==='native'){assert.ok(c.sandboxArgv?.[0]==='sandbox');assert.ok(c.sandboxArgv.includes('--include-managed-config'));}
  for(const [field,text]of [['stdoutFile','stdout'],['stderrFile','stderr']]){
   assert.ok(c[field]&&within(out,c[field])&&!within(f.repo,c[field]));
   const bytes=await fs.readFile(c[field]);assert.equal(bytes.toString('utf8'),c[text]);
   assert.equal(r.commandLogManifest[path.relative(r.commandLogDirectory,c[field])],hash(bytes));
  }
 }
}

async function watch(f){
 const roots={target:f.repo,records:f.root,sentinel:path.join(f.w,'DO_NOT_FOLLOW')};
 if(path.isAbsolute(f.input.repo)&&f.input.repo!==f.repo){try{if(!(await fs.lstat(f.input.repo)).isSymbolicLink())roots.requestedTarget=f.input.repo;}catch(e){if(e.code!=='ENOENT')throw e;}}
 return Object.fromEntries(await Promise.all(Object.entries(roots).map(async([k,p])=>[k,await snapshot(p)])));
}
function refusal(r,label){
 assert.equal(r.status,'FAIL',JSON.stringify(r.blockers));assert.equal(r.exitCode,3);
 assert.ok(r.blockers.length&&r.checks.some(c=>c.status==='FAIL'));
 // Environment/startup errors cannot masquerade as a security rejection.
 assert.ok(!sandboxBlocked(r),'sandbox failure is pending, not a rejection');
 const allowed=label.startsWith('current ')||label.startsWith('metadata ')?['current-target-observation']:label.startsWith('CLI ')||['target mismatch','run traversal','relative target','link ancestor'].includes(label)?['arguments-and-paths','run-candidate-verification-delivery-binding']:label.startsWith('unsafe link ')?['run-candidate-verification-delivery-binding','current-target-observation']:label.includes('patch')?['run-candidate-verification-delivery-binding','git-apply-check-and-apply-copy','applied-copy-file-comparison']:['run-candidate-verification-delivery-binding'];
 assert.ok(r.checks.some(c=>allowed.includes(c.name)&&c.status==='FAIL'),'unrelated failure cannot satisfy '+label);
}
async function accepted(r,f){
 assert.equal(r.status,'PASS',JSON.stringify(r.blockers));assert.equal(r.exitCode,0);assert.ok(r.checks.every(c=>c.status==='PASS'));
 assert.deepEqual(r.originalBefore.files,f.baseline);assert.deepEqual(r.originalAfter.files,f.baseline);
 assert.deepEqual(r.copied.files,f.baseline);assert.deepEqual(r.appliedCopy.files,f.expected);
 assert.deepEqual(r.plan.changes.map(c=>[c.path,c.kind]),[['a.txt','MODIFY'],['add.txt','ADD'],['delete.txt','DELETE']]);
 assert.deepEqual(r.commands.filter(c=>c.argv.includes('apply')).map(c=>[c.argv.includes('--check'),c.exit.code]),[[true,0],[false,0]]);
 assert.equal(r.readOnly.originalBeforeAfterConfirmed,true);assert.equal(r.readOnly.deliveryBeforeAfterConfirmed,true);
 assert.equal(r.readOnly.appliedOnlyToTemporaryCopy,true);assert.equal(r.readOnly.patchAppliedToOriginal,false);
 assert.equal(r.plan.target,f.repo);assert.equal(r.binding.runId,f.runId);assert.equal(r.binding.candidateId,f.state.candidateId);assert.equal(r.binding.verificationId,f.state.verificationId);
 assert.equal(r.plan.patchSha256,hash(f.patchBytes));assert.equal(r.plan.deliveryDigest,sum(f.expected));assert.equal(r.plan.baselineDigest,sum(f.baseline));
 assert.equal(r.plan.changeDigest,sum(r.plan.changes));assert.deepEqual(r.evidenceBefore,r.evidenceAfter);assert.equal(r.plan.evidenceDigest,sum(r.evidenceBefore));
 const p={...r.plan};delete p.bindingDigest;assert.equal(r.plan.bindingDigest,sum(p));
 assert.equal(r.platform.sourceVersion,hash(JSON.stringify(await manifest(path.join(product,'src')))));
 assert.equal(r.platform.runtimeVersion,hash(JSON.stringify(await manifest(path.join(product,'lib')))));
}

async function scenario(label,mutate=async()=>{},pass=false,withGit=false,verify=async()=>{}){
 const id=String(++sequence).padStart(3,'0'),resultDir=path.join(out,'results',id);
 await owned.fs.mkdir(resultDir,{recursive:true});
 const result={id,label,expected:pass?'PASS':'REJECT',status:'RUNNING'};summary.cases.push(result);
 let f,before,report;
 try{
  f=await fixture(withGit);result.fixture=f.w;
  await owned.fs.mkdir(path.join(f.w,'DO_NOT_FOLLOW'));await owned.fs.writeFile(path.join(f.w,'DO_NOT_FOLLOW','sentinel.txt'),'must remain unchanged\n');
  await mutate(f);before=await watch(f);await json(path.join(resultDir,'inputs.before.json'),before);
  const argv=[node,cli,'preflight',...(f.cliArgs??[f.input.runId,'--data-dir',f.input.dataDir,'--repo',f.input.repo])];
  let proc;
  // CLI argument cases still use the real CLI in adapter mode; they refuse before sandbox startup.
  if(mode==='native'||f.cliArgs){
   proc=await command(argv,product,env,path.join(resultDir,'process'));
   report=JSON.parse(proc.stdout);
  }else{
   const adapter=ctx=>async req=>{
    assert.equal(req.argv[0],'git');assert.ok(within(ctx.work,req.cwd));
    ctx.onStop(false);
    const r=await command(req.argv,req.cwd,{...env,HOME:ctx.work,TMPDIR:ctx.work},path.join(ctx.logDir,String(sequence)+'-'+String(Date.now())+'-'+hash(JSON.stringify(req.argv)).slice(0,10)),Math.min(req.timeoutMs,30000));
    ctx.onStop(r.confirmed);return {...r,testAdapter:true};
   };
   report=await preflight(f.input,adapter);
   proc={exit:{code:report.exitCode,signal:null},confirmed:true,timedOut:false};
   await json(path.join(resultDir,'adapter-invocation.json'),{input:f.input,execution:'TEST_ONLY_RUNNER',result:report});
  }
  await json(path.join(resultDir,'report-copy.json'),report);
  // Independently compare every target byte, mode, .git file and record on both paths,
  // even if the product rejected too early to establish its own before snapshot.
  const after=await watch(f);await json(path.join(resultDir,'inputs.after.json'),after);
  assert.deepEqual(after,before,'original inputs changed');result.inputsUnchanged=true;
  if(f.cliArgs&&mode==='adapter'){
   // This path is genuinely production CLI; do not relabel its report as adapter.
   assert.equal(report.executionMode,'PRODUCTION_NATIVE_SANDBOX');
   assert.equal(proc.exit.code,3);assert.equal(proc.confirmed,true);assert.equal(proc.timedOut,false);assert.equal(proc.exit.signal,null);
   assert.ok(within(out,report.reportPath));assert.deepEqual(await read(report.reportPath),report);
   assert.equal(report.authorized,false);assert.equal(report.applied,false);refusal(report,label);
  }else{
   await audit(report,f,proc);
   if(pass&&mode==='native'&&sandboxBlocked(report)){
    result.status='PENDING_EXTERNAL_NATIVE_RUN';result.report=report.reportPath;
    throw Object.assign(Error('Product native sandbox cannot start inside this environment; preserved actual failure, no fallback.'),{pendingNative:true});
   }
   if(pass)await accepted(report,f);else refusal(report,label);
  }
  await verify(report,f);result.report=report.reportPath;result.rejectionStage=pass?null:report.checks.find(c=>c.status==='FAIL')?.name;
  result.status='PASS';console.log('CASE_OK '+id+' '+label);
 }catch(e){
  result.status=e.pendingNative?'PENDING_EXTERNAL_NATIVE_RUN':'FAIL';result.error=e.stack??String(e);
  // Preserve after-state even when parsing, command startup or an assertion failed.
  if(f&&before){try{const after=await watch(f);await json(path.join(resultDir,'inputs.after.json'),after);result.inputsUnchanged=JSON.stringify(after)===JSON.stringify(before);}catch(x){result.afterSnapshotError=String(x);}}
  throw e;
 }finally{await json(path.join(resultDir,'result.json'),result);await json(path.join(out,'summary.json'),summary);}
}

try{
 await matrix({scenario,fs:owned.fs,json,read,git:owned.git,patch});
 // Local reference bytes only; never dereference the historical absolute paths.
 const ref=path.join(product,'real-delivery-reference'),s=await read(path.join(ref,'run.json'));
 assert.match(s.candidateId,/^[a-f0-9]{64}$/);assert.match(s.verificationId,/^[a-zA-Z0-9._-]+$/);
 const d=path.join(ref,'delivery-'+s.verificationId),cm=await read(path.join(ref,'candidates',s.candidateId,'manifest.json')),pp=await read(path.join(d,'patch-plan.json'));
 assert.equal(hash(await fs.readFile(path.join(d,'change.patch'))),s.patch.sha256);assert.equal(hash(JSON.stringify(cm.files)),s.candidateId);
 assert.deepEqual(await manifest(path.join(ref,'candidates',s.candidateId,'source')),cm.files);assert.deepEqual(await manifest(path.join(d,'source')),cm.files);
 assert.deepEqual(pp.expectedFiles,cm.files);assert.deepEqual(pp.baseline,s.baseline);assert.equal(s.repo,s.inputManifest.source);
 summary.referenceStructure='PASS_LOCAL_BYTES_ONLY';summary.status=mode==='native'?'PASS':'PASS_TEST_ONLY_RUNNER';
 summary.productionAcceptance=mode==='native'?'PASS':'PENDING_EXTERNAL_NATIVE_RUN';
}catch(e){summary.status=e.pendingNative?'PENDING_EXTERNAL_NATIVE_RUN':'FAIL';summary.error=e.stack??String(e);process.exitCode=e.pendingNative?2:1;}
finally{
 try{const after=await snapshot(product);await json(path.join(out,'product.after.json'),after);assert.deepEqual(after,productBefore,'product source input changed');summary.productUnchanged=true;}
 catch(e){summary.status='FAIL';summary.productUnchanged=false;summary.error=String(e);process.exitCode=1;}
 summary.endedAt=Date.now();summary.executedCases=summary.cases.length;
 summary.notRun=summary.plannedCases.slice(summary.executedCases);
 await json(path.join(out,'summary.json'),summary);
 console.log(JSON.stringify({status:summary.status,productionAcceptance:summary.productionAcceptance,executedCases:summary.executedCases,summary:path.join(out,'summary.json')}));
}
