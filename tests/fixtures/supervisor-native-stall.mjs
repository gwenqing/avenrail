#!/usr/bin/env node
// Local fault injector. Does not contact a model or access task data.
import fs from 'node:fs';
import path from 'node:path';
const args=process.argv.slice(2);
if(args.includes('mcp')){console.log('[]');process.exit(0);}
if(args.includes('--version')){console.log('supervisor-watchdog-fixture');process.exit(0);}
const home=process.env.AVENRAIL_FIXTURE_HOME,mode=process.env.AVENRAIL_FIXTURE_MODE;
let attempt=1;try{attempt=Number(fs.readFileSync(path.join(home,'count'),'utf8'))+1;}catch{}
fs.writeFileSync(path.join(home,'count'),String(attempt));
fs.writeFileSync(path.join(home,'pid-'+attempt),String(process.pid));
const emit=e=>console.log(JSON.stringify(e));
process.stdin.resume();
if(mode==='auth'){console.error('401 Unauthorized');process.exit(1);}
if(mode==='tls-exhausted'){
 fs.writeFileSync(path.join(process.cwd(),'index.html'),'partial output');
 emit({type:'item.completed',item:{type:'file_change'}});
 for(let attempt=2;attempt<=5;attempt++)
  emit({type:'error',message:'Reconnecting... '+attempt+'/5 (stream disconnected: TLS handshake EOF)'});
 setInterval(()=>{},1000);
}else{
if(mode==='resume'){
 emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({action:'resume',diagnosis:'Fixture read-only failure',evidenceRefs:['../result.json'],nextRequest:'Retry the read-only fixture after inspecting its result',retrySealedPlanId:'',repairSuccessMarkers:false})}});
 emit({type:'turn.completed'});process.exit(0);
}
if(mode==='recover'&&attempt===2){
 const prior=Number(fs.readFileSync(path.join(home,'pid-1'),'utf8'));
 try{process.kill(prior,0);console.error('OVERLAPPING_MODEL');process.exit(2);}catch(e){if(e.code!=='ESRCH')throw e;}
 emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({ok:true})}});
 emit({type:'turn.completed'});process.exit(0);
}
let n=0;
setInterval(()=>{
 n++;console.error('connection timeout retry '+Date.now());
 if(mode==='tools')emit({type:'item.completed',item:{type:'command_execution',status:'completed',exit_code:0,command:'poll',aggregated_output:String(n)}});
 else emit({type:'error',message:'Reconnecting... '+n+'/99 (timeout)'});
},50);
}
