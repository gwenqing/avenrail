import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {commandRunner} from './command-runner.js';
import {copyInput,digest,fileManifest,observeInput,sameFiles} from './project.js';

type Files=Record<string,string>;
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hex=/^[a-f0-9]{64}$/;
const excluded=new Set(['.git','node_modules','.aws','.codex','.agents','runtime-data','evidence','releases','.ssh','.gnupg','.npmrc','.pypirc']);
const omitted=(name:string)=>excluded.has(name)||name==='.env'||name.startsWith('.env.')||/\.(pem|key|p12|pfx)$/.test(name);
const within=(base:string,p:string)=>p===base||p.startsWith(base+path.sep);
const canonical=(value:any):string=>JSON.stringify(value&&typeof value==='object'?Array.isArray(value)?value.map(v=>JSON.parse(canonical(v))):Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(canonical(value[k]))])):value);
const summary=(v:any)=>digest(canonical(v));
function requireFact(ok:unknown,message:string):asserts ok {if(!ok)throw Error(message);}
function id(value:unknown,label:string){requireFact(typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(value)&&value!=='.'&&value!=='..','不安全或缺失 '+label);return value;}
function relative(value:string){requireFact(typeof value==='string'&&value.length>0&&!value.includes('\\')&&!/[\x00-\x1f]/.test(value)&&!path.isAbsolute(value)&&value.split('/').every(p=>p&&p!=='.'&&p!=='..'&&p!=='__proto__'),'不安全清单路径: '+value);return value;}
function files(value:any):Files {requireFact(value&&typeof value==='object'&&!Array.isArray(value),'缺失文件清单');for(const [p,h] of Object.entries(value)){relative(p);requireFact(!p.split('/').some(omitted),'补丁涉及排除范围: '+p);requireFact(typeof h==='string'&&hex.test(h),'无效文件摘要: '+p);}return value;}
// Never resolve a recorded reference outside the one explicit run root.
async function safePath(value:string){requireFact(typeof value==='string'&&path.isAbsolute(value)&&!/[\x00-\x1f\x7f]/.test(value)&&!value.split(path.sep).includes('..'),'需要无逃逸绝对路径');let cursor=path.parse(value).root;for(const component of value.split(path.sep).filter(Boolean)){cursor=path.join(cursor,component);const s=await fs.lstat(cursor);requireFact(!s.isSymbolicLink(),'拒绝符号链接: '+cursor);}return fs.realpath(value);}
async function scan(root:string,skip=false){const omissions:string[]=[];async function walk(dir:string){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);relative(path.relative(root,p));const s=await fs.lstat(p);requireFact(!s.isSymbolicLink(),'拒绝符号链接: '+p);requireFact(s.isDirectory()||s.isFile(),'拒绝特殊文件: '+p);if(skip&&omitted(e.name)){omissions.push(path.relative(root,p));if(e.name==='.git'){requireFact(dir===root,'不支持嵌套 Git 元数据');requireFact(s.isDirectory(),'不支持外部 Git 指针');await walk(p);}else if(s.isDirectory()){requireFact(!['.aws','.codex','.agents','.ssh','.gnupg'].includes(e.name),'排除目录无法安全检查符号链接，拒绝读取其内容: '+p);await walk(p);}continue;}if(s.isDirectory())await walk(p);}}await walk(root);return omissions.sort();}
export function changes(before:Files,after:Files){return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().filter(p=>before[p]!==after[p]).map(p=>({path:p,kind:!Object.hasOwn(before,p)?'ADD':!Object.hasOwn(after,p)?'DELETE':'MODIFY',before:Object.hasOwn(before,p)?before[p]:null,after:Object.hasOwn(after,p)?after[p]:null}));}
function metadata(value:any){requireFact(value&&['NO_GIT','OBSERVED'].includes(value.metadataStatus),'缺失或未知 Git 证据');if(value.metadataStatus==='NO_GIT')requireFact(value.head===null&&value.gitStatus===null,'NO_GIT 绑定不完整');else requireFact(typeof value.head==='string'&&/^[a-f0-9]{40,64}$/.test(value.head)&&typeof value.gitStatus==='string','Git HEAD/状态证据不完整');return {head:value.head,gitStatus:value.gitStatus,metadataStatus:value.metadataStatus};}
function observationChanges(before:any,after:any){return {files:changes(before.files,after.files),metadata:['head','gitStatus','metadataStatus'].filter(k=>before[k]!==after[k]).map(field=>({field,before:before[field],after:after[field]}))};}

export async function preflight(input:{runId:string;dataDir:string;repo:string;argumentError?:string},makeRunner:typeof commandRunner=commandRunner){
 const startedAt=Date.now(),auditId='preflight-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID();
 const report:any={schema:'avenrail-preflight-v1',auditId,startedAt,status:'ERROR',requested:input,executionMode:makeRunner===commandRunner?'PRODUCTION_NATIVE_SANDBOX':'TEST_ONLY_RUNNER',authorization:'未授权、未应用',authorized:false,applied:false,checks:[],blockers:[],commands:[],exclusions:{names:[...excluded],patterns:['.env','.env.*','*.pem','*.key','*.p12','*.pfx'],meaning:'沿用输入复制排除；排除内容不属于交付比较，补丁或清单涉及排除路径则拒绝。Git HEAD/脏状态单独观察。'},limitations:['不重新进行动态验收；核对已封存交付及副本应用结果。','报告和项目文件、CLI 标记、预检通过均不构成用户授权。','前后快照不能证明两次观察之间没有瞬时外部变化；后续应用须重新检查并另行授权。']};
 let audit='',work='',target='',root='',stopped=true,before:any,evidenceBefore:Files|undefined,observeEvidence:(()=>Promise<Files>)|undefined;
 const abort=new AbortController(),cancel=()=>abort.abort();
 process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 const check=async(name:string,fn:()=>Promise<void>)=>{const start=Date.now();try{await fn();report.checks.push({name,status:'PASS',elapsedMs:Date.now()-start});}catch(e){report.checks.push({name,status:'FAIL',reason:String(e),elapsedMs:Date.now()-start});throw e;}};
 const track=(rawRunner:ReturnType<typeof commandRunner>):ReturnType<typeof commandRunner>=>async request=>{const record:any={argv:request.argv,cwd:request.cwd,startedAt:Date.now()};report.commands.push(record);try{const result=await rawRunner(request);Object.assign(record,result);requireFact(result.confirmed&&!result.timedOut&&!result.spawnError,'命令停止未确认、超时或启动失败');return result;}catch(e){record.error=String(e);throw e;}};
 try{
  // Choose an audit location disjoint from the target before writing any bytes.
  let data='';try{target=await safePath(input.repo);}catch(e){report.targetPathError=String(e);try{if(input.repo)target=await fs.realpath(path.resolve(input.repo));}catch{}}
  try{data=await safePath(input.dataDir);}catch(e){report.dataPathError=String(e);}
  report.target=target||null;report.targetPathValidated=!!target&&!report.targetPathError;report.dataDirectory=data||null;
  const bases=[...(data&&!within(target||'\0',data)&&!within(data,target||'\0')?[data]:[]),await fs.realpath(tmpdir())];
  for(const base of [...new Set(bases)].filter(p=>!target||!within(target,p))){try{await safePath(base);audit=await fs.mkdtemp(path.join(base,auditId+'-'));break;}catch(e){report.auditLocationErrors??=[];report.auditLocationErrors.push({base,error:String(e)});}}
  requireFact(audit,'没有目标仓库之外的可写安全审计位置');report.reportPath=path.join(audit,'report.json');report.commandLogDirectory=path.join(audit,'commands');
  await check('arguments-and-paths',async()=>{
   requireFact(!input.argumentError,input.argumentError??'');id(input.runId,'run ID');requireFact(target&&!report.targetPathError,report.targetPathError??'目标路径缺失');requireFact(data&&!report.dataPathError,report.dataPathError??'数据目录缺失');
   requireFact(!within(target,data)&&!within(data,target),'目标与数据目录必须互不包含');
   requireFact(!within(target,product)&&!within(product,target),'产品源码不能作为预检目标');
   root=await safePath(path.join(data,'runs',input.runId));requireFact((await fs.stat(root)).isDirectory(),'运行路径不是目录');report.target=target;report.runRoot=root;
  });
  await check('platform-source-version',async()=>{const manifest=await fileManifest(path.join(product,'src')),runtimeRoot=path.dirname(fileURLToPath(import.meta.url)),runtime=await fileManifest(runtimeRoot);report.platform={sourceVersion:digest(JSON.stringify(manifest)),files:manifest,runtimeDirectory:runtimeRoot,runtimeVersion:digest(JSON.stringify(runtime)),runtimeFiles:runtime};});
  work=await fs.mkdtemp(path.join(audit,'scratch-'));report.temporary={path:work,stopped:true,removed:false};
  const rawRunner=makeRunner({work,logDir:path.join(audit,'commands'),readRoots:[target],deadline:()=>startedAt+120000,signal:abort.signal,onStop:v=>{stopped=v;report.temporary.stopped=v;}});
  const run=track(rawRunner);
  const meta={run,cwd:work};
  const readDigests:Files={};
  const read=async(p:string)=>{await safePath(p);const bytes=await fs.readFile(p);readDigests[path.relative(root,p)]=digest(bytes);return JSON.parse(bytes.toString('utf8'));};
  let state:any,baseline:Files={},expected:Files={},delivery='',patch:Buffer=Buffer.alloc(0);
  await check('run-candidate-verification-delivery-binding',async()=>{
   state=await read(path.join(root,'run.json'));report.binding={runId:state.id,candidateId:state.candidateId,verificationId:state.verificationId,runProductVersions:state.productVersions};
   requireFact(state.id===input.runId&&state.mode==='next'&&state.status==='SUCCESS'&&state.stopConfirmed===true,'需要已确认停止的 Next SUCCESS 运行');
   requireFact(state.root===root,'运行根路径绑定不匹配');
   requireFact(Array.isArray(state.productVersions)&&state.productVersions.length&&state.productVersions.every((v:any)=>v&&typeof v.id==='string'&&hex.test(v.id)),'缺失或未知运行平台源码版本');
   const cid=id(state.candidateId,'candidate ID'),vid=id(state.verificationId,'verification ID');requireFact(hex.test(cid),'未知候选摘要格式');
   // These comparisons do not dereference paths from untrusted records.
   requireFact(state.repo===target&&state.inputManifest?.source===target,'实际目标与运行原仓库绑定不匹配');
   delivery=path.join(root,'delivery-'+vid);requireFact(state.delivery===delivery,'交付路径绑定不匹配或逃逸');await safePath(delivery);
   baseline=files(state.baseline);metadata(state.inputManifest);requireFact(sameFiles(baseline,files(state.inputManifest.files)),'输入和基线清单不一致');
   const savedBaseline=await read(path.join(root,'baseline.json')),deliveredBaseline=await read(path.join(delivery,'baseline.json'));
   requireFact(sameFiles(baseline,files(savedBaseline.files))&&canonical(savedBaseline.input)===canonical(state.inputManifest)&&canonical(deliveredBaseline)===canonical(state.inputManifest),'基线证据绑定不一致');
   const candidate=path.join(root,'candidates',cid),cm=await read(path.join(candidate,'manifest.json'));requireFact(cm.candidateId===cid,'候选 ID 不匹配');expected=files(cm.files);requireFact(digest(JSON.stringify(expected))===cid,'候选清单摘要不匹配');
   await scan(candidate);await scan(delivery);await scan(path.join(root,'baseline-source'));
   requireFact(sameFiles(await fileManifest(path.join(candidate,'source')),expected),'候选实际字节被篡改');requireFact(sameFiles(await fileManifest(path.join(delivery,'source')),expected),'交付实际字节被篡改');requireFact(sameFiles(await fileManifest(path.join(root,'baseline-source')),baseline),'基线实际字节被篡改');
   const dr=await read(path.join(delivery,'report.json')),plan=await read(path.join(delivery,'patch-plan.json'));
   requireFact(dr.candidateId===cid&&dr.originalRequest===state.originalRequest&&sameFiles(files(dr.baseline),baseline),'交付报告绑定不一致');
   const validateVerification=(v:any)=>{requireFact(v?.candidateId===cid&&v.verificationId===vid&&v.status==='PASS'&&v.unchanged===true&&Array.isArray(v.observations)&&v.observations.length,'缺失同候选同验证 PASS 证据');requireFact(v.observations.every((o:any)=>o&&typeof o.check==='string'&&o.check&&['PASS','FAIL','ERROR','INCONCLUSIVE'].includes(o.status)&&(o.required===false||o.status==='PASS')),'存在失败或未知的必要观察');requireFact(v.planRef===path.join(root,'verifications',vid,'plan.json'),'验证计划路径绑定不匹配');};
   validateVerification(state.verification);validateVerification(dr.verification);
   requireFact(typeof state.originalRequest==='string'&&state.originalRequest.trim(),'缺失原始要求绑定');
   const verificationDir=path.join(root,'verifications',vid),sealed=await read(path.join(verificationDir,'report.json')),sealedPlan=await read(path.join(verificationDir,'plan.json')),sealedCoverage=await read(path.join(verificationDir,'coverage.json'));
   requireFact(canonical(sealed)===canonical(state.verification)&&sealedPlan.candidateId===cid&&Array.isArray(sealedPlan.checks)&&sealedPlan.checks.length,'封存验证报告或计划绑定缺失/不一致');
   requireFact(new Set(sealedPlan.checks.map((c:any)=>c.id)).size===sealedPlan.checks.length&&sealedPlan.checks.every((c:any)=>typeof c.id==='string'&&c.id&&typeof c.required==='boolean'&&['command','http','browser','semantic'].includes(c.method)&&sealed.observations.filter((o:any)=>o.check===c.id).length===1&&sealed.observations.some((o:any)=>o.check===c.id&&o.method===c.method&&o.required===c.required)),'封存计划与实际观察的检查/必要性/方法绑定缺失或不一致');
   // Real Next reports append runtime platform observations to planned checks.
   // Reject unplanned command/semantic observations without rejecting that existing format.
   const runtimeObservations=sealed.observations.filter((o:any)=>!sealedPlan.checks.some((c:any)=>c.id===o.check));
   requireFact(runtimeObservations.every((o:any)=>o.method==='platform'),'封存报告存在计划外观察');
   const validatePlatform=(observations:any[],sealedRuntime=false)=>{
    const names=['candidate-source-integrity','access-boundary','baseline-observation','original-input-integrity','patch-application'];
    requireFact(Array.isArray(observations)&&observations.every((o:any)=>o&&names.includes(o.check)&&o.status==='PASS'&&(o.method===undefined||o.method==='platform')),'未知或失败的平台观察');
    for(const name of names){const entries=observations.filter((o:any)=>o.check===name);
     // Verification has one initial input observation (baselineRef) and one preparation observation.
     const originalPair=sealedRuntime&&name==='original-input-integrity'&&entries.length===2&&entries.filter((o:any)=>o.baselineRef===path.join(root,'baseline.json')).length===1;
     requireFact(entries.length<=1||originalPair,'重复或冲突的平台观察: '+name);
    }
    for(const o of observations){
     if(Object.hasOwn(o,'candidateId'))requireFact(o.candidateId===cid,'平台观察候选绑定不一致');
     if(Object.hasOwn(o,'verificationId'))requireFact(o.verificationId===vid,'平台观察验证绑定不一致');
     if(Object.hasOwn(o,'baselineRef'))requireFact(o.baselineRef===path.join(root,'baseline.json'),'平台观察基线路径不一致');
     if(o.check==='candidate-source-integrity'&&Object.hasOwn(o,'actualFiles'))requireFact(sameFiles(files(o.actualFiles),expected),'平台候选文件证据不一致');
     if(o.check==='original-input-integrity'&&Object.hasOwn(o,'actual'))requireFact(sameFiles(files(o.actual?.files),baseline)&&canonical(metadata(o.actual))===canonical(metadata(state.inputManifest)),'平台原输入证据不一致');
     if(o.check==='patch-application'){
      if(Object.hasOwn(o,'files'))requireFact(sameFiles(files(o.files),expected),'平台补丁结果证据不一致');
      if(Object.hasOwn(o,'actual'))requireFact(o.actual?.exit?.code===0&&o.actual.confirmed===true&&o.actual.closed===true&&o.actual.groupActive===false&&!o.actual.timedOut&&!o.actual.spawnError,'平台补丁命令证据不一致');
     }
     if(o.check==='access-boundary'&&Object.hasOwn(o,'actual'))requireFact(o.actual?.outsideReadDenied===true&&o.actual.outsideWriteDenied===true,'平台边界证据不一致');
    }
   };
   validatePlatform(runtimeObservations,true);
   requireFact(canonical({...dr.verification,observations:[]})===canonical({...state.verification,observations:[]}), '交付和运行验证头部不一致');
   requireFact(sealedCoverage.accepted===true&&Array.isArray(sealedCoverage.rejects)&&sealedCoverage.rejects.length===0&&canonical(sealedCoverage.review)===canonical(dr.coverage),'封存覆盖接受证据缺失/不一致');
   requireFact(canonical(dr.verification.observations.slice(0,state.verification.observations.length))===canonical(state.verification.observations),'交付和运行验证记录不一致');
   requireFact(canonical(dr.coverage)===canonical(state.coverage)&&dr.coverage?.complete===true&&Array.isArray(dr.coverage.requirements)&&dr.coverage.requirements.length&&dr.coverage.requirements.every((r:any)=>r.verdict==='PASS')&&Array.isArray(dr.coverage.unverified)&&dr.coverage.unverified.every((r:any)=>r.required===false)&&Array.isArray(dr.coverage.conflicts)&&dr.coverage.conflicts.length===0,'覆盖审查缺失、不完整或有冲突');
   const platform=await read(path.join(delivery,'platform-observations.json'));requireFact(Array.isArray(platform)&&platform.length&&platform.every((o:any)=>o.status==='PASS'),'缺失交付平台观察');
   validatePlatform(platform);
   requireFact(canonical(dr.verification.observations.slice(state.verification.observations.length))===canonical(platform),'交付平台观察不一致');
   for(const name of ['candidate-source-integrity','original-input-integrity','patch-application'])requireFact(platform.some((o:any)=>o.check===name&&o.status==='PASS'),'缺失历史交付证据: '+name);
   requireFact(plan.candidateId===cid&&sameFiles(files(plan.baseline),baseline)&&sameFiles(files(plan.expectedFiles),expected),'补丁计划绑定不一致');
   patch=await fs.readFile(path.join(delivery,'change.patch'));requireFact(state.patch&&Number.isSafeInteger(state.patch.bytes)&&state.patch.bytes===patch.length&&state.patch.sha256===digest(patch)&&canonical(state.patch)===canonical(plan.patch),'补丁字节或摘要被篡改');
   report.artifacts={run:digest(await fs.readFile(path.join(root,'run.json'))),deliveryReport:digest(await fs.readFile(path.join(delivery,'report.json'))),deliveryFiles:expected,deliveryDigest:summary(expected),patch:{bytes:patch.length,sha256:digest(patch)},baselineFiles:baseline,baselineDigest:summary(baseline),baselineMetadata:metadata(state.inputManifest)};
   report.plan={authorization:'未授权、未应用',target,runId:state.id,candidateId:cid,verificationId:vid,delivery,deliveryDigest:summary(expected),patchSha256:digest(patch),baselineDigest:summary(baseline),baselineMetadata:metadata(state.inputManifest),changes:changes(baseline,expected),changeDigest:summary(changes(baseline,expected)),requires:'用户审阅后另行授权，授权须绑定本计划摘要及目标；本命令不提供真实应用功能。'};
   // Audit all relevant bytes before and after; no logs are written under this root.
   observeEvidence=evidenceManifest;evidenceBefore=await evidenceManifest();report.evidenceBefore=evidenceBefore;
   Object.assign(report.plan,{runSha256:report.artifacts.run,deliveryReportSha256:report.artifacts.deliveryReport,evidenceDigest:summary(evidenceBefore),platformSourceVersion:report.platform.sourceVersion,platformRuntimeVersion:report.platform.runtimeVersion});report.plan.bindingDigest=summary(report.plan);
   requireFact(Object.entries(readDigests).every(([p,h])=>evidenceBefore![p]===h),'读取期间记录文件变化');
   requireFact(evidenceBefore[path.relative(root,path.join(delivery,'change.patch'))]===digest(patch),'读取期间补丁变化');
   for(const [base,expectedFiles] of [[path.join('candidates',cid,'source'),expected],[path.join(path.basename(delivery),'source'),expected],['baseline-source',baseline]] as const){const actual=Object.fromEntries(Object.entries(evidenceBefore).filter(([p])=>p.startsWith(base+'/')).map(([p,h])=>[p.slice(base.length+1),h]));requireFact(sameFiles(actual,expectedFiles),'读取期间源码变化: '+base);}
  });
  async function evidenceManifest(){const result:Files={};for(const name of ['run.json','baseline.json'])result[name]=digest(await fs.readFile(await safePath(path.join(root,name))));for(const name of ['baseline-source',path.join('candidates',state.candidateId),path.join('verifications',state.verificationId),path.basename(delivery)]){await safePath(path.join(root,name));await scan(path.join(root,name));for(const [p,h] of Object.entries(await fileManifest(path.join(root,name))))result[name+'/'+p]=h;}return result;}
  await check('current-target-observation',async()=>{report.exclusions.actual=await scan(target,true);before=await observeInput(target,meta);report.originalBefore=before;report.currentChanges=observationChanges(state.inputManifest,before);metadata(before);requireFact(!report.currentChanges.files.length&&!report.currentChanges.metadata.length,'当前目标相对原始基线已变化: '+canonical(report.currentChanges));});
  await check('copy-actual-target',async()=>{const copied=await copyInput(target,path.join(work,'target'),meta);requireFact(sameFiles(copied.files,before.files)&&canonical(metadata(copied))===canonical(metadata(before)),'实际目标复制期间变化');report.copied={files:copied.files,omissions:copied.omissions};await scan(path.join(work,'target'));});
  await check('git-apply-check-and-apply-copy',async()=>{
   const pp=path.join(work,'change.patch');await fs.writeFile(pp,patch,{flag:'wx'});const cwd=path.join(work,'target');
   for(const args of [['--check'],[]]){const r=await run({argv:['git','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','apply','--no-index','--allow-empty','-p2',...args,pp],cwd,timeoutMs:30000,maxOutputBytes:8*1024*1024});requireFact(r.exit.code===0,'副本 git apply '+args.join(' ')+' 失败: '+r.stderr);if(args.length)report.temporary.patchCheckPassed=true;else report.temporary.patchApplied=true;}
  });
  await check('applied-copy-file-comparison',async()=>{await scan(path.join(work,'target'));const actual=await fileManifest(path.join(work,'target'));report.appliedCopy={files:actual,changes:changes(expected,actual)};requireFact(sameFiles(actual,expected),'副本应用后与已验收交付逐文件不一致');});
  report.status='PASS';
  // Keep final observations inside the try, while runner and evidence closures exist.
  await finalObservations();
  async function finalObservations(){await check('original-input-unchanged',async()=>{await safePath(target);await scan(target,true);const after=await observeInput(target,meta);metadata(after);report.originalAfter=after;report.duringPreflightChanges=observationChanges(before,after);requireFact(!report.duringPreflightChanges.files.length&&!report.duringPreflightChanges.metadata.length,'预检期间原仓库变化');});await check('delivery-inputs-unchanged',async()=>{report.evidenceAfter=await evidenceManifest();requireFact(sameFiles(evidenceBefore!,report.evidenceAfter),'预检期间交付输入发生变化');});}
 }catch(e){report.status=report.checks.some((c:any)=>c.status==='FAIL')?'FAIL':'ERROR';report.blockers.push(String(e));}
 finally{
  // On failure, still reobserve anything that was successfully observed initially.
  if(stopped&&before&&!report.originalAfter&&work){try{const runner=makeRunner({work,logDir:path.join(audit,'commands'),readRoots:[target],deadline:()=>Date.now()+10000,signal:new AbortController().signal,onStop:v=>{stopped=v;}});const run=track(runner);await safePath(target);await scan(target,true);const after=await observeInput(target,{run,cwd:work});report.originalAfter=after;metadata(after);report.duringPreflightChanges=observationChanges(before,after);const ok=!report.duringPreflightChanges.files.length&&!report.duringPreflightChanges.metadata.length;report.checks.push({name:'original-input-unchanged',status:ok?'PASS':'FAIL'});if(!ok)report.blockers.push('失败后观察到原仓库变化');}catch(e){report.checks.push({name:'original-input-unchanged',status:'ERROR',reason:String(e)});report.blockers.push(String(e));}}
  if(evidenceBefore&&observeEvidence&&!report.evidenceAfter){try{report.evidenceAfter=await observeEvidence();const ok=sameFiles(evidenceBefore,report.evidenceAfter);report.checks.push({name:'delivery-inputs-unchanged',status:ok?'PASS':'FAIL'});if(!ok)report.blockers.push('失败后交付输入变化');}catch(e){report.checks.push({name:'delivery-inputs-unchanged',status:'ERROR',reason:String(e)});report.blockers.push(String(e));}}
  if(work){report.temporary.stopped=stopped;try{requireFact(stopped,'临时命令资源停止未确认');await fs.rm(work,{recursive:true,force:true});report.temporary.removed=true;report.checks.push({name:'temporary-resources-stopped-and-removed',status:'PASS'});}catch(e){report.status='ERROR';report.blockers.push(String(e));report.checks.push({name:'temporary-resources-stopped-and-removed',status:'ERROR',reason:String(e)});}}
  for(const name of ['arguments-and-paths','platform-source-version','run-candidate-verification-delivery-binding','current-target-observation','copy-actual-target','git-apply-check-and-apply-copy','applied-copy-file-comparison','original-input-unchanged','delivery-inputs-unchanged'])if(!report.checks.some((c:any)=>c.name===name))report.checks.push({name,status:'ERROR',reason:'前置失败，未取得证据'});
  if(report.checks.some((c:any)=>c.status!=='PASS')&&report.status==='PASS')report.status='FAIL';
  report.readOnly={targetWriteRequested:false,patchAppliedToOriginal:false,appliedOnlyToTemporaryCopy:report.temporary?.patchApplied===true,originalBeforeAfterConfirmed:report.checks.some((c:any)=>c.name==='original-input-unchanged'&&c.status==='PASS'),deliveryBeforeAfterConfirmed:report.checks.some((c:any)=>c.name==='delivery-inputs-unchanged'&&c.status==='PASS')};
  if(audit){try{report.commandLogManifest=await fileManifest(path.join(audit,'commands'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'){report.status='ERROR';report.blockers.push('命令日志核对失败: '+String(e));}}}
  report.endedAt=Date.now();report.elapsedMs=report.endedAt-startedAt;report.exitCode=report.status==='PASS'?0:3;
  process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);
  if(audit){try{await fs.writeFile(path.join(audit,'PLAN.md'),'# 交付补丁预检\n\n未授权、未应用。状态：'+report.status+'\n\n```json\n'+JSON.stringify(report.plan??{blockers:report.blockers},null,2)+'\n```\n',{flag:'wx'});}catch(e){report.status='ERROR';report.exitCode=4;report.blockers.push('计划保存失败: '+String(e));}
   try{await fs.writeFile(report.reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'});}catch(e){report.status='ERROR';report.exitCode=4;report.blockers.push('审计保存失败: '+String(e));}}
 }
 return report;
}
