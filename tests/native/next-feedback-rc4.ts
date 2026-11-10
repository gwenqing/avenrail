// Controlled process failure, explicitly separate from natural task performance.
import {runNext} from '../../src/orchestration/next.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
const dataDir=path.resolve('runtime-data/feedback-rc4-'+Date.now());await fs.mkdir(dataDir,{recursive:true});let injected=false;
const state=await runNext({dataDir,prompt:await fs.readFile('tests/fixtures/tasks/next-acceptance/T06.md','utf8'),maxSeconds:1200,wrapCommand:native=>async request=>{
 if(!injected&&!request.argv.join(' ').includes('inside-canary')){injected=true;const actual=await native({...request,argv:[process.execPath,'-e','process.stderr.write("CONTROLLED_ONE_SHOT_RUNNER_FAILURE\\n");process.exit(97)']});await fs.writeFile(path.join(dataDir,'injected-observation.json'),JSON.stringify({scenario:'Deliberate one-shot process failure; not a natural product defect',originalRequest:request,actual},null,2));throw Error('Controlled runner failure: '+JSON.stringify(actual));}
 return native(request);
}});
const failed=state.history.some((h:any)=>h.result?.status==='ERROR'&&h.result.error?.includes('CONTROLLED_ONE_SHOT_RUNNER_FAILURE'));
const result={root:state.root,status:state.status,injected,failed,delivery:state.delivery,recoveryDecisions:state.history.filter((h:any)=>h.revision>0).map((h:any)=>({revision:h.revision,kind:h.decision.kind,reason:h.decision.reason})),stopConfirmed:state.stopConfirmed};await fs.writeFile(path.join(dataDir,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=state.status==='SUCCESS'&&failed&&injected?0:3;
