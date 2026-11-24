import {tmpdir} from 'node:os';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {withService} from '../runtime/service-runner.js';
import {contentManifest,fileManifest,sameFiles} from '../workspace/project.js';
export async function previewNext(root:string,maxSeconds=1200){
 const state=JSON.parse(await fs.readFile(path.join(root,'run.json'),'utf8'));if(state.status!=='SUCCESS'||!state.stopConfirmed)throw Error('Preview requires a successful stopped Next delivery');
 const plan=JSON.parse(await fs.readFile(path.join(root,'verifications',state.verificationId,'plan.json'),'utf8'));const check=plan.checks.find((c:any)=>c.service&&(c.method==='browser'||c.method==='http'));if(!check)throw Error('This task has no verified service preview; use delivered CLI/library instructions');
 const source=path.join(state.delivery,'source');const m=JSON.parse(await fs.readFile(path.join(root,'candidates',state.candidateId,'manifest.json'),'utf8'));const files=await fileManifest(source);if(!sameFiles(state.sourceManifestVersion===2?files:contentManifest(files),m.files??m))throw Error('Delivery source changed after verification');
 const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-preview-'));await fs.cp(source,path.join(work,'project'),{recursive:true});await fs.mkdir(path.join(work,'service-data'));const abort=new AbortController(),deadline=Date.now()+maxSeconds*1000;const stop=()=>abort.abort();process.once('SIGINT',stop);process.once('SIGTERM',stop);const timer=setTimeout(stop,maxSeconds*1000);let confirmed=true;
 try{const result=await withService({work,deadline:()=>deadline,signal:abort.signal,onStop:v=>{confirmed=v;}},path.join(work,'project'),{...check.service,timeoutMs:maxSeconds*1000},async base=>{console.log(JSON.stringify({candidateId:state.candidateId,url:base,mode:'foreground-preview',data:'Fresh preview copy; acceptance data is not reused'}));await new Promise<void>(resolve=>{if(abort.signal.aborted)resolve();else abort.signal.addEventListener('abort',()=>resolve(),{once:true});});});const output=path.join(root,'preview-'+Date.now()+'.json');await fs.writeFile(output,JSON.stringify(result,null,2));if(!confirmed||!result.service.closed)throw Error('STOP_UNCONFIRMED: preview service');return result;
 }finally{clearTimeout(timer);process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);}
}
