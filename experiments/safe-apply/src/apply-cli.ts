// A separate strict entry point; existing CLI/Controller are intentionally unchanged.
import {reviewApplication,applyAuthorized,reverifyApplication,ApplyInput} from './safe-apply.js';
const usage='node lib/apply-cli.js review|apply --run RUN_ID --data-dir /absolute/records --repo /absolute/target --scope TEST_COPY|EXTERNAL_USER_APPROVAL [apply: --review /absolute/review/report.json --authorization /absolute/external-authorization.json]\nnode lib/apply-cli.js reverify --repo /absolute/target --application /absolute/application-audit';
try{
 const [action,...args]=process.argv.slice(2);if(action==='--help'){console.log(usage);}else{
  const allowed=action==='review'?['--run','--data-dir','--repo','--scope']:action==='apply'?['--run','--data-dir','--repo','--scope','--review','--authorization']:action==='reverify'?['--repo','--application']:[];
  if(!allowed.length||args.length!==allowed.length*2)throw Error(usage);
  const values:Record<string,string>={};for(let i=0;i<args.length;i+=2){if(!allowed.includes(args[i])||Object.hasOwn(values,args[i])||!args[i+1]||args[i+1].startsWith('--'))throw Error('Unknown, duplicate or missing argument\n'+usage);values[args[i]]=args[i+1];}
  const input:ApplyInput={runId:values['--run'],dataDir:values['--data-dir'],repo:values['--repo'],scope:values['--scope'] as ApplyInput['scope']};
  const report=action==='review'?await reviewApplication(input):action==='apply'?await applyAuthorized({...input,review:values['--review'],authorization:values['--authorization']}):await reverifyApplication({repo:values['--repo'],application:values['--application']});
  console.log(JSON.stringify(report,null,2));process.exitCode=report.exitCode;
 }
}catch(e){console.error(JSON.stringify({status:'FAIL',error:String(e)}));process.exitCode=3;}
