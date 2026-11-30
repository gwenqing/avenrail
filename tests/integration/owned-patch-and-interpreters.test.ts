import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {copySnapshot,digest,fileManifest} from '../../src/workspace/project.js';
import {generateRepositoryPatch} from '../../src/delivery/delivery.js';
import {mergeContract} from '../../src/acceptance/acceptance.js';
import {validateScopeAudit,currentScopeAudit} from '../../src/acceptance/scope-audit.js';
import {validatePlanInterpreters} from '../../src/runtime/interpreters.js';
import {repositoryPatchCheck,validateRepositoryPatchChecks} from '../../src/delivery/repository-patch.js';

test('delivery ownership preserves product patch features and assigns formal packaging to the CLI',()=>{
 const original='Implement patch export. Submit the changes as a patch.';
 const reqs=[{id:'export',text:'Implement patch export.',sourceQuote:'Implement patch export.',evidenceKind:'behavior' as const},
  {id:'delivery',text:'Submit the changes as a patch.',sourceQuote:'Submit the changes as a patch.',evidenceKind:'artifact' as const}];
 const contract=mergeContract(undefined,reqs,original);
 const product={id:'product',kind:'implementation',stage:'project',description:reqs[0].text,sourceQuote:reqs[0].sourceQuote,requirementIds:['export','delivery']};
 const report={reviewedRequirementIds:['export','delivery'],limitations:[],missing:[],repositoryPatchRequestQuote:reqs[1].sourceQuote,
  repositoryPatchRequirementIds:['delivery'],deliverables:[product]};
 const scope=validateScopeAudit(report,contract,original);
 assert.deepEqual(scope.review.deliverables.map((d:{stage:string;requirementIds:string[]})=>[d.stage,d.requirementIds]),[['project',['export']],['cli-delivery',['delivery']]]);
 assert.deepEqual(currentScopeAudit({scopeAudit:scope,acceptanceContract:contract,originalRequest:original}),scope);
 assert.throws(()=>validateScopeAudit({...report,repositoryPatchRequirementIds:['export']},contract,original),/Invalid repository patch/);
 assert.throws(()=>validateScopeAudit({...report,repositoryPatchRequestQuote:'out of scope'},contract,original),/exact original/);
 const check=repositoryPatchCheck(reqs[1]);
 assert.doesNotThrow(()=>validateRepositoryPatchChecks({checks:[check]},new Set(['delivery'])));
 assert.throws(()=>validateRepositoryPatchChecks({checks:[{...check,argv:['true']}]},new Set(['delivery'])),/CLI-generated/);
 assert.throws(()=>validateRepositoryPatchChecks({checks:[{...check,requirementIds:['export','delivery']}]},new Set(['delivery'])),/own checks/);
});

test('interpreter choices apply to command and service plans without excluding project tools',()=>{
 const inventory={available:[{command:'ruby',executable:'/bin/ruby'}],unavailable:['python'],managedPython:null};
 const command=(argv:string[])=>({id:'job',method:'command',argv});
 const service=(argv:string[])=>({id:'server',method:'http',service:{argv}});
 for(const check of [command(['python','--version']),service(['./.runtime/venv/bin/python','serve.py'])]){
  assert.throws(()=>validatePlanInterpreters({checks:[check]},inventory),/Unavailable interpreter.*ruby/);
 }
 assert.doesNotThrow(()=>validatePlanInterpreters({checks:[service(['ruby','serve.rb']),command(['./product-tool'])]},inventory));
 assert.doesNotThrow(()=>validatePlanInterpreters({checks:[service(['.runtime/venv/bin/python'])]},inventory,true));
});

test('a new project gets a real applicable patch only when the request asks for one',()=>{
 const fixture=fileURLToPath(new URL('../fixtures/acceptance-loop.mjs',import.meta.url));
 const run=spawnSync(process.execPath,['--no-warnings','--experimental-vm-modules',fixture,'--greenfield-patch'],{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
 assert.equal(run.status,0,run.stderr);
 const result=JSON.parse(run.stdout),green=result['greenfield-managed-patch'];
 assert.equal(green.status,'SUCCESS');
 assert.equal(green.executors,1);assert.equal(green.verifiers,1);
 assert.equal(green.patchExists,true);
 const verification=green.history.find((h:any)=>h.decision.kind==='verify').result;
 assert.match(verification.repositoryPatchSha256,/^[a-f0-9]{64}$/);
 assert.ok(verification.observations.some((o:any)=>o.check==='cli-patch-patch'&&o.status==='PASS'));
 assert.equal(result.happy.status,'SUCCESS');assert.equal(result.happy.patchExists,false);
});

test('a permission-only change produces an applicable delivery patch and an executable candidate',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-mode-patch-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const base=path.join(root,'baseline-source'),work=path.join(root,'work'),project=path.join(work,'project');
 await fs.mkdir(base);await fs.writeFile(path.join(base,'tool'),'#!/bin/sh\necho permission-test\n',{mode:0o644});
 await copySnapshot(base,project);await fs.chmod(path.join(project,'tool'),0o755);
 const files=await fileManifest(project),id=digest(JSON.stringify(files));
 assert.notEqual(id,digest(JSON.stringify(await fileManifest(base))));
 await copySnapshot(project,path.join(root,'candidates',id,'source'));
 const patch=path.join(root,'change.patch');
 let stopped=false;
 await generateRepositoryPatch(root,work,id,patch,Date.now()+10000,new AbortController().signal,confirmed=>{stopped=confirmed;});
 assert.equal(stopped,true);
 assert.match(await fs.readFile(patch,'utf8'),/old mode 100644\nnew mode 100755/);
 const apply=path.join(work,'apply');await copySnapshot(base,apply);
 const applied=spawnSync('git',['apply','-p2',patch],{cwd:apply,encoding:'utf8'});
 assert.equal(applied.status,0,applied.stderr);assert.deepEqual(await fileManifest(apply),files);
 const launched=spawnSync('./tool',[],{cwd:apply,encoding:'utf8'});
 assert.equal(launched.status,0);assert.equal(launched.stdout,'permission-test\n');
});
