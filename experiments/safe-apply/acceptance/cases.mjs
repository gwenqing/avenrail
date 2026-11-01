// Reused independent matrix from sealed previous plan; patch refusal accepts earlier binding checks.
import path from 'node:path';
import assert from 'node:assert/strict';
export async function matrix({scenario,fs,json,read,git,patch}){
await scenario('normal copy',undefined,true,false);
for(const [label,mutate,kind,p]of [['add',f=>fs.writeFile(path.join(f.repo,'unexpected'),'x'),'ADD','unexpected'],['delete',f=>fs.rm(path.join(f.repo,'keep.txt')),'DELETE','keep.txt'],['modify',f=>fs.writeFile(path.join(f.repo,'keep.txt'),'changed'),'MODIFY','keep.txt']])await scenario('current '+label,mutate,false,false,async r=>{assert.ok(r.currentChanges.files.some(c=>c.kind===kind&&c.path===p));assert.equal(r.currentChanges.metadata.length,0);assert.ok(!r.commands.some(c=>c.argv.includes('apply')));assert.equal(r.checks.find(c=>c.name==='git-apply-check-and-apply-copy').status,'ERROR');});
await scenario('git original',undefined,true,true);
for(const field of ['head','gitStatus'])await scenario('metadata '+field,async f=>{if(field==='head')git(f.repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','moved');else git(f.repo,'update-index','--chmod=+x','keep.txt');},false,true,async r=>{assert.equal(r.currentChanges.files.length,0);assert.ok(r.currentChanges.metadata.some(c=>c.field===field));assert.ok(!r.commands.some(c=>c.argv.includes('apply')));});
for(const [label,base,name]of [['patch','delivery','change.patch'],['candidate','candidate','source/a.txt'],['delivery','delivery','source/a.txt'],['baseline','root','baseline-source/a.txt']])await scenario('tampered '+label,f=>fs.appendFile(path.join(f[base],name),'tampered'),false,false,async r=>assert.equal(r.commands.length,0));
for(const name of ['plan.json','report.json','coverage.json'])await scenario('missing sealed '+name,f=>fs.rm(path.join(f.vd,name)));
await scenario('missing delivery report',f=>fs.rm(path.join(f.delivery,'report.json')));
for(const key of ['id','mode','status','stopConfirmed','root','repo','candidateId','verificationId','productVersions','inputManifest','baseline','patch','coverage','verification','originalRequest','delivery'])await scenario('missing binding '+key,async f=>{delete f.state[key];await json(path.join(f.root,'run.json'),f.state);});
for(const [key,value]of [['status','RUNNING'],['stopConfirmed',false],['mode','legacy'],['root','/untrusted/never-read'],['delivery','../escape']])await scenario('wrong binding '+key,async f=>{f.state[key]=value;await json(path.join(f.root,'run.json'),f.state);});
await scenario('wrong candidate verification',async f=>{f.state.verification.candidateId='0'.repeat(64);await json(path.join(f.root,'run.json'),f.state);});
await scenario('wrong verification ID',async f=>{f.state.verification.verificationId='old';await json(path.join(f.root,'run.json'),f.state);});
for(const field of ['required','method'])await scenario('sealed '+field+' mismatch',async f=>{const p=await read(path.join(f.vd,'plan.json'));p.checks[0][field]=field==='required'?false:'semantic';await json(path.join(f.vd,'plan.json'),p);});
await scenario('unknown optional observation',async f=>{f.state.verification.observations[0].required=false;f.state.verification.observations[0].status='UNKNOWN';await json(path.join(f.root,'run.json'),f.state);await json(path.join(f.vd,'report.json'),f.state.verification);const d=await read(path.join(f.delivery,'report.json'));Object.assign(d.verification.observations[0],f.state.verification.observations[0]);await json(path.join(f.delivery,'report.json'),d);});
await scenario('unknown Git metadata',async f=>{f.state.inputManifest.metadataStatus='UNKNOWN';await json(path.join(f.root,'run.json'),f.state);});
await scenario('target mismatch',async f=>{const p=path.join(f.w,'other');await fs.cp(f.repo,p,{recursive:true});f.input.repo=p;});
await scenario('run traversal',async f=>f.input.runId='../escape');
await scenario('relative target',async f=>f.input.repo='relative');
await scenario('link ancestor',async f=>{const p=path.join(f.w,'alias');await fs.symlink(f.repo,p);f.input.repo=p;});
for(const place of ['target','candidate','dependency','git'])await scenario('unsafe link '+place,async f=>{if(place==='git'){await fs.writeFile(path.join(f.repo,'.git'),'gitdir: /untrusted/never-read\n');return;}let p=place==='candidate'?path.join(f.candidate,'source','a.txt'):place==='dependency'?path.join(f.repo,'node_modules','link'):path.join(f.repo,'link');if(place==='candidate')await fs.rm(p);await fs.mkdir(path.dirname(p),{recursive:true});await fs.symlink(path.join(f.w,'DO_NOT_FOLLOW'),p);},false,false,async r=>assert.equal(r.commands.length,0));
await scenario('invalid digest-consistent patch',f=>patch(f,'not a git patch\n'));
await scenario('valid wrong patch output',f=>patch(f,f.patchBytes.replace('+accepted','+wrong')),false,false,async r=>{assert.ok(r.checks.some(c=>['run-candidate-verification-delivery-binding','git-apply-check-and-apply-copy','applied-copy-file-comparison'].includes(c.name)&&c.status==='FAIL'));assert.equal(r.applied,false);});
await scenario('patch path traversal',f=>patch(f,'diff --git a/baseline/../../escaped b/project/../../escaped\nnew file mode 100644\n--- /dev/null\n+++ b/project/../../escaped\n@@ -0,0 +1 @@\n+escape\n'));

// Independently reproduce the old semantic review's concrete binding defects.
async function reseal(f,change){
 const platform=await read(path.join(f.delivery,'platform-observations.json'));
 await change(f.state.verification,platform);
 await json(path.join(f.root,'run.json'),f.state);
 await json(path.join(f.vd,'report.json'),f.state.verification);
 const dr=await read(path.join(f.delivery,'report.json'));
 dr.verification={...f.state.verification,observations:[...f.state.verification.observations,...platform]};
 await json(path.join(f.delivery,'report.json'),dr);await json(path.join(f.delivery,'platform-observations.json'),platform);
}
for(const kind of ['unplanned PASS','duplicate optional FAIL'])await scenario('conflicting sealed '+kind,f=>reseal(f,async v=>{
 v.observations.push(kind==='unplanned PASS'?{check:'not-in-plan',method:'command',required:true,status:'PASS'}:{check:'fixture-only-observation',method:'command',required:false,status:'FAIL'});
}));
for(const kind of ['candidate ID','candidate files','verification ID','duplicate','unknown','original files','patch files','patch command','access boundary','baseline reference'])await scenario('conflicting platform '+kind,f=>reseal(f,async(v,p)=>{
 if(kind==='candidate ID')p[0].candidateId='0'.repeat(64);
 if(kind==='candidate files')p[0].actualFiles={};
 if(kind==='verification ID')p[0].verificationId='stale-verification';
 if(kind==='duplicate')p.push({...p[0]});
 if(kind==='unknown')p.push({check:'unknown-platform-check',method:'platform',status:'PASS'});
 if(kind==='original files')p[1].actual={...f.state.inputManifest,files:{}};
 if(kind==='patch files')p[2].files={};
 if(kind==='patch command')p[2].actual={exit:{code:1},confirmed:true,closed:true,groupActive:false,timedOut:false};
 if(kind==='access boundary')p.push({check:'access-boundary',method:'platform',status:'PASS',actual:{outsideReadDenied:false,outsideWriteDenied:true}});
 if(kind==='baseline reference')v.observations.push({check:'original-input-integrity',method:'platform',status:'PASS',baselineRef:'/untrusted/never-read'});
}));
await scenario('planned optional failure remains valid',async f=>{
 const p=await read(path.join(f.vd,'plan.json'));p.checks.push({id:'optional-diagnostic',method:'command',required:false});await json(path.join(f.vd,'plan.json'),p);
 await reseal(f,async v=>v.observations.push({check:'optional-diagnostic',method:'command',required:false,status:'FAIL'}));
},true);
await scenario('existing native platform observation format',f=>reseal(f,async(v,p)=>{
 for(const o of p)o.method='platform';
 Object.assign(p[0],{candidateId:f.state.candidateId,actualFiles:f.expected});
 p[1].actual={...f.state.inputManifest};
 Object.assign(p[2],{files:f.expected,actual:{exit:{code:0},confirmed:true,closed:true,groupActive:false,timedOut:false}});
 p.push({check:'access-boundary',method:'platform',status:'PASS',actual:{outsideReadDenied:true,outsideWriteDenied:true}});
 v.observations.push({check:'original-input-integrity',method:'platform',status:'PASS',baselineRef:path.join(f.root,'baseline.json'),actual:{...f.state.inputManifest}},...structuredClone(p));
}),true);

for(const kind of ['missing value','wrong order','authorization flag'])await scenario('CLI '+kind,async f=>{f.cliArgs=kind==='missing value'?[f.runId,'--data-dir']:kind==='wrong order'?[f.runId,'--repo',f.repo,'--data-dir',f.data]:[f.runId,'--data-dir',f.data,'--repo',f.repo,'--authorize'];});
}
