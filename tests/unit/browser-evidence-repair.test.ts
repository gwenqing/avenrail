import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {planPreflight} from '../../src/acceptance/plan-preflight.js';
import {MissingBrowserText,resolveEvidenceArgs} from '../../src/verification/browser-evidence.js';

import {formalVerificationAfterDiagnostic} from '../../src/orchestration/recovery.js';
import {checkEvidenceRepairPlan,type EvidenceRepair} from '../../src/verification/evidence-repair.js';

test('a repaired command binds a declared capture and asserts its freshly collected text',()=>{
 const browser={id:'form',method:'browser',steps:[{action:'captureText',selector:'#count',value:'after',expected:''}]};
 const command={id:'count',method:'command',dependsOn:['form'],argv:[process.execPath,'-e',
  'require("node:assert/strict").deepEqual(JSON.parse(process.argv[1]), ["2"])','{browserText:form:after}']};
 const issues=(argv:string[])=>planPreflight({checks:[browser,{...command,argv}]}).filter(i=>i.code==='INVALID_BROWSER_EVIDENCE');
 assert.equal(issues(command.argv).length,0);
 assert.equal(issues([...command.argv.slice(0,-1),'{browserText:form:before}']).length,1);
 const run=(text:string[])=>{
  const [exe,...argv]=resolveEvidenceArgs(command,new Map([['form','fresh-evidence.json']]),new Map([
   ['form',[{name:'after',selector:'#count',url:'about:blank',text}]]
  ]));
  return spawnSync(exe,argv).status;
 };
 assert.throws(()=>run([]),MissingBrowserText);
 assert.equal(run(['1']),1);
 assert.equal(run(['2']),0);
});

test('a passing diagnostic must execute the original consumer with the same-run producer',()=>{
 const ids=['inventory'],identity={candidateId:'build',contractDigest:'contract'};
 const repair:EvidenceRepair={verificationId:'1-1',consumer:'assert-count',consumerRequirements:ids,
  producers:[{id:'form',captures:[],requirementIds:ids}],requirementIds:ids,reportedName:'count',
  definitionDigest:'previous',exception:'missing capture count',reportRef:'previous-report'};
 const binding={...identity,required:true,evidenceKind:'behavior',requirementIds:ids};
 const producer={id:'form',method:'browser',required:true,requirementIds:ids,steps:[{action:'captureText',value:'count'}]};
 const command={id:'assert-count',method:'command',required:true,requirementIds:ids,dependsOn:['form'],argv:['node','script','{browserText:form:count}']};
 assert.throws(()=>checkEvidenceRepairPlan({checks:[producer]},repair),/dependency/);
 assert.doesNotThrow(()=>checkEvidenceRepairPlan({checks:[producer,command]},repair));
 const formal={...identity,verificationId:'1-1',planDigest:'previous',status:'FAIL',observations:[
  {...binding,verificationId:'1-1',planDigest:'previous',method:'command',check:'assert-count',status:'FAIL'}]};
 const state={candidateId:'build',acceptanceContract:{digest:'contract'},stopConfirmed:true,verification:formal,
  verificationId:'1-1',planEnvironment:'offline',planRecords:[{...formal,environment:'offline'}]};
 const row={...binding,diagnosticId:'sample',planDigest:'repaired',status:'PASS'};
 const browser={...row,method:'browser',check:'form'};
 const consumer={...row,method:'command',check:'assert-count',browserEvidenceInputs:['form']};
 const decide=(observations:unknown[])=>formalVerificationAfterDiagnostic(state,{...row,purpose:'DIAGNOSTIC',
  environment:'offline',observations},[repair]);
 assert.equal(decide([browser]),undefined);
 assert.equal(decide([browser,{...consumer,browserEvidenceInputs:[]}]),undefined);
 assert.equal(decide([{...browser,diagnosticId:'other'},consumer]),undefined);
 assert.equal(decide([browser,consumer])?.kind,'verify');
});
