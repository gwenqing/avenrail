import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { groupReceiptFile } from '../verification/group-evidence.js';
import { validatePlan } from '../acceptance/acceptance.js';
import { contentManifest, digest, fileManifest, sameFiles } from '../workspace/project.js';

const format = 'avenrail-review-v1';
type PackedCheck = {
  check: string;
  requirementIds: string[];
  method: string;
  status: string;
  definition?: string;
  record: string;
  orderedSteps: string[];
  logs: string[];
  screenshots: string[];
  replay?: string[];
};
const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'));
const write = (file: string, value: unknown) => fs.writeFile(file, JSON.stringify(value), {flag:'wx'});
function escape(value: unknown) {
  return String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}
function excerpt(value: unknown, limit = 400) {
  if (typeof value === 'object' && value !== null) return '详见检查记录';
  const s = String(value ?? '');
  return escape(s.length > limit ? s.slice(0,limit)+'…' : s);
}
const link = (url: string, label: string) => '<a href="'+escape(url)+'">'+escape(label)+'</a>';
function page(title: string, body: string) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\'"><title>'+escape(title)+'</title><style>body{font:16px/1.6 system-ui;max-width:65rem;margin:3rem auto;padding:0 1rem;color:#203343}a{color:#075985}p,li,code{overflow-wrap:anywhere}section{border-top:1px solid #ccc}</style><main><h1>'+escape(title)+'</h1>'+body+'</main></html>';
}
async function hashFile(file:string) {
  if(!(await fs.lstat(file)).isFile())throw Error('Expected regular review file: '+file);
  const handle=await fs.open(file,'r');
  const hash=createHash('sha256');
  try { for await(const chunk of handle.createReadStream({autoClose:false})) hash.update(chunk); }
  finally { await handle.close(); }
  return hash.digest('hex');
}
async function inventory(root:string) {
  if(!(await fs.lstat(root)).isDirectory())throw Error('Expected review directory: '+root);
  const files:Record<string,string>=Object.create(null);
  async function visit(relative:string) {
    for(const item of await fs.readdir(path.join(root,relative),{withFileTypes:true})) {
      const name=path.join(relative,item.name);
      if (name==='manifest.json') continue;
      if(item.isDirectory()) await visit(name);
      else if(item.isFile()) files[name]=await hashFile(path.join(root,name));
      else throw Error('Unsupported review entry: '+name);
    }
  }
  await visit('');
  return files;
}

/** Stage the replay inputs and recorded attachments before the coverage verdict exists. */
export async function prepareReviewBundle(dir:string, runRoot:string, report:any, plan:any, history:any[]) {
  const {verification,acceptanceContract,originalRequest,candidateId}=report;
  const {observations,...metadata}=verification;
  if(validatePlan(plan,acceptanceContract,originalRequest)!==verification.planDigest || plan.candidateId!==candidateId ||
     verification.candidateId!==candidateId) throw Error('Review package plan binding mismatch');
  const review=path.join(dir,'review');
  await fs.mkdir(review);
  await fs.mkdir(path.join(review,'checks'));
  await fs.mkdir(path.join(review,'evidence'));
  await write(path.join(review,'plan.json'),plan);
  await write(path.join(review,'contract.json'),acceptanceContract);
  const sourceFiles=await fileManifest(path.join(dir,'source'));
  if(digest(JSON.stringify(sourceFiles))!==candidateId)throw Error('Review source does not match candidate');
  await write(path.join(review,'source-files.json'),sourceFiles);
  await write(path.join(review,'verification.json'),metadata);
  await write(path.join(review,'request.json'),originalRequest);
  await write(path.join(review,'baseline.json'),report.baseline ?? null);
  const platformLinks:string[]=[];
  const requirementLinks=new Map<string,string[]>();
  const copied=new Map<string,string>();
  const packedChecks:PackedCheck[]=[];
  const root=await fs.realpath(runRoot);
  for(const receipt of verification.executionGroups??[]){
    const origin=groupReceiptFile(path.join(root,'verifications',verification.verificationId),receipt.id);
    const target=groupReceiptFile(review,receipt.id);
    const bytes=await fs.readFile(origin,'utf8');
    if(digest(bytes)!==receipt.sha256)throw Error('Execution group changed before packaging: '+receipt.id);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,bytes,{flag:'wx'});
  }

  async function attachment(file:unknown,kind:'log'|'image',id:string,required:boolean) {
    if(typeof file!=='string'||!path.isAbsolute(file)||path.basename(id)!==id)return;
    const real=await fs.realpath(file).catch(()=>null);
    const relative=real?path.relative(root,real):'';
    const allowed=kind==='image' ? relative.startsWith('verifications/'+id+'/checks/') && relative.endsWith('.png')
      : relative.startsWith('command-logs/') && ['stdout.log','stderr.log'].includes(path.basename(relative));
    if(!real || !allowed || !(await fs.stat(real)).isFile()){
      if(required)throw Error('Cannot package recorded verification attachment: '+file);
      return;
    }
    let dest=copied.get(real);
    if(!dest){
      dest='evidence/'+String(copied.size+1)+'-'+(kind==='image'?'capture.png':path.basename(real));
      await fs.copyFile(real,path.join(review,dest));copied.set(real,dest);
    }
    return dest;
  }
  let index=0;
  async function checkPage(v:any,o:any,current:boolean) {
    const name=String(++index);
    const {observations:steps,...record}=o;
    if(Array.isArray(steps)){
      const folder=path.join(review,'checks',name);
      await fs.mkdir(folder);
      for(const [i,step] of steps.entries()) await write(path.join(folder,(i+1)+'.json'),step);
    }
    await write(path.join(review,'checks',name+'.json'),{record,stepCount:Array.isArray(steps)?steps.length:null});
    const sealed=current && plan.checks.find((c:any)=>c.id===o.check);
    if(sealed)await write(path.join(review,'checks',name+'-plan.json'),sealed);
    const title=(current?'本轮':'历史')+' · '+o.check+' · '+o.status;
    const logs=new Set<string>(), screenshots=new Set<string>();
    const logLinks=[];
    for(const file of [o.stdoutFile,o.stderrFile]){
      const attached=await attachment(file,'log',v.verificationId,current);
      if(attached&&!logs.has(attached)){
        logs.add(attached);
        logLinks.push(link('../'+attached,path.basename(file)));
      }
    }
    const actions=[];
    for(const [i,step] of (o.observations??[]).entries()) {
      if(step.action)actions.push('<li>'+excerpt(step.action)+' '+excerpt(step.selector)+'　预期 '+excerpt(step.expected)+'　实测 '+excerpt(step.actual?.values ? JSON.stringify(step.actual.values) : step.actual)+' '+excerpt(step.error)+' '+link(name+'/'+(i+1)+'.json','观测')+'</li>');
      const attached=await attachment(step.actual?.image,'image',v.verificationId,current);
      if(attached)screenshots.add(attached);
    }
    if(o.method==='browser' && path.basename(v.verificationId)===v.verificationId){
      const folder=path.join(root,'verifications',v.verificationId,'checks',digest(o.check).slice(0,16));
      const phases=await fs.readdir(folder).catch(()=>[] as string[]);
      for(const phase of phases.filter(p=>/^browser-\d+$/.test(p)).sort()){
        const attached=await attachment(path.join(folder,phase,'page.png'),'image',v.verificationId,false);
        if(attached)screenshots.add(attached);
      }
    }
    const replay=sealed&&sealed.method!=='semantic'?['avenrail','replay','.','--check',o.check,'--out','../recheck']:undefined;
    if(current)packedChecks.push({check:o.check,requirementIds:o.requirementIds??[],method:o.method,status:o.status,
      definition:sealed?'checks/'+name+'-plan.json':undefined,record:'checks/'+name+'.json',
      orderedSteps:Array.isArray(steps)?steps.map((_:unknown,i:number)=>'checks/'+name+'/'+(i+1)+'.json'):[],
      logs:[...logs],screenshots:[...screenshots],replay});
    const refs=[...logLinks,...[...screenshots].map(file=>link('../'+file,'截图'))];
    const binding='<p>候选 '+escape(v.candidateId)+' · 验收 '+escape(v.verificationId)+'</p>';
    const assertion=o.assertion;
    const detail=page(title,binding+'<p>'+excerpt(assertion?.exercise)+' '+excerpt(assertion?.expected ?? o.expected?.stdoutIncludes)+'</p><p>'+excerpt(o.error ?? o.review?.scope ?? o.stdout ?? o.actual)+'</p><ol>'+actions.join('')+'</ol><p>'+(sealed?link(name+'-plan.json','本项封存断言及步骤')+' · ':'')+refs.join(' · ')+'</p>'+link(name+'.json','检查记录'));
    await fs.writeFile(path.join(review,'checks',name+'.html'),detail);
    if(current && !o.requirementIds?.length)platformLinks.push(link('review/checks/'+name+'.html',title));
    for(const id of o.requirementIds??[]) {
      const links=requirementLinks.get(id)??[];
      links.push(link('checks/'+name+'.html',title));requirementLinks.set(id,links);
    }
  }
  for(const o of observations)await checkPage(verification,o,true);
  for(const entry of history){
    const v=entry.result;
    if(!v?.verificationId||v.verificationId===verification.verificationId)continue;
    for(const o of v.observations??[])if(o.status!=='PASS')await checkPage(v,o,false);
  }
  const attachmentIndex=path.join(review,'attachments.json');
  const stagedFiles=await inventory(review);
  await write(attachmentIndex,{candidateId,verificationId:verification.verificationId,contractDigest:acceptanceContract.digest,
    planDigest:verification.planDigest,plan:'plan.json',checks:packedChecks,files:stagedFiles});
  stagedFiles['attachments.json']=await hashFile(attachmentIndex);
  return {attachmentIndex,files:stagedFiles,unchanged:async()=>sameFiles(stagedFiles,await inventory(review)),finish};

  async function finish(result:any,envNames:string[],runtimeRevision?:string) {
    const {coverage}=result;
    await write(path.join(review,'coverage.json'),coverage);
    let home='<p>候选 '+escape(candidateId)+' · 验收 '+escape(verification.verificationId)+'</p><ol>';
    for(const [i,r] of acceptanceContract.requirements.entries()){
      const row=coverage.requirements.find((x:any)=>x.requirementId===r.id);
      const name='requirement-'+(i+1)+'.html';
      home+='<li>'+link('review/'+name,r.id+' · '+String(r.text).slice(0,160))+'　'+escape(row?.verdict??'未验证')+'</li>';
      const citations=(row?.evidencePaths??[]).map((ref:string)=>'<li>'+escape(ref)+'</li>').join('');
      const commands=plan.checks.filter((c:any)=>c.requirementIds.includes(r.id)).map((c:any)=>c.method==='semantic'?'人工复核': '<code>avenrail replay . --check '+escape("'"+c.id.replaceAll("'","'\\''")+"'")+' --out ../recheck</code>');
      await fs.writeFile(path.join(review,name),page(r.id+' · '+r.text,'<blockquote>'+escape(r.sourceQuote)+'</blockquote><p>'+escape(row?.verdict)+' '+escape(row?.limitation)+'</p><ul>'+citations+'</ul><p>'+commands.join('<br>')+'</p><ul>'+ (requirementLinks.get(r.id)??[]).map(s=>'<li>'+s+'</li>').join('')+'</ul>'));
    }
    home+='</ol><p>'+link('review/request.json','原始需求')+' · '+link('review/plan.json','封存计划')+' · '+link('review/attachments.json','验收附件索引')+'</p>'+
      (platformLinks.length?'<h2>交付完整性与运行环境</h2><ul>'+platformLinks.map(a=>'<li>'+a+'</li>').join('')+'</ul>':'')+'<h2>未验证范围</h2>'+((coverage.unverified??[]).map((r:any)=>'<p>'+excerpt(r.text)+'</p>').join('')||'<p>本轮覆盖审查未列出缺项。</p>');
    if(result.conflictReceipts?.length){
      await write(path.join(review,'conflict-corrections.json'),result.conflictReceipts);
      home+='<p>'+link('review/conflict-corrections.json','历史失败纠错依据')+'</p>';
    }
    if(result.routeReceipt){
      const calls=path.join(review,'calls');await fs.mkdir(calls);
      const links=[];
      for(const [i,call] of result.routeCalls.entries()){
        await write(path.join(calls,(i+1)+'.json'),call);
        links.push('<li>'+link((i+1)+'.json',call.callKind+' · '+call.backend+' · '+call.status)+'</li>');
      }
      await fs.writeFile(path.join(calls,'index.html'),page('角色调用回执','<ol>'+links.join('')+'</ol>'));
      home+='<h2>独立复核</h2><p>实施 '+escape(result.routeWriters.join(', '))+' · 最终复核 '+escape(result.routeReceipt.backend)+' · '+link('review/calls/index.html','逐次调用回执')+'</p>';
    }
    await fs.writeFile(path.join(dir,'review.html'),page('交付验收报告',home));
    const deliveryFiles:Record<string,string>={};
    for(const item of await fs.readdir(dir,{withFileTypes:true})){
      if(item.isFile())deliveryFiles[item.name]=await hashFile(path.join(dir,item.name));
    }
    const files=await inventory(review);
    if(Object.entries(stagedFiles).some(([file,hash])=>files[file]!==hash))throw Error('Prepared acceptance attachments changed before sealing delivery');
    const manifest={format,sourceManifestVersion:2,candidateId,verificationId:verification.verificationId,contractDigest:acceptanceContract.digest,planDigest:verification.planDigest,
      environment:{runtimeRevision,node:process.version,platform:process.platform,arch:process.arch,nodeExecutable:process.execPath,requiredNames:envNames},observationCount:observations.length,
      deliveryFiles,files};
    await write(path.join(review,'manifest.json'),manifest);
    await write(path.join(dir,'report.json'),{format,candidateId,verificationId:verification.verificationId,entry:'review.html',
      manifestDigest:await hashFile(path.join(review,'manifest.json'))});
  }
}

export async function writeReviewBundle(dir:string, runRoot:string, report:any, plan:any, history:any[], envNames:string[], runtimeRevision?:string) {
  const bundle=await prepareReviewBundle(dir,runRoot,report,plan,history);
  await bundle.finish(report,envNames,runtimeRevision);
}

export async function loadReview(dir:string) {
  const root=path.join(dir,'review');
  if(!(await fs.lstat(path.join(dir,'report.json'))).isFile())throw Error('Invalid report index');
  const pointer=await read(path.join(dir,'report.json'));
  if(pointer.format!==format)throw Error('This delivery predates portable review packages');
  if((await fs.lstat(root)).isSymbolicLink() || await hashFile(path.join(root,'manifest.json'))!==pointer.manifestDigest)throw Error('Review manifest mismatch');
  const m=await read(path.join(root,'manifest.json'));
  const files=await inventory(root);
  if(Object.keys(files).length!==Object.keys(m.files).length)throw Error('Review file set changed');
  for(const [name,hash] of Object.entries(m.files))if(files[name]!==hash)throw Error('Review file changed: '+name);
  for(const [name,expected] of Object.entries(m.deliveryFiles)){
    if(path.basename(name)!==name || name==='.' || name==='..' || await hashFile(path.join(dir,name))!==expected)throw Error('Delivery file changed: '+name);
  }
  const source=path.join(dir,'source');
  if(!(await fs.lstat(source)).isDirectory())throw Error('Invalid candidate source directory');
  const expectedSource=await read(path.join(root,'source-files.json'));
  if(digest(JSON.stringify(expectedSource))!==m.candidateId)throw Error('Candidate manifest binding mismatch');
  if(m.sourceManifestVersion!==undefined&&m.sourceManifestVersion!==2)throw Error('Unknown review source identity format');
  const observed=await fileManifest(source);
  const actualSource=m.sourceManifestVersion===2?observed:contentManifest(observed);
  for(const name of new Set([...Object.keys(expectedSource),...Object.keys(actualSource)])){
    if(expectedSource[name]!==actualSource[name])throw Error('Candidate source changed: '+name);
  }
  const plan=await read(path.join(root,'plan.json')),contract=await read(path.join(root,'contract.json')),request=await read(path.join(root,'request.json'));
  if(m.format!==format || pointer.candidateId!==m.candidateId || pointer.verificationId!==m.verificationId ||
    plan.candidateId!==m.candidateId || contract.digest!==m.contractDigest ||
    validatePlan(plan,contract,request)!==m.planDigest)throw Error('Review identity mismatch');
  return {manifest:m,plan,contract,request};
}

export async function readDeliveryReport(dir:string) {
  const pointer=await read(path.join(dir,'report.json'));
  if(pointer.format!==format)return pointer;
  const {manifest,contract,request}=await loadReview(dir);
  const root=path.join(dir,'review');
  const verification=await read(path.join(root,'verification.json'));
  verification.observations=[];
  for(let i=1;i<=manifest.observationCount;i++){
    const {record,stepCount}=await read(path.join(root,'checks',i+'.json'));
    if(stepCount!==null){
      record.observations=[];
      for(let j=1;j<=stepCount;j++)record.observations.push(await read(path.join(root,'checks',String(i),j+'.json')));
    }
    verification.observations.push(record);
  }
  return {candidateId:manifest.candidateId,verification,coverage:await read(path.join(root,'coverage.json')),acceptanceContract:contract,
    baseline:await read(path.join(root,'baseline.json')),originalRequest:request};
}
