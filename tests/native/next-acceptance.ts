import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {runNext} from '../../src/orchestration/next.js';
import {fileManifest} from '../../src/workspace/project.js';
const ids=process.argv.slice(2);if(!ids.length)throw Error('Supply acceptance IDs');const batch=path.resolve('runtime-data/acceptance-'+Date.now());await fs.mkdir(batch,{recursive:true});
await fs.writeFile(path.join(batch,'registration.json'),JSON.stringify({ids,runsPerTask:1,totalSecondsPerTask:1200,sourceFiles:await fileManifest('src'),technicalIntervention:'None during each product task; development fixes require a new recorded version'},null,2));
const results=[];
for(const id of ids){let repo:string|undefined,original:Record<string,string>|undefined;
 if(id==='T04'){repo=path.join(batch,'T04-original');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'package.json'),JSON.stringify({name:'sort-example',private:true,scripts:{test:'node --test'}}));await fs.writeFile(path.join(repo,'sort.cjs'),'exports.sorted = values => values.sort((a,b)=>a-b);\n');await fs.writeFile(path.join(repo,'sort.test.cjs'),`const {test}=require('node:test'),assert=require('node:assert/strict'),{sorted}=require('./sort.cjs');test('ascending duplicate and negative numbers',()=>assert.deepEqual(sorted([2,-1,2]),[-1,2,2]));test('caller array remains unchanged',()=>{const input=[3,1,2];assert.deepEqual(sorted(input),[1,2,3]);assert.deepEqual(input,[3,1,2]);});`);await fs.writeFile(path.join(repo,'README.md'),'Sort helper.\n');
  for(const args of [['init','--quiet'],['add','.'],['-c','user.name=Acceptance Fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','fixture baseline']]){const r=spawnSync('git',['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','commit.gpgSign=false',...args],{cwd:repo,encoding:'utf8'});if(r.status!==0)throw Error(r.stderr);}
  await fs.appendFile(path.join(repo,'README.md'),'Uncommitted user note: preserve this line.\n');await fs.writeFile(path.join(repo,'notes.txt'),'Untracked user content: preserve.\n');original=await fileManifest(repo);
 }
 const prompt=await fs.readFile(path.resolve('tests/fixtures/tasks/next-acceptance',id+'.md'),'utf8');const state=await runNext({prompt,repo,maxSeconds:1200,dataDir:path.join(batch,id)});
 const originalUnchanged=repo?JSON.stringify(original)===JSON.stringify(await fileManifest(repo)):undefined;
 const row={id,status:state.status,runId:state.id,root:state.root,delivery:state.delivery,originalUnchanged,error:state.error,elapsedMs:state.endedAt-state.startedAt,usage:state.calls.map((c:any)=>c.usage),cost:'UNKNOWN'};results.push(row);await fs.writeFile(path.join(batch,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(row));
}
