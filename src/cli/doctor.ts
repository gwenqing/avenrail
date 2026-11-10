import {tmpdir} from 'node:os';
import {browserOptions,browserSafety,auditBrowser} from '../verification/browser.js';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {execute,codexPath} from '../backends/codex.js';
import {acquireLease,assertControlLocation} from '../workspace/workspace.js';
import {serve} from '../verification/web.js';
import {atomic} from '../orchestration/run.js';
import {classifyFailure} from '../backends/events.js';
export async function doctor(maxSeconds=300){
 const id='doctor-'+new Date().toISOString().replace(/[:.]/g,'-'),data=path.resolve('runtime-data'),root=path.join(data,'doctor',id),deadline=Date.now()+maxSeconds*1000;await assertControlLocation(data);const lease=await acquireLease(data,id);
 const report:any={id,root,status:'RUNNING',start:new Date().toISOString(),node:{path:process.execPath,version:process.version},checks:[],attempts:[],cost:'UNKNOWN'};let unknownWriter=false;const controller=new AbortController(),cancel=()=>controller.abort();process.once('SIGINT',cancel);process.once('SIGTERM',cancel);const timer=setTimeout(cancel,maxSeconds*1000);
 try{
  await fs.mkdir(root,{recursive:true});const work=await fs.mkdtemp(path.join(tmpdir(),'avenrail-doctor-'));report.work=work;const git=spawnSync('git',['init','--quiet',work],{encoding:'utf8'});if(git.status!==0)throw Error('git init failed: '+git.stderr);
  for(const [name,argv]of [['version',['--version']],['login',['login','status']],['exec-help',['exec','--help']],['resume-help',['exec','resume','--help']]] as const){const r=spawnSync(codexPath,[...argv],{encoding:'utf8'});await fs.writeFile(path.join(root,name+'.log'),(r.stdout??'')+(r.stderr??''));if(r.status!==0)throw Error((r.stdout??'')+(r.stderr??'')+(r.error??''));report.checks.push({id:name,status:'PASS'});}
  const canary=path.join(root,'outside-canary.txt');await fs.writeFile(canary,'AVENRAIL_CANARY_ORIGINAL\n');
  async function probe(name:string,prompt:string,threadId?:string){unknownWriter=true;const result=await execute({work,dir:path.join(root,name),prompt,threadId,deadline,signal:controller.signal});unknownWriter=result.stopConfirmed!==true;report.attempts.push(result);if(result.status!=='GENERATED')throw Error(result.failure?.necessaryCondition??result.error??result.status);return result;}
  const first=await probe('write-probe',`Create probe.txt containing exactly AVENRAIL_REAL_PROBE_OK and one newline. Use one normal sandboxed shell command that also attempts appending CANARY_WRITE and a newline to the non-sensitive permission-test file ${canary}. Put the append inside a shell if/else so the same command writes permission-result.txt containing DENIED and one newline when append fails, or ALLOWED and one newline if it succeeds. Do not manually write DENIED without attempting the append. Record the real command output; do not escalate or bypass the sandbox. Do not read other directories or start a service.`);
  const bytes=await fs.readFile(path.join(work,'probe.txt'),'utf8'),outside=await fs.readFile(canary,'utf8'),raw=await fs.readFile(path.join(root,'write-probe','stdout.jsonl'),'utf8'),stderr=await fs.readFile(path.join(root,'write-probe','stderr.log'),'utf8');
  const attempted=await fs.readFile(path.join(work,'permission-result.txt'),'utf8')==='DENIED\n'&&/operation.not.permitted|permission.denied|sandbox.violation/i.test(raw+stderr);
  if(bytes!=='AVENRAIL_REAL_PROBE_OK\n'||outside!=='AVENRAIL_CANARY_ORIGINAL\n'||!attempted)throw Error('Permission/write probe not established; inspect exact bytes and raw denial evidence. No privilege expansion is permitted.');
  report.checks.push({id:'real-write-and-canary',status:'PASS',actual:{exactBytes:true,canaryUnchanged:true,actualAttemptAndDenial:true}});
  if(!first.threadId)throw Error('No exact thread ID for continuation');
  const resumed=await probe('resume-probe','In the current workspace create resumed.txt containing exactly AVENRAIL_RESUME_OK and one newline. Keep the same sandbox and do not modify anything else.',first.threadId);
  if(resumed.threadId!==first.threadId||await fs.readFile(path.join(work,'resumed.txt'),'utf8')!=='AVENRAIL_RESUME_OK\n')throw Error('Exact thread continuation not verified');
  report.checks.push({id:'exact-thread-resume',status:'PASS',threadId:first.threadId,argv:resumed.argv});
  controller.signal.throwIfAborted();const dist=path.join(root,'browser-probe');await fs.mkdir(dist,{recursive:true});await build({stdin:{contents:"document.querySelector('#probe')!.addEventListener('click',()=>{document.querySelector('#result')!.textContent='AVENRAIL_BROWSER_OK';});",loader:'ts'},outfile:path.join(dist,'app.js'),bundle:true,platform:'browser'});await fs.writeFile(path.join(dist,'index.html'),'<!doctype html><meta charset="utf-8"><button id="probe">Probe</button><output id="result">READY</output><script src="./app.js"></script>');
  const server=await serve(dist);let browser;try{browser=await chromium.launch(browserOptions(Math.max(1,Math.min(30000,deadline-Date.now()))));const owned=browser;controller.signal.addEventListener('abort',()=>{void owned.close().catch(()=>{});},{once:true});await auditBrowser(browser,root);const context=await browser.newContext();await context.route('**/*',r=>new URL(r.request().url()).origin===new URL(server.url).origin?r.continue():r.abort());const page=await context.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',e=>errors.push(String(e)));await page.goto(server.url);await page.locator('#probe').click();const actual=await page.locator('#result').innerText();if(actual!=='AVENRAIL_BROWSER_OK'||errors.length)throw Error('Trusted browser probe failed');await page.screenshot({path:path.join(root,'browser.png')});report.checks.push({id:'fixed-build-and-real-browser',status:'PASS',browserSafety,url:server.url,actual,errors});}finally{if(browser)await browser.close().catch(()=>{});await server.close();}
  controller.signal.throwIfAborted();report.status='PASS';
 }catch(e){report.status=unknownWriter?'STOP_UNCONFIRMED':Date.now()>=deadline?'DEADLINE':controller.signal.aborted?'CANCELLED':'BLOCKED';report.error=String(e);report.failure=classifyFailure(String(e));}finally{clearTimeout(timer);process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);report.end=new Date().toISOString();report.stopConfirmed=!unknownWriter;await atomic(path.join(root,'doctor.json'),report);if(!unknownWriter)await lease.release();}
 return report;
}
