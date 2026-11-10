/** Exercise real kernel identity checks using deliberately stale journal identities. */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {acquireLease} from '../../src/workspace/workspace.js';
import {pythonPath,supervisorFile} from '../../src/runtime/process-scope.js';
const output=path.resolve(process.argv[2]);await fs.mkdir(output,{recursive:false});
const sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
const actual=JSON.parse(execFileSync(pythonPath,[supervisorFile,'identity',String(sentinel.pid)],{encoding:'utf8'}));
const report:any={scope:'Real unrelated process with deliberately stale PID-birth and boot identities; not a forced OS PID reuse or physical reboot',status:'RUNNING',cases:[]};
try{
 for(const variant of ['recycled-pid','previous-boot']){
  const lease=await acquireLease(path.join(output,variant),'identity');
  const guard={...actual,...variant==='recycled-pid'?{unique:'18446744073709551615'}:{boot:'previous-boot-test'}};
  await fs.writeFile(path.join(lease.scope.directory,'resources','stale.json'),JSON.stringify({owner:lease.scope.owner,status:'RUNNING',guard,members:[]}));
  await lease.release();process.kill(sentinel.pid!,0);
  const proof=JSON.parse(await fs.readFile(path.join(lease.scope.directory,'session.json'),'utf8'));assert.equal(proof.status,'STOPPED');
  report.cases.push({variant,status:'PASS',unrelatedProcessAlive:true,session:lease.scope.directory});
 }
 report.status='PASS';
}catch(error){report.status='FAIL';report.error=String(error);process.exitCode=1;}
finally{sentinel.kill('SIGTERM');}
await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({output,status:report.status,error:report.error}));
