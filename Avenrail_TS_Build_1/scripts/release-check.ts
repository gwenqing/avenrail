import {promises as fs} from 'node:fs';
import path from 'node:path';
import {runTask} from '../src/run.js';
const mode=process.argv[2];
if(mode!=='repair')throw Error('Supported development fixture: repair');
const fixture=path.resolve('evidence/P3/injected-score-source');await fs.mkdir(path.dirname(fixture),{recursive:true});await fs.cp('evidence/P1-retry-1/source',fixture,{recursive:true});const file=path.join(fixture,'src/main.ts'),before=await fs.readFile(file,'utf8');const match=before.match(/score\s*\+=\s*\w+\s*;/);if(!match)throw Error('No unambiguous score update to inject');const after=before.replace(match[0],'score += 0;');await fs.writeFile(file,after);await fs.writeFile('evidence/P3/injection.json',JSON.stringify({fixture,file,original:match[0],replacement:'score += 0;',purpose:'controlled real scoring defect; original passing candidate unchanged'},null,2));
const result=await runTask({taskFile:'tasks/2048.md',profile:'web-2048',maxAttempts:3,maxSeconds:1200,seed:fixture,label:'development controlled scoring defect'});console.log(JSON.stringify(result,null,2));process.exitCode=result.status==='SUCCESS'?0:2;
