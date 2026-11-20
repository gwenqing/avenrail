import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';

function cli(args:string[], env = process.env) {
  return spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts',...args],{encoding:'utf8',env});
}

test('offline report distinguishes current and historical evidence and never overwrites files',async t=>{
  const data=await fs.mkdtemp(path.join(tmpdir(),'avenrail-report-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const root=path.join(data,'runs','r');
  await fs.mkdir(root,{recursive:true});
  const observation={check:'save',status:'FAIL',requirementIds:['r1'],assertion:'persist value',rawRef:'failure.log'};
  const old={candidateId:'old',verificationId:'v0',observations:[observation],status:'FAIL'};
  const verification={candidateId:'new',verificationId:'v1',contractDigest:'contract',planDigest:'plan',status:'PASS',
    observations:[{...observation,status:'PASS',rawRef:'retest.log'}]};
  const coverage={requirements:[{requirementId:'r1',verdict:'PASS'}],unverified:[]};
  const contract={requirements:[{id:'r1',text:'save <script>',sourceQuote:'Save'}],digest:'contract'};
  const delivery=path.join(root,'delivery-v1');
  await fs.mkdir(delivery);
  await fs.writeFile(path.join(delivery,'report.json'),JSON.stringify({verification,candidateId:'new',coverage,acceptanceContract:contract}));
  const state={mode:'next',status:'SUCCESS',verificationId:'v1',candidateId:'new',history:[{result:old}],verification,acceptanceContract:contract,delivery};
  await fs.writeFile(path.join(root,'run.json'),JSON.stringify(state));
  const out=path.join(data,'report.html');
  const args=['inspect','r','--report',out,'--data-dir',data];
  assert.equal(cli(args).status,0);
  const doc=await fs.readFile(out,'utf8');
  for(const fragment of ['save &lt;script&gt;','覆盖审查　PASS','历史验收 · old · v0','当前验收 · new · v1','failure.log','retest.log','persist value'])
    assert.ok(doc.includes(fragment),fragment);
  assert.equal(cli(args).status,4);
  assert.equal(await fs.readFile(out,'utf8'),doc);
  await fs.unlink(out);
  await fs.writeFile(path.join(delivery,'report.json'),JSON.stringify({candidateId:'wrong'}));
  assert.equal(cli(args).status,4);
  await assert.rejects(fs.stat(out),{code:'ENOENT'});
});

test('check-only reports failed prerequisites without creating a data directory',async t=>{
  const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-precheck-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const data=path.join(root,'absent');
  const result=cli(['doctor','--check-only','--executor','claude','--data-dir',data],
    {...process.env,AVENRAIL_CLAUDE_PATH:path.join(root,'missing-cli')});
  assert.equal(result.status,3,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.checks.find((check:any)=>check.id==='claude').ok,false);
  assert.ok(report.untested.includes('model execution'));
  await assert.rejects(fs.stat(data),{code:'ENOENT'});
});
