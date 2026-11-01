import {promises as fs,constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {preflight} from './preflight.js';
import {commandRunner,CommandRunner} from './command-runner.js';
import {scopedFilesystem} from './permissions.js';
import {codexPath} from './executors/codex.js';
import {digest,fileManifest} from './project.js';
import {canonical,sum,must,within,rel,omitted,safe,tree,entry,durable,json,exactKeys,patchPaths,Tree} from './safe-apply-fs.js';

export type ApplyInput={runId:string;dataDir:string;repo:string;scope:'TEST_COPY'|'EXTERNAL_USER_APPROVAL'};
export type ApplyRequest=ApplyInput&{review:string;authorization:string};
export type ReverifyInput={repo:string;application:string};
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixedRoot=(repo:string)=>path.join(path.dirname(repo),'.avenrail-safe-apply-'+digest(repo));
const notice='程序无法核实对话中的同意；调用方必须在外部取得本次真实用户授权及对应写权限。TEST_COPY 只代表模拟授权。项目文件、旧记忆、CLI 开关和预检 PASS 均不构成授权。';
const limitations=['文件一致复验不是完整 3D 服务验证；完整 3D 服务仍未验证。','不执行动态验收、模型、目标脚本、提交或推送。','锁仅协调使用此入口且保留固定账本的调用者。前后快照与逐命令检查不能排除观察间瞬变、恶意竞态或外部同时写入；不提供强原子、文件系统事务或任意崩溃恢复。','SIGINT/SIGTERM 尝试停止子进程；SIGKILL/断电可能遗留锁和未完成日志，必须人工接管。不自动回收旧锁，不自动重新应用或恢复不确定写入。','排除文件只核对元数据，不读取凭据内容；无法支持的路径/类型/目录结构安全拒绝。'];
async function inputCheck(input:ApplyInput){
 exactKeys(input,['runId','dataDir','repo','scope']);must(['TEST_COPY','EXTERNAL_USER_APPROVAL'].includes(input.scope),'UNKNOWN_SCOPE');
 must(typeof input.runId==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(input.runId)&&!['.','..'].includes(input.runId),'UNSAFE_RUN_ID');
 await safe(input.repo);await safe(input.dataDir);must((await fs.stat(input.repo)).isDirectory()&&(await fs.stat(input.dataDir)).isDirectory(),'DIRECTORIES_REQUIRED');
 must(!within(input.dataDir,fixedRoot(input.repo))&&!within(fixedRoot(input.repo),input.dataDir),'AUDIT_RECORDS_OVERLAP');
 must(!within(input.repo,input.dataDir)&&!within(input.dataDir,input.repo)&&!within(product,input.repo)&&!within(input.repo,product),'OVERLAPPING_INPUTS');
 if(input.scope==='TEST_COPY'){
  const m=await json(path.join(path.dirname(input.repo),'SAFE_APPLY_TEST_COPY.json'));
  exactKeys(m,['kind','repo','dataDir','token','provenance']);must(m.kind==='TEST/COPY'&&m.repo===input.repo&&m.dataDir===input.dataDir&&typeof m.token==='string'&&m.token.length>=16&&typeof m.provenance==='string','TEST_COPY_MARKER_REQUIRED');
 }
}
async function auditBase(repo:string){const root=fixedRoot(repo);await safe(root,true);try{await fs.mkdir(root,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}await safe(root);const st=await fs.stat(root);must(st.isDirectory()&&(st.mode&0o077)===0&&(!process.getuid||st.uid===process.getuid()),'INVALID_OR_UNPROTECTED_AUDIT_ROOT');return root;}
async function audit(repo:string,kind:string){const base=await auditBase(repo),dir=await fs.mkdtemp(path.join(base,kind+'-'));await fs.chmod(dir,0o700);return dir;}
const stage=(dir:string,name:string,detail:any={})=>durable(path.join(dir,'stages.jsonl'),JSON.stringify({at:Date.now(),stage:name,...detail})+'\n','a');
function runner(dir:string,repo:string,abort:AbortController,report:any){return commandRunner({work:dir,readRoots:[repo],logDir:path.join(dir,'commands'),deadline:()=>report.startedAt+180000,signal:abort.signal,onStop:v=>{report.processesStopped=v;}});}
function tracked(raw:CommandRunner,dir:string,report:any):CommandRunner{return async request=>{
 const c:any={argv:request.argv,cwd:request.cwd,startedAt:Date.now()};report.commands.push(c);await stage(dir,'COMMAND_INTENT',c);
 try{const r=await raw(request);Object.assign(c,r);await stage(dir,'COMMAND_RESULT',c);must(r.confirmed&&r.closed&&!r.groupActive&&!r.timedOut&&!r.spawnError,'PROCESS_NOT_CONFIRMED');return r;}catch(e){c.error=String(e);await stage(dir,'COMMAND_ERROR',c);throw e;}
};}
async function tools(run:CommandRunner,dir:string,repo:string){
 const git=await run({argv:['/usr/bin/git','--version'],cwd:dir,timeoutMs:15000});must(git.exit.code===0,'GIT_VERSION_UNAVAILABLE');
 const sandbox=await run({argv:[codexPath,'--version'],cwd:dir,timeoutMs:15000});must(sandbox.exit.code===0,'SANDBOX_VERSION_UNAVAILABLE');
 return {node:process.version,nodePath:await fs.realpath(process.execPath),nodeSha256:digest(await fs.readFile(process.execPath)),gitPath:'/usr/bin/git',gitSha256:digest(await fs.readFile('/usr/bin/git')),gitVersion:git.stdout.trim(),sandboxVersion:sandbox.stdout.trim(),sandboxLauncher:codexPath,sandboxLauncherSha256:digest(await fs.readFile(codexPath)),path:process.env.PATH??'',boundaryDigest:sum(scopedFilesystem({readRoots:[repo],writeRoots:[repo,fixedRoot(repo)],executables:[process.execPath,codexPath]}))};
}
async function platform(){return {source:await fileManifest(path.join(product,'src')),runtime:await fileManifest(path.dirname(fileURLToPath(import.meta.url)))};}
async function evidence(root:string,pf:any){
 const result:Record<string,string>={};for(const n of ['run.json','baseline.json']){const p=path.join(root,n);await safe(p);result[n]=digest(await fs.readFile(p));}
 for(const n of ['baseline-source','candidates/'+pf.binding.candidateId,'verifications/'+pf.binding.verificationId,path.basename(pf.plan.delivery)]){const d=path.join(root,n);await safe(d);await tree(d);for(const [p,h]of Object.entries(await fileManifest(d)))result[n+'/'+p]=h;}
 return result;
}

async function evidenceFacts(root:string,pf:any){
 const out:any={};for(const n of ['run.json','baseline.json'])out[n]=await entry(root,n);
 for(const n of ['baseline-source','candidates/'+pf.binding.candidateId,'verifications/'+pf.binding.verificationId,path.basename(pf.plan.delivery)])out[n]=await tree(path.join(root,n));
 return sum(out);
}

function scopeTrees(snapshot:Tree,changed:Set<string>){return Object.fromEntries(Object.entries(snapshot).filter(([p])=>!changed.has(p)));}
function fileModes(patch:Buffer,pf:any,before:Tree){
 const modes:Record<string,number|null>={};let p='';for(const line of patch.toString('utf8').split('\n')){if(line.startsWith('diff --git '))p=line.split(' ')[2].split('/').slice(2).join('/');const m=/^(new file mode|new mode) 100(644|755)$/.exec(line);if(m)modes[p]=parseInt(m[2],8);}
 for(const c of pf.plan.changes){if(c.kind==='DELETE')modes[c.path]=null;else if(!Object.hasOwn(modes,c.path))modes[c.path]=before[c.path]?.mode&511;must(modes[c.path]===null||[0o644,0o755].includes(modes[c.path] as number),'UNSUPPORTED_FILE_MODE '+c.path);}
 return modes;
}

async function passiveGitGate(repo:string){
 // git status may invoke configured clean filters. Reject target-supplied execution/config indirection
 // BEFORE invoking the existing preflight, without modifying that verified implementation.
 const observed=await tree(repo);must(!Object.keys(observed).some(p=>p.split('/').includes('.netrc')),'UNSUPPORTED_CREDENTIAL_FILE_EXCLUDED_WITHOUT_READ');
 must(!Object.keys(observed).some(p=>p.split('/').includes('.gitattributes')||['.git/info/attributes','.git/config.worktree','.git/commondir','.git/objects/info/alternates','.git/info/grafts'].includes(p)),'TARGET_GIT_INDIRECTION_UNSUPPORTED');
 let first='';for(const d of (process.env.PATH??'').split(path.delimiter)){if(!path.isAbsolute(d))continue;try{const p=path.join(d,'git');await fs.access(p,constants.X_OK);first=await fs.realpath(p);break;}catch{}}
 must(first===await fs.realpath('/usr/bin/git'),'UNTRUSTED_GIT_PATH');
 if(observed['.git/config']){
  await safe(path.join(repo,'.git/config'));const text=await fs.readFile(path.join(repo,'.git/config'),'utf8');let section='';
  const keys:Record<string,string[]>={core:['repositoryformatversion','filemode','bare','logallrefupdates','ignorecase','precomposeunicode'],user:['name','email'],remote:['url','fetch','pushurl'],branch:['remote','merge','rebase']};
  for(const raw of text.split('\n')){const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;
   const header=/^\[(core|user|remote|branch)(?: "[^"\\]*")?\]$/i.exec(line);if(header){section=header[1].toLowerCase();continue;}
   const key=/^([a-zA-Z][a-zA-Z0-9]*)\s*=/.exec(line);must(key&&keys[section]?.includes(key[1].toLowerCase())&&!line.endsWith('\\'),'TARGET_GIT_CONFIG_UNSUPPORTED');
  }
 }
}

async function facts(input:ApplyInput,dir:string,run:CommandRunner,report:any){
 await passiveGitGate(input.repo);
 const pf=await preflight({runId:input.runId,dataDir:input.dataDir,repo:input.repo});report.preflight={status:pf.status,reportPath:pf.reportPath,blockers:pf.blockers,temporaryStopped:pf.temporary?.stopped??true,temporaryRemoved:pf.temporary?.removed??true};if(pf.temporary?.stopped===false)report.processesStopped=false;await stage(dir,'FRESH_PREFLIGHT',report.preflight);
 must(pf.status==='PASS'&&pf.executionMode==='PRODUCTION_NATIVE_SANDBOX'&&pf.temporary?.stopped&&pf.temporary?.removed,'FRESH_PREFLIGHT_REJECTED');
 const before=await tree(input.repo),patch=await fs.readFile(await safe(path.join(pf.plan.delivery,'change.patch')));patchPaths(patch,pf.plan.changes);
 // Restrict this increment to regular files in already-existing directories. No automatic mkdir/pruning.
 for(const c of pf.plan.changes){const parent=path.dirname(c.path);must(parent==='.'||before[parent]?.type==='dir','NEW_PARENT_DIRECTORY_UNSUPPORTED '+c.path);must(!before[c.path]||before[c.path].type==='file','FILE_DIRECTORY_TRANSITION_UNSUPPORTED');}
 for(const p of Object.keys(pf.artifacts.baselineFiles)){rel(p);must(!p.split('/').some(omitted),'EXCLUDED_BASELINE_PATH '+p);}
 const tool=await tools(run,dir,input.repo),versions=await platform(),ev=await evidence(pf.runRoot,pf),evidenceFactsDigest=await evidenceFacts(pf.runRoot,pf);
 must(sum(ev)===pf.plan.evidenceDigest,'EVIDENCE_CHANGED_AFTER_PREFLIGHT');
 const binding={evidenceFactsDigest,target:input.repo,dataDir:input.dataDir,runId:input.runId,candidateId:pf.binding.candidateId,verificationId:pf.binding.verificationId,delivery:pf.plan.delivery,deliveryDigest:pf.plan.deliveryDigest,patchSha256:pf.plan.patchSha256,planDigest:pf.plan.bindingDigest,baselineDigest:pf.plan.baselineDigest,changeDigest:pf.plan.changeDigest,evidenceDigest:pf.plan.evidenceDigest,platformSourceVersion:pf.platform.sourceVersion,platformRuntimeVersion:pf.platform.runtimeVersion,platformDigest:sum(versions),tools:tool,scope:input.scope,auditRoot:fixedRoot(input.repo),targetFactsDigest:sum(before)};
 return {binding,pf,before,patch,modes:fileModes(patch,pf,before),versions};
}
function initial(kind:string,input:any){return {schema:'avenrail-safe-apply-v1',kind,environment:input.scope==='TEST_COPY'?'TEST/COPY':'UNCONFIRMED_EXTERNAL_APPROVAL',input,status:'FAIL',startedAt:Date.now(),commands:[] as any[],processesStopped:true,notice,limitations,authorized:false,applied:false} as any;}
async function finish(dir:string,report:any){report.endedAt=Date.now();report.elapsedMs=report.endedAt-report.startedAt;report.exitCode=['REVIEW_READY','APPLIED_FILE_VERIFIED','FILE_REVERIFIED'].includes(report.status)?0:3;report.reportPath=path.join(dir,'report.json');await durable(report.reportPath,report);return report;}
export async function reviewApplication(input:ApplyInput){
 const r=initial('REVIEW',input);let dir='';const abort=new AbortController(),cancel=()=>abort.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 try{await inputCheck(input);dir=await audit(input.repo,'review');await stage(dir,'REVIEW_INTENT',{input});const run=tracked(runner(dir,input.repo,abort,r),dir,r),f=await facts(input,dir,run,r);abort.signal.throwIfAborted();r.binding=f.binding;r.preflightPlan=f.pf.plan;r.authorizationCreated=false;r.status='REVIEW_READY';}
 catch(e){r.error=String(e);}finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}return dir?finish(dir,r):{...r,exitCode:3};
}
function authCheck(a:any,review:any,input:ApplyInput){
 exactKeys(a,['schema','id','purpose','decision','issuedAt','expiresAt','approver','externalEvidence','binding']);
 must(a.schema==='avenrail-application-authorization-v1'&&a.purpose===input.scope&&a.decision==='AUTHORIZE_THIS_APPLICATION_ONCE','EXPLICIT_AUTHORIZATION_REQUIRED');
 must(typeof a.id==='string'&&/^[a-zA-Z0-9-]{16,120}$/.test(a.id),'INVALID_AUTHORIZATION_ID');
 must(typeof a.approver==='string'&&a.approver.trim().length>0&&typeof a.externalEvidence==='string'&&a.externalEvidence.trim().length>0,'EXTERNAL_APPROVAL_REFERENCE_REQUIRED');
 must(Number.isSafeInteger(a.issuedAt)&&Number.isSafeInteger(a.expiresAt)&&a.issuedAt<=Date.now()&&a.issuedAt>=review.endedAt&&a.expiresAt>Date.now()&&a.expiresAt>a.issuedAt&&a.expiresAt-a.issuedAt<=86400000,'EXPIRED_OR_INVALID_AUTHORIZATION_TIME');
 must(canonical(a.binding)===canonical(review.binding),'AUTHORIZATION_BINDING_MISMATCH');
 if(input.scope==='TEST_COPY')must(a.approver==='TEST/COPY FIXTURE'&&a.externalEvidence.startsWith('TEST/COPY SIMULATED; NOT REAL USER AUTHORIZATION; '),'TEST_AUTHORIZATION_LABEL_REQUIRED');
}
async function metadata(run:CommandRunner,dir:string,repo:string){
 try{await fs.lstat(path.join(repo,'.git'));}catch{return {head:null,status:null};}
 const prefix=['/usr/bin/git','--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','--git-dir='+path.join(repo,'.git'),'--work-tree='+repo];
 const out:any={};for(const [k,args]of [['head',['rev-parse','HEAD']],['status',['status','--porcelain=v1','--untracked-files=all']]] as const){const r=await run({argv:[...prefix,...args],cwd:dir,timeoutMs:10000});must(r.exit.code===0,'GIT_METADATA_FAILED');out[k]=r.stdout;}return out;
}
async function unchanged(f:any,input:ApplyInput,current:Tree){
 must(canonical(await tree(input.repo))===canonical(current),'CONCURRENT_TARGET_CHANGE');must(sum(await evidence(f.pf.runRoot,f.pf))===f.binding.evidenceDigest&&await evidenceFacts(f.pf.runRoot,f.pf)===f.binding.evidenceFactsDigest,'CONCURRENT_EVIDENCE_CHANGE');must(sum(await platform())===f.binding.platformDigest,'CONCURRENT_PLATFORM_CHANGE');
}
async function expectedFile(repo:string,p:string,sha:string|null,mode:number|null){const e=await entry(repo,p);must(sha===null?e===null:e?.sha256===sha&&(e.mode&511)===mode,'APPLIED_FILE_MISMATCH '+p);return e;}
// Only completed commands with recorded exact post-write file identity can be recovered.
async function recover(dir:string,input:ApplyInput,receipts:any[],uncertain:string|null,r:any){
 r.recovery={status:'RECOVERED_CONFIRMED_WRITES',uncertainPath:uncertain,paths:[],manual:[]};
 for(const receipt of [...receipts].reverse()){
  const p=receipt.path,full=path.join(input.repo,p);try{
   const backup=receipt.before===null?null:await fs.readFile(await safe(path.join(dir,'backup',p)));if(backup)must(digest(backup)===receipt.before.sha256,'RECOVERY_BACKUP_TAMPERED');
   const now=await entry(input.repo,p);must(canonical(now)===canonical(receipt.after),'RECOVERY_CONCURRENT_FILE_CHANGE');
   for(const [parent,s] of Object.entries(receipt.parents)){const t=await treeParent(input.repo,parent);must(canonical(t)===canonical(s),'RECOVERY_PARENT_CHANGED');}
   if(receipt.before===null){await fs.unlink(full);}
   else if(receipt.after===null){const h=await fs.open(full,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,receipt.before.mode&511);try{await h.writeFile(backup!);await h.chmod(receipt.before.mode&511);await h.sync();}finally{await h.close();}}
   else{
    must(now,'RECOVERY_FILE_MISSING');const h=await fs.open(full,constants.O_RDWR|constants.O_NOFOLLOW);try{const s=await h.stat();must(s.ino===now.ino&&s.dev===now.dev&&s.mtimeMs===now.mtimeMs&&s.ctimeMs===now.ctimeMs&&digest(await h.readFile())===now.sha256,'RECOVERY_RACE');const b=backup!;await h.truncate(0);await h.write(b,0,b.length,0);await h.chmod(receipt.before.mode&511);await h.sync();}finally{await h.close();}
   }
   const restored=await entry(input.repo,p);must(receipt.before===null?restored===null:restored?.sha256===receipt.before.sha256&&(restored!.mode&511)===(receipt.before.mode&511),'RECOVERY_VERIFY_FAILED');r.recovery.paths.push({path:p,status:'RESTORED'});await stage(dir,'RESTORED',{path:p});
  }catch(e){r.recovery.status='MANUAL_TAKEOVER_REQUIRED';r.recovery.paths.push({path:p,status:'PRESERVED_UNCERTAIN',error:String(e)});}
 }
 if(uncertain)r.recovery.status='MANUAL_TAKEOVER_REQUIRED';
 r.recovery.manual=['保留此审计目录、backup、stages.jsonl、报告、一次性账本和任何遗留锁。','先确认所有相关进程已停止并与其他写入者协调；对照 before.json、receipts.jsonl、backup 和当前文件逐路径审查。','仅在确认不会覆盖用户新增工作后手工恢复所需路径；不要整体覆盖仓库、重置 Git 或再次使用此授权。','SIGKILL/断电或日志不全时不推断未记录写入归属。人工确认后才可移除遗留 lock；新的应用必须重新预检并重新取得授权。'];
}
async function treeParent(repo:string,p:string){await safe(path.join(repo,p));const s=await fs.stat(path.join(repo,p));must(s.isDirectory(),'PARENT_NOT_DIRECTORY');return {dev:s.dev,ino:s.ino,mode:s.mode,uid:s.uid,gid:s.gid};}
async function parents(repo:string,p:string){const result:any={};let d=path.dirname(p);for(;;){result[d]=await treeParent(repo,d);if(d==='.')break;d=path.dirname(d);}return result;}

export async function applyAuthorized(request:ApplyRequest){
 const {review:reviewPath,authorization:authPath,...input}=request,r=initial('APPLICATION',input),abort=new AbortController();let dir='',base='',locked=false,consumed=false,writeAttempted=false,uncertain:string|null=null,f:any,current:Tree={},receipts:any[]=[];
 const cancel=()=>abort.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 try{
  await inputCheck(input);base=await auditBase(input.repo);dir=await audit(input.repo,'application');await stage(dir,'APPLICATION_INTENT',{input,reviewPath,authPath});
  must(typeof reviewPath==='string'&&typeof authPath==='string','EXPLICIT_AUTHORIZATION_REQUIRED');await safe(reviewPath);await safe(authPath);
  must(path.dirname(path.dirname(reviewPath))===base&&path.basename(reviewPath)==='report.json'&&path.basename(path.dirname(reviewPath)).startsWith('review-'),'UNKNOWN_REVIEW_LOCATION');
  must(!within(input.repo,authPath)&&!within(input.dataDir,authPath)&&!within(product,authPath),'AUTHORIZATION_MUST_BE_EXTERNAL');
  const review=await json(reviewPath),authBytes=await fs.readFile(authPath),a=JSON.parse(authBytes.toString('utf8'));
  must(review.schema===r.schema&&review.kind==='REVIEW'&&review.status==='REVIEW_READY'&&canonical(review.input)===canonical(input),'UNKNOWN_REVIEW');authCheck(a,review,input);
  await fs.mkdir(path.join(base,'lock'),{mode:0o700});locked=true;await durable(path.join(base,'lock','owner.json'),{pid:process.pid,dir,target:input.repo,startedAt:r.startedAt});await stage(dir,'LOCK_ACQUIRED');
  const ledger=path.join(base,'consumed-'+digest(a.id)+'.json');await safe(ledger,true);try{await fs.lstat(ledger);throw Error('AUTHORIZATION_ALREADY_CONSUMED');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const run=tracked(runner(dir,input.repo,abort,r),dir,r);f=await facts(input,dir,run,r);
  must(canonical(f.binding)===canonical(review.binding),'FRESH_FACTS_DIFFER_FROM_AUTHORIZED_REVIEW');authCheck(a,review,input);must(digest(await fs.readFile(authPath))===digest(authBytes),'AUTHORIZATION_CHANGED');
  r.binding=f.binding;r.plan=f.pf.plan;r.expected=f.pf.artifacts.deliveryFiles;r.before=f.before;r.modes=f.modes;r.authorization={id:a.id,purpose:a.purpose,approver:a.approver,externalEvidence:a.externalEvidence,sha256:digest(authBytes),binding:a.binding,notice};
  await durable(ledger,{kind:'CONSUMED_ONCE',id:a.id,authorizationSha256:digest(authBytes),application:dir,scope:input.scope,bindingDigest:sum(a.binding)});consumed=true;r.authorized=true;
  await stage(dir,'AUTHORIZATION_CONSUMED',{id:a.id,scope:input.scope});await durable(path.join(dir,'authorization.json'),authBytes);await durable(path.join(dir,'before.json'),f.before);
  await fs.mkdir(path.join(dir,'backup'),{mode:0o700});
  for(const c of f.pf.plan.changes){if(c.before!==null){const dest=path.join(dir,'backup',c.path);await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});const b=await fs.readFile(await safe(path.join(input.repo,c.path)));must(digest(b)===c.before,'BACKUP_SOURCE_CHANGED');await durable(dest,b);
  }}
  r.backupManifest=await fileManifest(path.join(dir,'backup'));await durable(path.join(dir,'backup-manifest.json'),r.backupManifest);await stage(dir,'BACKUPS_DURABLE');
  const pp=path.join(dir,'change.patch');await durable(pp,f.patch);current=f.before;await unchanged(f,input,current);
  r.gitBefore=await metadata(run,dir,input.repo);
  const prefix=['/usr/bin/git','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','apply','--no-index','--allow-empty','-p2'];
  const check=await run({argv:[...prefix,'--check',pp],cwd:input.repo,timeoutMs:30000});must(check.exit.code===0,'ACTUAL_GIT_APPLY_CHECK_FAILED');
  await unchanged(f,input,current);must(canonical(await tools(run,dir,input.repo))===canonical(f.binding.tools),'TOOLS_CHANGED_BEFORE_WRITE');abort.signal.throwIfAborted();
  // Apply one planned regular file per native command, retaining receipts for conservative recovery.
  for(const c of f.pf.plan.changes){
   abort.signal.throwIfAborted();await unchanged(f,input,current);must(digest(await fs.readFile(await safe(pp)))===f.binding.patchSha256,'STAGED_PATCH_CHANGED');const before=await entry(input.repo,c.path),ps=await parents(input.repo,c.path);
   await stage(dir,'WRITE_INTENT',{path:c.path,before,parents:ps});uncertain=c.path;writeAttempted=true;
   const applied=await run({argv:[...prefix,'--include='+c.path,pp],cwd:input.repo,timeoutMs:30000});must(applied.exit.code===0,'ACTUAL_GIT_APPLY_FAILED '+c.path);
   const after=await expectedFile(input.repo,c.path,c.after,f.modes[c.path]);const receipt={path:c.path,before,after,parents:ps};
   receipts.push(receipt);await durable(path.join(dir,'receipts.jsonl'),JSON.stringify(receipt)+'\n','a');uncertain=null;
   const observed=await tree(input.repo);must(after===null?!Object.hasOwn(observed,c.path):canonical(observed[c.path])===canonical(after),'CONCURRENT_WRITTEN_PATH_CHANGE');must(canonical(scopeTrees(observed,new Set([c.path])))===canonical(scopeTrees(current,new Set([c.path]))),'CONCURRENT_UNPLANNED_CHANGE');current=observed;await stage(dir,'WRITE_CONFIRMED',{path:c.path,after});
  }
  await unchanged(f,input,current);await compareResult(input,r,current);r.after=current;r.gitAfter=await metadata(run,dir,input.repo);must(r.gitAfter.head===r.gitBefore.head,'GIT_HEAD_CHANGED');must(canonical(await tools(run,dir,input.repo))===canonical(f.binding.tools),'TOOLS_CHANGED_AFTER_WRITE');await unchanged(f,input,current);
  abort.signal.throwIfAborted();r.applied=true;r.status='APPLIED_FILE_VERIFIED';await stage(dir,'RESULT_FILE_VERIFIED');
 }catch(e){r.error=String(e);r.status='FAIL';if(dir){try{await stage(dir,'FAILURE',{error:r.error,writeAttempted,uncertain});}catch(logError){r.loggingError=String(logError);}if(writeAttempted&&r.processesStopped){try{await recover(dir,input,receipts,uncertain,r);}catch(recoveryError){r.recovery={status:'MANUAL_TAKEOVER_REQUIRED',error:String(recoveryError)};}}else if(writeAttempted)r.recovery={status:'MANUAL_TAKEOVER_REQUIRED',reason:'Processes not confirmed stopped; no restoration attempted'};}}
 finally{
  process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);r.writeAttempted=writeAttempted;r.authorizationConsumed=consumed;r.resources={processesStopped:r.processesStopped,lockReleased:!locked,temporaryResourcesRemoved:r.preflight?.temporaryRemoved??true,backupRetained:!!dir};
  if(locked&&r.processesStopped){try{await safe(path.join(base,'lock'));must((await json(path.join(base,'lock','owner.json'))).dir===dir,'LOCK_OWNER_CHANGED');await fs.unlink(path.join(base,'lock','owner.json'));await fs.rmdir(path.join(base,'lock'));r.resources.lockReleased=true;}catch(e){r.status='FAIL';r.cleanupError=String(e);}}
  if(dir){try{await stage(dir,'FINAL',{status:r.status,resources:r.resources});r.auditManifest=await fileManifest(dir);const result=await finish(dir,r);if(r.status==='APPLIED_FILE_VERIFIED'){const completed={reportSha256:digest(await fs.readFile(r.reportPath)),authorizationId:r.authorization.id,application:dir};await durable(path.join(dir,'completion.json'),completed);await durable(path.join(base,'completed-'+digest(r.authorization.id)+'.json'),completed);}return result;}catch(e){return {...r,status:'FAIL',exitCode:3,persistenceError:String(e),auditDirectory:dir};}}
 }
 return {...r,exitCode:3};
}
async function compareResult(input:ApplyInput,r:any,after:Tree){
 const changed=new Set<string>(r.plan.changes.map((c:any)=>c.path));must(canonical(scopeTrees(after,changed))===canonical(scopeTrees(r.before,changed)),'UNPLANNED_INPUT_CHANGED');
 const actual=Object.fromEntries(Object.entries(after).filter(([p,e]:[string,any])=>e.type==='file'&&!p.split('/').some(omitted)).map(([p,e]:[string,any])=>[p,e.sha256]));must(canonical(actual)===canonical(r.expected),'DELIVERY_FILE_COMPARISON_FAILED');
 for(const c of r.plan.changes)await expectedFile(input.repo,c.path,c.after,r.modes[c.path]);r.fileComparison={status:'PASS',plannedPaths:[...changed],unplannedAndOpaqueMetadataUnchanged:true,full3DService:'UNVERIFIED'};
}
export async function reverifyApplication(input:ReverifyInput){
 const r=initial('REVERIFY',input),abort=new AbortController(),cancel=()=>abort.abort();let dir='',base='',locked=false;process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
 try{
  exactKeys(input,['repo','application']);await safe(input.repo);base=await auditBase(input.repo);await safe(input.application);
  must(path.dirname(input.application)===base&&path.basename(input.application).startsWith('application-'),'UNKNOWN_APPLICATION_LOCATION');dir=await audit(input.repo,'reverify');
  await fs.mkdir(path.join(base,'lock'),{mode:0o700});locked=true;await durable(path.join(base,'lock','owner.json'),{pid:process.pid,dir});
  const original=await json(path.join(input.application,'report.json'));r.environment=original.input?.scope==='TEST_COPY'?'TEST/COPY':'UNCONFIRMED_EXTERNAL_APPROVAL';const completion=await json(path.join(input.application,'completion.json'));
  must(completion.reportSha256===digest(await fs.readFile(path.join(input.application,'report.json'))),'APPLICATION_REPORT_TAMPERED');
  must(original.schema===r.schema&&original.kind==='APPLICATION'&&original.status==='APPLIED_FILE_VERIFIED'&&original.applied===true&&original.resources?.processesStopped&&original.resources?.lockReleased&&original.resources?.temporaryResourcesRemoved,'APPLICATION_NOT_SUCCESSFULLY_COMPLETED');
  await inputCheck(original.input);must(original.input.repo===input.repo&&original.binding.target===input.repo,'TARGET_MISMATCH');
  const completed=await json(path.join(base,'completed-'+digest(original.authorization.id)+'.json'));must(canonical(completed)===canonical(completion)&&completed.application===input.application,'COMPLETION_LEDGER_MISMATCH');
  const auditFiles=await tree(input.application);for(const [p,h] of Object.entries(original.auditManifest)){must(auditFiles[p]?.sha256===h,'APPLICATION_AUDIT_TAMPERED '+p);}
  const {bindingDigest,...planBody}=original.plan;must(sum(planBody)===bindingDigest&&bindingDigest===original.binding.planDigest&&sum(original.plan.changes)===original.binding.changeDigest,'PLAN_TAMPERED');must(sum(original.before)===original.binding.targetFactsDigest&&sum(original.expected)===original.binding.deliveryDigest,'SNAPSHOT_BINDING_MISMATCH');
  const acceptedPatch=await fs.readFile(await safe(path.join(original.binding.delivery,'change.patch')));must(digest(acceptedPatch)===original.binding.patchSha256,'PATCH_CHANGED');patchPaths(acceptedPatch,original.plan.changes);must(canonical(fileModes(acceptedPatch,{plan:original.plan},original.before))===canonical(original.modes),'MODES_TAMPERED');
  const ledger=await json(path.join(base,'consumed-'+digest(original.authorization.id)+'.json'));must(ledger.application===input.application&&ledger.authorizationSha256===original.authorization.sha256&&ledger.bindingDigest===sum(original.binding),'LEDGER_BINDING_MISMATCH');
  const savedAuth=await json(path.join(input.application,'authorization.json'));must(sum(savedAuth.binding)===sum(original.binding)&&digest(await fs.readFile(path.join(input.application,'authorization.json')))===original.authorization.sha256,'SAVED_AUTHORIZATION_TAMPERED');
  must(canonical(await fileManifest(path.join(input.application,'backup')))===canonical(original.backupManifest),'BACKUP_TAMPERED');
  const run=tracked(runner(dir,input.repo,abort,r),dir,r);must(canonical(await tools(run,dir,input.repo))===canonical(original.binding.tools),'TOOLS_CHANGED');must(sum(await platform())===original.binding.platformDigest,'PLATFORM_CHANGED');
  const pf={binding:{candidateId:original.binding.candidateId,verificationId:original.binding.verificationId},plan:{delivery:original.binding.delivery}},root=path.join(original.input.dataDir,'runs',original.input.runId);
  must(sum(await evidence(root,pf))===original.binding.evidenceDigest&&await evidenceFacts(root,pf)===original.binding.evidenceFactsDigest,'DELIVERY_OR_RECORDS_CHANGED');
  const before=await tree(input.repo);must(canonical(before)===canonical(original.after),'POST_APPLICATION_INPUT_CHANGED');await compareResult(original.input,original,before);
  const git=await metadata(run,dir,input.repo);must(canonical(git)===canonical(original.gitAfter),'POST_APPLICATION_GIT_CHANGED');must(sum(await evidence(root,pf))===original.binding.evidenceDigest&&await evidenceFacts(root,pf)===original.binding.evidenceFactsDigest,'CONCURRENT_REVERIFY_EVIDENCE_CHANGE');must(sum(await platform())===original.binding.platformDigest,'CONCURRENT_REVERIFY_PLATFORM_CHANGE');must(canonical(await tools(run,dir,input.repo))===canonical(original.binding.tools),'CONCURRENT_REVERIFY_TOOL_CHANGE');must(canonical(await tree(input.repo))===canonical(before),'CONCURRENT_REVERIFY_CHANGE');
  abort.signal.throwIfAborted();r.fileComparison=original.fileComparison;r.application=input.application;r.status='FILE_REVERIFIED';
 }catch(e){r.error=String(e);}
 finally{process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);r.resources={processesStopped:r.processesStopped,lockReleased:!locked,temporaryResourcesRemoved:true};if(locked&&r.processesStopped){try{must((await json(path.join(base,'lock','owner.json'))).dir===dir,'LOCK_OWNER_CHANGED');await fs.unlink(path.join(base,'lock','owner.json'));await fs.rmdir(path.join(base,'lock'));r.resources.lockReleased=true;}catch(e){r.status='FAIL';r.cleanupError=String(e);}}}
 return dir?finish(dir,r):{...r,exitCode:3};
}
