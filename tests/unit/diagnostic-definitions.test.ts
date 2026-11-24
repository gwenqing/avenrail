import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mergeContract,validateAssignedPlan} from '../../src/acceptance/acceptance.js';
import {diagnosticDefinitionIds,eligibleDiagnosticDefinitions,seedDiagnosticChecks} from '../../src/acceptance/diagnostic-definitions.js';
import {collectPlanFragments,readPlanArtifact} from '../../src/acceptance/plan-artifact.js';
import {digest,fileManifest} from '../../src/workspace/project.js';

test('offered diagnostic checks retain dependencies and cannot promote a stale or edited receipt',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-prior-definition-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const snapshot=path.join(root,'snapshot'),work=path.join(root,'work');
 await fs.mkdir(snapshot);await fs.mkdir(work);
 await fs.writeFile(path.join(snapshot,'label.txt'),'row\n');
 const candidateId=digest(JSON.stringify(await fileManifest(snapshot))),original='Read the label. Trim spaces.';
 const contract=mergeContract(undefined,['Read the label.','Trim spaces.'].map((text,i)=>({id:'R'+(i+1),text,sourceQuote:text,evidenceKind:'behavior'})),original);
 const check={id:'read-label',method:'command',requirement:'Read the label.',requirementIds:['R1'],evidenceKind:'behavior',sourceRefs:['label.txt'],
  sourceQuote:'Read the label.',required:true,assertion:{subject:'label.txt',exercise:'read text',expected:'row'},
  argv:[process.execPath,'-e',"console.log(require('fs').readFileSync('label.txt','utf8').trim())"],expectedExit:0,expectedStdout:'row',timeoutMs:2000};
 const plan={coverage:'Read label via the CLI',contractDigest:contract.digest,reuseGuards:['label.txt'],
  checks:[check,{...check,id:'use-label',dependsOn:[check.id]}]};
 const planDigest=validateAssignedPlan(plan,contract,original,['R1']),id='diagnostic-00000000-0000-4000-8000-000000000001';
 const archive=path.join(root,'diagnostics',id),planRef=path.join(archive,'plan.json'),reportRef=path.join(archive,'report.json');
 const bound={purpose:'DIAGNOSTIC',candidateId,contractDigest:contract.digest,environment:'e',planDigest,diagnosticId:id,requirementIds:['R1']};
 const observations=plan.checks.map(c=>({...bound,method:c.method,check:c.id,status:'PASS'}));
 const report={...bound,planRef,reportRef,unchanged:true,status:'PASS',observations};
 const history=[{decision:{kind:'verify',verificationRequirementIds:['R1'],request:'Read the label'},result:{...bound,status:'DIAGNOSTIC_PASS',reportRef,observations}}];
 await fs.mkdir(archive,{recursive:true});
 await fs.writeFile(planRef,JSON.stringify({...plan,...bound}));await fs.writeFile(reportRef,JSON.stringify(report));
 const ctx={root,work,snapshot,candidateId,contract,original,assigned:['R1','R2'],environment:'e',history};
 const scratch=await fs.mkdtemp(path.join(work,'new-'));
 const groups=await eligibleDiagnosticDefinitions(ctx);
 const offers=await seedDiagnosticChecks(scratch,groups);
 assert.equal(diagnosticDefinitionIds(groups).length,2);
 assert.deepEqual(diagnosticDefinitionIds([...groups,...groups]),diagnosticDefinitionIds(groups));
 assert.equal(offers.length,1);
 assert.deepEqual(offers[0].checks.map(c=>[c.id,c.dependsOn]),[['read-label',[]],['use-label',['read-label']]]);
 assert.deepEqual(await collectPlanFragments(scratch),{checks:[],sources:{}});
 const manifest=path.join(scratch,'plan.json'),confirmation={planFile:'plan.json'};
 await assert.rejects(fs.access(manifest),{code:'ENOENT'});
 await fs.writeFile(manifest,JSON.stringify({...plan,checks:[{checkFile:offers[0].checks[1].checkFile}]}));
 const missing=JSON.parse(await readPlanArtifact(scratch,confirmation));
 assert.throws(()=>validateAssignedPlan(missing,contract,original,['R1']),/prerequisite/i);
 await fs.appendFile(path.join(scratch,offers[0].checks[1].checkFile),' ');
 await assert.rejects(readPlanArtifact(scratch,confirmation),/changed/i);
 const other=await fs.mkdtemp(path.join(work,'other-'));
 assert.deepEqual(await eligibleDiagnosticDefinitions({...ctx,environment:'other'}),[]);
 assert.deepEqual(await eligibleDiagnosticDefinitions({...ctx,assigned:['R2']}),[]);
 await fs.writeFile(planRef,JSON.stringify({...plan,...bound,checks:[{...check,expectedStdout:'different'}]}));
 assert.deepEqual(await eligibleDiagnosticDefinitions(ctx),[]);
 assert.deepEqual(await fs.readdir(other),[]);
});
