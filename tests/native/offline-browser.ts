/** Opt-in native test. Uses a real, network-disabled container and a visible canvas fixture. */
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {acquireLease} from '../../src/workspace/workspace.js';
import {inProcessScope} from '../../src/runtime/process-scope.js';
import {webCheck} from '../../src/verification/verification-tools.js';
const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-offline-native-'));
const project=path.join(root,'project');
await fs.mkdir(project);
await fs.writeFile(path.join(project,'local.js'),`const c=document.querySelector('canvas'),ctx=c.getContext('2d');
function paint(x){ctx.fillStyle='#000';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#f00';ctx.fillRect(x,10,15,10);}
paint(10);document.querySelector('button').onclick=()=>paint(40);
document.querySelector('#state').textContent=location.protocol+' '+navigator.onLine;
const blocked=new Image();blocked.onerror=()=>document.querySelector('#boundary').textContent='outside blocked';blocked.src='/outside.png';`);
await fs.writeFile(path.join(project,'local.html'),'<output id="state"></output><output id="boundary"></output><canvas width="100" height="50"></canvas><button>Move</button><script src="local.js"></script>');
const context={work:root,signal:new AbortController().signal,deadline:()=>Date.now()+30000,onStop:(confirmed:boolean)=>assert.ok(confirmed)};
const step=(action:string,selector:string,value:string,expected:string)=>({action,selector,value,expected});
const inspect=(steps:any[],dir:string)=>webCheck(context,project,{method:'browser',service:{file:'local.html'},steps,timeoutMs:15000},path.join(root,dir));
const ref=JSON.stringify({color:'#ff0000'});
const lease=await acquireLease(root,'offline-fixture');
try{
const valid=await inProcessScope(lease.scope,()=>inspect([step('assertText','#state','','file: false'),step('assertText','#boundary','','outside blocked'),step('capturePixels','canvas','block',ref),step('capturePixels','canvas','raw',''),step('capturePixels','canvas','other',JSON.stringify({color:'#000000'})),
 step('click','button','',''),step('assertPixels','canvas','block',JSON.stringify({color:'#ff0000',minDeltaX:25,minCount:100})),step('assertPixels','canvas','raw',JSON.stringify({color:'#ff0000',minDeltaX:25})),step('assertPixels','canvas','other',JSON.stringify({color:'#ff0000',minDeltaX:25}))],'pass'));
assert.equal(valid.status,'PASS',valid.error);
assert.equal(valid.observations.find((o:any)=>o.isolation)?.isolation.network,'none');
const measured=valid.observations.find((o:any)=>o.action==='assertPixels').actual;
assert.equal(measured.values.DeltaX,30);
assert.ok((await fs.stat(measured.image)).size>0);
const mistaken=await inspect([{...step('assertPixels','canvas','',JSON.stringify({color:'#00ff00',minCount:1})),timeoutMs:500}],'wrong-color');
assert.equal(mistaken.status,'FAIL');
for(const address of ['file:///etc/passwd','https://example.invalid/']){
 const refused=await inspect([step('goto','',address,''),step('assertVisible','body','','')],'denied');
 assert.equal(refused.status,'ERROR');
 assert.equal(refused.observations.find((o:any)=>o.phase==='plan')?.argument,address);
}
await fs.writeFile(path.join(project,'broken.html'),'<p id="status">Loading</p><script>throw Error("fixture render interrupted")</script>');
const broken=await webCheck(context,project,{method:'browser',service:{file:'broken.html'},steps:[{...step('assertText','#status','','Ready'),timeoutMs:250}],timeoutMs:10000},path.join(root,'broken'));
assert.equal(broken.status,'FAIL');
assert.match(broken.observations.find((entry:any)=>entry.pageErrors?.length)?.pageErrors[0]??'',/fixture render interrupted/);
await fs.symlink(path.join(root,'outside.png'),path.join(project,'escape'));
await assert.rejects(inspect([step('assertText','#state','','file: false')],'symlink'),/symbolic link/);
console.log(JSON.stringify({status:'PASS',evidence:root,measured:measured.values,isolation:valid.observations.find((o:any)=>o.isolation).isolation}));

}finally{await lease.release();}
